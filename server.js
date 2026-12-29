'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// Node 22.5+ / 26 built-in SQLite (zero npm install needed!)
const { DatabaseSync } = require('node:sqlite');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 4321);
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_PATH = path.join(DATA_DIR, 'synapse_studio.db');
// Migracion automatica si existia base de datos previa de Forja Studio
const legacyDbPath = path.join(DATA_DIR, 'forja_studio.db');
if (!fs.existsSync(DB_PATH) && fs.existsSync(legacyDbPath)) {
  try { fs.copyFileSync(legacyDbPath, DB_PATH); } catch {}
}

const SCHEMA_PATH = path.join(ROOT_DIR, 'schema_synapse_studio.sql');

fs.mkdirSync(DATA_DIR, { recursive: true });

// Initialize SQLite DB
const db = new DatabaseSync(DB_PATH);
const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
db.exec(schemaSql);

// Ensure default Caudal project exists in DB
db.prepare(`
  INSERT OR IGNORE INTO projects (id, name, slug, mode, local_path, version)
  VALUES ('proj_caudal', 'Caudal Finanzas', 'caudal-finanzas', 'existing_app', ?, '25.14.0')
`).run(path.join(process.env.USERPROFILE || ROOT_DIR, 'Downloads', 'caudal_v25_13_1', 'caudal-finanzas'));

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 10 * 1024 * 1024) {
        reject(new Error('Payload demasiado grande (>10MB)'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (err) {
        reject(new Error('JSON inválido: ' + err.message));
      }
    });
    req.on('error', reject);
  });
}


const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch (_) { return {}; }
}
function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}
function getInstalledVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version || '1.0.0'; } catch (_) { return '1.0.0'; }
}
function cmpSemver(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function slugify(str) {
  return String(str || 'proyecto').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'proyecto';
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.sql': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.png': 'image/png'
};

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = urlObj.pathname;

  try {
    // 1. Health & status
    if (req.method === 'GET' && pathname === '/api/health') {
      const projCount = db.prepare('SELECT COUNT(*) AS n FROM projects').get().n;
      const tplCount = db.prepare('SELECT COUNT(*) AS n FROM component_templates').get().n;
      return sendJson(res, 200, {
        ok: true,
        app: 'Synapse Studio Local',
        nodeVersion: process.version,
        dbPath: DB_PATH,
        projects: projCount,
        templates: tplCount
      });
    }

    // 2. List projects
    if (req.method === 'GET' && pathname === '/api/projects') {
      const rows = db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all();
      return sendJson(res, 200, { ok: true, projects: rows });
    }

    // 3. List reusable templates
    if (req.method === 'GET' && pathname === '/api/templates') {
      const rows = db.prepare('SELECT * FROM component_templates ORDER BY code ASC').all();
      return sendJson(res, 200, { ok: true, templates: rows });
    }

    // 4. Validate or create a project directory on PC
    if (req.method === 'POST' && pathname === '/api/check-folder') {
      const body = await readJsonBody(req);
      const rawPath = String(body.localPath || '').trim();
      if (!rawPath) return sendJson(res, 400, { ok: false, error: 'Ruta vacía' });
      const resolved = path.resolve(rawPath);
      const exists = fs.existsSync(resolved);
      let isExistingApp = false;
      if (exists) {
        const files = fs.readdirSync(resolved);
        isExistingApp = files.some(f => ['package.json', 'src', 'index.html', '.git'].includes(f));
      }
      return sendJson(res, 200, {
        ok: true,
        resolvedPath: resolved,
        exists,
        mode: isExistingApp ? 'existing_app' : 'from_scratch'
      });
    }

    // 5. Save blueprint to SQLite AND write AGENTS.md + forja.blueprint.json + schema.sql to disk!
    if (req.method === 'POST' && pathname === '/api/save-blueprint') {
      const body = await readJsonBody(req);
      const localPath = String(body.projectPath || '').trim();
      const activeForm = String(body.activeForm || 'cuenta');
      const agentsMd = String(body.agentsMd || '');
      const schemaOut = String(body.schemaSql || '');
      const blueprintObj = body.blueprint || {};
      const blueprintJson = JSON.stringify(blueprintObj, null, 2);

      const resolved = localPath ? path.resolve(localPath) : path.join(ROOT_DIR, 'proyectos', 'mi-app');
      fs.mkdirSync(resolved, { recursive: true });

      const fAgents = path.join(resolved, 'AGENTS.md');
      const fBp = path.join(resolved, 'forja.blueprint.json');
      const fSql = path.join(resolved, 'schema.sql');

      fs.writeFileSync(fAgents, agentsMd, 'utf8');
      fs.writeFileSync(fBp, blueprintJson, 'utf8');
      fs.writeFileSync(fSql, schemaOut, 'utf8');

      // Optional git init for brand-new folders if git is installed
      let gitInitialized = false;
      if (body.initGit && !fs.existsSync(path.join(resolved, '.git'))) {
        try {
          execFileSync('git', ['init'], { cwd: resolved, stdio: 'ignore' });
          gitInitialized = true;
        } catch (_) {}
      }

      // Persist in synapse_studio.db
      const projName = path.basename(resolved);
      const slug = slugify(projName);
      const projId = 'proj_' + slug;
      const mode = fs.existsSync(path.join(resolved, 'src')) ? 'existing_app' : 'from_scratch';

      db.prepare(`
        INSERT INTO projects (id, name, slug, mode, local_path, updated_at)
        VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(id) DO UPDATE SET local_path=excluded.local_path, updated_at=datetime('now')
      `).run(projId, projName, slug, mode, resolved);

      const activeFormData = (blueprintObj.forms && blueprintObj.forms[activeForm]) || {};
      const screenId = `${projId}_${activeForm}`;
      db.prepare(`
        INSERT INTO screens_forms (id, project_id, screen_key, title, subtitle, layout_prefs, fields_json, buttons_json, primitive_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(id) DO UPDATE SET
          title=excluded.title, subtitle=excluded.subtitle,
          layout_prefs=excluded.layout_prefs, fields_json=excluded.fields_json,
          buttons_json=excluded.buttons_json, primitive_json=excluded.primitive_json,
          updated_at=datetime('now')
      `).run(
        screenId,
        projId,
        activeForm,
        (activeFormData.meta && activeFormData.meta.title) || activeForm,
        (activeFormData.meta && activeFormData.meta.subtitle) || '',
        JSON.stringify(blueprintObj.layoutPrefs || {}),
        JSON.stringify(activeFormData.fields || []),
        JSON.stringify((activeFormData.meta && activeFormData.meta.buttons) || []),
        JSON.stringify((activeFormData.meta && activeFormData.meta.primitiveStyles) || {})
      );

      const checksum = crypto.createHash('sha256').update(blueprintJson).digest('hex').slice(0, 16);
      db.prepare(`
        INSERT INTO agent_exports (project_id, export_path, schema_version, checksum_sha256)
        VALUES (?, ?, 'forja.blueprint.v1', ?)
      `).run(projId, resolved, checksum);

      db.prepare(`
        INSERT INTO change_history (project_id, screen_id, summary, diff_json)
        VALUES (?, ?, ?, ?)
      `).run(projId, screenId, `Exportación ${activeForm} -> ${resolved}`, blueprintJson);

      return sendJson(res, 200, {
        ok: true,
        savedTo: resolved,
        filesWritten: ['AGENTS.md', 'forja.blueprint.json', 'schema.sql'],
        dbPath: DB_PATH,
        checksum,
        gitInitialized
      });
    }


    // 5b. Check updates directly from GitHub (public or private via local data/config.json githubToken)
    const ghHeaders = (cfg) => {
      const h = { 'User-Agent': 'SynapseStudio-Updater/1.2' };
      if (cfg.githubToken) h['Authorization'] = `Bearer ${String(cfg.githubToken).trim()}`;
      return h;
    };

    if (req.method === 'GET' && pathname === '/api/check-update') {
      const cfg = readConfig();
      const installed = getInstalledVersion();
      const repo = String(cfg.githubRepo || 'ederalor/synapse-studio').trim();
      const branch = String(cfg.githubBranch || 'main').trim();
      const rawBase = `https://raw.githubusercontent.com/${repo}/${branch}`;
      try {
        const resp = await fetch(`${rawBase}/version.json?ts=${Date.now()}`, {
          headers: ghHeaders(cfg),
          signal: AbortSignal.timeout(5000)
        });
        if (!resp.ok) throw new Error(`GitHub respondio HTTP ${resp.status}`);
        const remote = await resp.json();
        return sendJson(res, 200, {
          ok: true,
          configured: true,
          source: 'github',
          repo,
          branch,
          privateMode: Boolean(cfg.githubToken),
          installedVersion: installed,
          remoteVersion: remote.version,
          notes: remote.notes || '',
          updateAvailable: cmpSemver(remote.version, installed) > 0
        });
      } catch (err) {
        return sendJson(res, 200, {
          ok: true,
          configured: true,
          source: 'github',
          repo,
          branch,
          privateMode: Boolean(cfg.githubToken),
          installedVersion: installed,
          updateAvailable: false,
          error: `Sin conexion al repo ${repo} (${err.message})`
        });
      }
    }

    // 5c. Configure GitHub repo/branch/token locally in data/config.json (never committed)
    if (req.method === 'POST' && pathname === '/api/set-update-dir') {
      const body = await readJsonBody(req);
      const cfg = readConfig();
      if (body.githubRepo) cfg.githubRepo = String(body.githubRepo).trim();
      if (body.githubBranch) cfg.githubBranch = String(body.githubBranch).trim();
      if (body.githubToken !== undefined) cfg.githubToken = String(body.githubToken || '').trim();
      if (body.driveUpdateDir !== undefined) {
        const dir = String(body.driveUpdateDir || '').trim();
        cfg.driveUpdateDir = dir ? path.resolve(dir) : '';
      }
      saveConfig(cfg);
      return sendJson(res, 200, {
        ok: true,
        githubRepo: cfg.githubRepo || 'ederalor/synapse-studio',
        githubBranch: cfg.githubBranch || 'main',
        tokenConfigured: Boolean(cfg.githubToken)
      });
    }

    // 5d. Apply update safely from GitHub (supports private repo token, backs up SQLite DB, refreshes .ico)
    if (req.method === 'POST' && pathname === '/api/apply-update') {
      const cfg = readConfig();
      const repo = String(cfg.githubRepo || 'ederalor/synapse-studio').trim();
      const branch = String(cfg.githubBranch || 'main').trim();
      const rawBase = `https://raw.githubusercontent.com/${repo}/${branch}`;
      const vResp = await fetch(`${rawBase}/version.json?ts=${Date.now()}`, {
        headers: ghHeaders(cfg),
        signal: AbortSignal.timeout(8000)
      });
      if (!vResp.ok) {
        return sendJson(res, 400, { ok: false, error: `No se pudo leer version.json desde GitHub (${repo}, HTTP ${vResp.status})` });
      }
      const remote = await vResp.json();
      const backupDir = path.join(DATA_DIR, 'backups');
      fs.mkdirSync(backupDir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      if (fs.existsSync(DB_PATH)) {
        fs.copyFileSync(DB_PATH, path.join(backupDir, `synapse_studio_${ts}.db`));
      }
      const copied = [];
      for (const rel of (remote.files || [])) {
        if (!rel || rel.startsWith('data') || rel.includes('..')) continue; // Never touch DB/config!
        const fResp = await fetch(`${rawBase}/${rel}?ts=${Date.now()}`, {
          headers: ghHeaders(cfg),
          signal: AbortSignal.timeout(10000)
        });
        if (!fResp.ok) continue;
        const buf = Buffer.from(await fResp.arrayBuffer());
        const dstF = path.join(ROOT_DIR, rel);
        fs.mkdirSync(path.dirname(dstF), { recursive: true });
        fs.writeFileSync(dstF, buf);
        copied.push(rel);
      }
      if (process.platform === 'win32') {
        try {
          const icoPath = path.join(PUBLIC_DIR, 'synapse.ico');
          const vbsPath = path.join(ROOT_DIR, 'INICIAR_SYNAPSE.vbs');
          const ps = `$ws = New-Object -ComObject WScript.Shell; foreach ($lnk in @((Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Synapse Studio.lnk'), (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Synapse Studio.lnk'))) { if (Test-Path $lnk) { $s = $ws.CreateShortcut($lnk); $s.TargetPath = 'wscript.exe'; $s.Arguments = '\"${vbsPath}\"'; $s.WorkingDirectory = '${ROOT_DIR}'; $s.IconLocation = '${icoPath},0'; $s.Save(); } }; ie4uinit.exe -show`;
          execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { stdio: 'ignore' });
        } catch {}
      }
      return sendJson(res, 200, { ok: true, source: 'github', repo, updatedTo: remote.version, copied, backupDir });
    }

    // 5e. Clean restart after applying update (relaunches app on Windows)
    if (req.method === 'POST' && pathname === '/api/restart') {
      sendJson(res, 200, { ok: true, restarting: true });
      setTimeout(() => {
        if (process.platform === 'win32') {
          try {
            const vbsPath = path.join(ROOT_DIR, 'INICIAR_SYNAPSE.vbs');
            const { spawn } = require('node:child_process');
            const child = spawn('wscript.exe', [vbsPath], { detached: true, stdio: 'ignore' });
            child.unref();
          } catch {}
        }
        process.exit(0);
      }, 350);
      return;
    }

    // 6. Serve static UI (public/index.html)
    const relPath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));
    if (!safePath.startsWith(PUBLIC_DIR) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(safePath).pipe(res);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ====================================================');
  console.log('   SYNAPSE STUDIO v1.2.2 (GitHub Auto-Update) (Node + SQLite Nativo)');
  console.log(`   URL:  http://${HOST}:${PORT}`);
  console.log(`   BD:   ${DB_PATH}`);
  console.log('   Pulsa Ctrl+C en esta ventana para detenerlo.');
  console.log('  ====================================================');
  console.log('');
});

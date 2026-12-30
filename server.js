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
const DATA_DIR = process.env.SYNAPSE_DATA_DIR ? path.resolve(process.env.SYNAPSE_DATA_DIR) : path.join(ROOT_DIR, 'data');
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
`).run(path.join(process.env.USERPROFILE || ROOT_DIR, 'Downloads', 'caudal_v25_14', 'caudal-finanzas'));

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
        version: getInstalledVersion(),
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

      const activeFormData = (blueprintObj.forms && blueprintObj.forms[activeForm]) || (blueprintObj.screens && blueprintObj.screens[activeForm]) || {};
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
        JSON.stringify(activeFormData.buttons || (activeFormData.meta && activeFormData.meta.buttons) || []),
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

    // 5f. Project Explorer APIs (v2.0.0 — safe local scanning & scaffolding)
    const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.cache', '__pycache__']);
    function walkTreeSafe(baseDir, rel = '', depth = 0, maxDepth = 4) {
      if (depth > maxDepth) return [];
      const cur = path.join(baseDir, rel);
      let entries = [];
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return []; }
      const out = [];
      for (const ent of entries.slice(0, 200)) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        const r = rel ? path.join(rel, ent.name).replace(/\\/g, '/') : ent.name;
        if (ent.isDirectory()) {
          out.push({ name: ent.name, path: r, type: 'dir', children: walkTreeSafe(baseDir, r, depth + 1, maxDepth) });
        } else {
          out.push({ name: ent.name, path: r, type: 'file', ext: path.extname(ent.name).toLowerCase() });
        }
      }
      return out;
    }

    if (req.method === 'GET' && pathname === '/api/project-tree') {
      const dir = urlObj.searchParams.get('dir') || '';
      if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        return sendJson(res, 400, { ok: false, error: 'Carpeta de proyecto no encontrada' });
      }
      return sendJson(res, 200, { ok: true, dir, tree: walkTreeSafe(path.resolve(dir)) });
    }

    if (req.method === 'GET' && pathname === '/api/project-file') {
      const dir = path.resolve(urlObj.searchParams.get('dir') || '');
      const rel = urlObj.searchParams.get('file') || '';
      const target = path.resolve(dir, rel);
      if (!rel || !target.startsWith(dir + path.sep) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        return sendJson(res, 404, { ok: false, error: 'Archivo inválido o fuera del proyecto' });
      }
      const stat = fs.statSync(target);
      if (stat.size > 2 * 1024 * 1024) {
        return sendJson(res, 413, { ok: false, error: 'Archivo demasiado grande para vista previa (>2MB)' });
      }
      return sendJson(res, 200, { ok: true, file: rel, content: fs.readFileSync(target, 'utf8') });
    }

    if (req.method === 'GET' && pathname === '/api/project-raw') {
      const dir = path.resolve(urlObj.searchParams.get('dir') || '');
      const rel = urlObj.searchParams.get('file') || '';
      const target = path.resolve(dir, rel);
      if (!rel || !target.startsWith(dir + path.sep) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Archivo no encontrado o fuera del proyecto');
      }
      const ext = path.extname(target).toLowerCase();
      const mimeMap = {
        '.html': 'text/html; charset=utf-8',
        '.htm': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.mjs': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.java': 'text/plain; charset=utf-8',
        '.cs': 'text/plain; charset=utf-8',
        '.ts': 'text/plain; charset=utf-8',
        '.py': 'text/plain; charset=utf-8',
        '.gs': 'text/plain; charset=utf-8',
        '.sql': 'text/plain; charset=utf-8',
        '.md': 'text/plain; charset=utf-8',
        '.txt': 'text/plain; charset=utf-8'
      };
      res.writeHead(200, { 'Content-Type': mimeMap[ext] || 'text/plain; charset=utf-8' });
      return fs.createReadStream(target).pipe(res);
    }

    if (req.method === 'POST' && pathname === '/api/project-create') {
      const body = await readJsonBody(req);
      const baseDir = path.resolve(body.baseDir || '');
      const name = String(body.name || '').trim().replace(/[<>:"/\\|?*]/g, '');
      if (!name || !body.baseDir) return sendJson(res, 400, { ok: false, error: 'Nombre y carpeta base requeridos' });
      const projDir = path.join(baseDir, name);
      ['src/views', 'src/components', 'flows', 'themes', 'config'].forEach(d => fs.mkdirSync(path.join(projDir, d), { recursive: true }));
      const agentsMd = `# AGENTS.md — ${name}\n\nProyecto generado con **Synapse Studio v2.0.0**.\n\n## Estructura\n- src/views/ — Formularios y pantallas\n- src/components/ — Componentes reutilizables\n- flows/ — Diagrama de flujo y navegación\n- themes/ — Plantillas de diseño visual JSON\n- config/ — Matriz de roles y permisos\n`;
      fs.writeFileSync(path.join(projDir, 'AGENTS.md'), agentsMd, 'utf8');
      fs.writeFileSync(path.join(projDir, 'forja.blueprint.json'), JSON.stringify({ app: name, version: '1.0.0', createdWith: 'Synapse Studio v' + getInstalledVersion(), screens: [], flows: [], themes: [] }, null, 2), 'utf8');
      fs.writeFileSync(path.join(projDir, 'schema.sql'), `-- Schema SQLite para ${name}\nCREATE TABLE IF NOT EXISTS registros (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  titulo TEXT NOT NULL,\n  created_at TEXT DEFAULT CURRENT_TIMESTAMP\n);\n`, 'utf8');
      return sendJson(res, 201, { ok: true, projectDir: projDir, name });
    }

    // Real HTML Form / Modal / View parser (zero deps, v2.4.0)
    function attrVal(attrs, name) {
      const m = attrs.match(new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
      return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : '';
    }
    function stripTags(s) {
      return String(s || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
    function findNearestLabel(body, matchIndex, id, typeRaw) {
      // 1) For checkboxes/radios wrapped in <label>...</label>, read the enclosing label text
      if (typeRaw === 'checkbox' || typeRaw === 'radio') {
        const before = body.slice(Math.max(0, matchIndex - 320), matchIndex);
        const after = body.slice(matchIndex, Math.min(body.length, matchIndex + 320));
        const openLbl = before.lastIndexOf('<label');
        const closeLblBefore = before.lastIndexOf('</label>');
        const closeLblAfter = after.indexOf('</label>');
        if (openLbl !== -1 && openLbl > closeLblBefore && closeLblAfter !== -1) {
          const inner = (before.slice(openLbl) + after.slice(0, closeLblAfter + 8));
          const txt = stripTags(inner).replace(/\*$/, '').trim();
          if (txt && txt.length <= 72) return txt;
        }
      }
      // 2) Nearest preceding <label>...</label> within 520 chars (without hitting a prior input/select/textarea)
      const lookback = body.slice(Math.max(0, matchIndex - 520), matchIndex);
      const lblMatches = [...lookback.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi)];
      if (lblMatches.length) {
        const last = lblMatches[lblMatches.length - 1];
        const between = lookback.slice(last.index + last[0].length);
        // Only accept if there isn't a different non-hidden input/select/textarea between the label and this control
        if (!/<(?:input(?![^>]*type\s*=\s*["']hidden["'])|select|textarea)\b/i.test(between)) {
          const txt = stripTags(last[1]).replace(/\*$/, '').trim();
          if (txt && txt.length <= 72) return txt;
        }
      }
      return '';
    }

    function isMoneyField(id, label) {
      const s = (id || '') + ' ' + (label || '');
      if (/(day|dia|día|cutoff|corte|due|vence|tasa|rate|pct|%|mes|month|year|año|count|qty|cantidad|orden|sort|1–31|1-31)/i.test(s)) return false;
      return /(saldo|bal|balance|limit|limite|límite|monto|amount|price|precio|costo|cost|pago|cuota|total|ingres|gasto|ahorro|presup|meta|min|max|importe|mxn|usd)/i.test(s);
    }

    function extractControlsFromHtml(body, relFile, labelsMap) {
      const fields = [];
      const buttons = [];
      const ctrlRe = /<(input|select|textarea)\b([^>]*)>/gi;
      let cm;
      while ((cm = ctrlRe.exec(body)) !== null && fields.length < 40) {
        const tag = cm[1].toLowerCase();
        const attrs = cm[2];
        const typeRaw = (attrVal(attrs, 'type') || (tag === 'textarea' ? 'textarea' : tag === 'select' ? 'select' : 'text')).toLowerCase();
        if (typeRaw === 'hidden' || typeRaw === 'submit' || typeRaw === 'button') continue;
        const id = attrVal(attrs, 'id') || attrVal(attrs, 'name') || ('field_' + (fields.length + 1));
        const nearest = findNearestLabel(body, cm.index, id, typeRaw);
        const label = labelsMap[id] || nearest || attrVal(attrs, 'aria-label') || humanizeId(id);
        const mappedType = typeRaw === 'checkbox' || typeRaw === 'radio' ? 'switch'
          : typeRaw === 'date' ? 'date'
          : typeRaw === 'number' ? (isMoneyField(id, label) ? 'currency' : 'text')
          : tag === 'textarea' ? 'textarea'
          : tag === 'select' ? 'select'
          : 'text';
        const rawPh = attrVal(attrs, 'placeholder');
        const defaultPh = mappedType === 'currency' ? '0.00' : '';
        let selectOptions = [];
        if (tag === 'select') {
          const closeIdx = body.toLowerCase().indexOf('</select>', cm.index);
          if (closeIdx > cm.index) {
            const innerSel = body.slice(cm.index + cm[0].length, closeIdx);
            const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
            let om;
            while ((om = optRe.exec(innerSel)) !== null && selectOptions.length < 80) {
              const txt = stripTags(om[2]).replace(/\s+/g, ' ').trim();
              if (txt && !/^\$\{/.test(txt)) selectOptions.push(txt.slice(0, 80));
            }
          }
        }
        const firstOpt = selectOptions.length ? selectOptions[0] : '';
        fields.push({
          id: id.replace(/[^a-zA-Z0-9_-]/g, '_'),
          type: mappedType,
          label: label.slice(0, 72),
          placeholder: (rawPh || firstOpt || defaultPh).slice(0, 80),
          options: selectOptions.length ? selectOptions : undefined,
          value: firstOpt || undefined,
          hint: 'Extraído de ' + relFile,
          required: /\brequired\b/i.test(attrs),
          hasHint: false,
          widthPct: mappedType === 'textarea' || mappedType === 'switch' ? 100 : 50,
          heightPx: 0,
          roleEdit: 'Admin y Usuario'
        });
      }
      const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
      let bm;
      while ((bm = btnRe.exec(body)) !== null && buttons.length < 12) {
        const attrs = bm[1];
        const cls = attrVal(attrs, 'class');
        // Skip hidden / decorative aria-hidden buttons (like #btnAccSign)
        if (/\bhidden\b/i.test(cls) || attrVal(attrs, 'aria-hidden') === 'true') continue;
        const lucideM = bm[2].match(/data-lucide\s*=\s*["']([^"']+)["']/i);
        const text = stripTags(bm[2]) || attrVal(attrs, 'aria-label') || attrVal(attrs, 'title') || (lucideM ? lucideM[1] : '');
        if (!text || text.length > 40) continue;
        const bId = (attrVal(attrs, 'id') || ('btn_' + (buttons.length + 1))).replace(/[^a-zA-Z0-9_-]/g, '_');
        const isPrimary = /guardar|crear|confirmar|enviar|submit|aplicar|aceptar|registrar|agregar/i.test(text);
        const isDanger = /borrar|eliminar|reset|restablecer/i.test(text);
        const isCancel = /cancelar|cerrar|volver|salir/i.test(text);
        buttons.push({
          id: bId,
          text: text,
          label: text,
          shape: 'rounded',
          style: isPrimary || isDanger ? 'solid' : 'soft',
          color: isPrimary ? '#2563EB' : isDanger ? '#DC2626' : isCancel ? '#475569' : '#334155',
          icon: 'none',
          size: 'md',
          action: isPrimary ? 'save_record' : isCancel ? 'close_modal' : 'custom_js'
        });
      }
      return { fields, buttons };
    }

    function humanizeId(id) {
      return String(id || '')
        .replace(/^(modal|view|form|sheet)[-_]?/i, '')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/[-_]+/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase())
        .trim() || id;
    }
    function parseHtmlScreens(relFile, html, startIdx) {
      const screens = [];
      const seenIds = new Set();
      const labelsMap = {};
      const lblRe = /<label\b([^>]*)>([\s\S]*?)<\/label>/gi;
      let lm;
      while ((lm = lblRe.exec(html)) !== null) {
        const forId = attrVal(lm[1], 'for');
        const txt = stripTags(lm[2]).replace(/\*$/, '').trim();
        if (forId && txt) labelsMap[forId] = txt;
      }

      const blocks = [];
      // 1) Explicit <form ...>...</form>
      const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
      let fm;
      while ((fm = formRe.exec(html)) !== null) {
        const fid = attrVal(fm[1], 'id') || attrVal(fm[1], 'name') || ('form_' + (blocks.length + 1));
        if (seenIds.has(fid)) continue;
        seenIds.add(fid);
        blocks.push({
          id: fid,
          title: attrVal(fm[1], 'aria-label') || attrVal(fm[1], 'title') || humanizeId(fid),
          body: fm[2],
          cat: 'Formularios',
          icon: '📝'
        });
      }

      // 2) Modals / dialogs not already captured by <form> (split on opening tag safely)
      const modalTagRe = /<(div|section)\b([^>]*\b(?:id\s*=\s*["'](modal[A-Za-z0-9_-]+)["']|role\s*=\s*["']dialog["'])[^>]*)>/gi;
      let mm;
      while ((mm = modalTagRe.exec(html)) !== null && blocks.length < 80) {
        const mid = attrVal(mm[2], 'id') || ('modal_' + (blocks.length + 1));
        if (seenIds.has(mid)) continue;
        const nextModalIdx = html.slice(mm.index + 40).search(/<(div|section)\b[^>]*\bid\s*=\s*["']modal[A-Za-z0-9_-]+["']/i);
        const endModalIdx = nextModalIdx > 0 ? Math.min(html.length, mm.index + 40 + nextModalIdx) : Math.min(html.length, mm.index + 12000);
        const slice = html.slice(mm.index, endModalIdx);
        if (/<form\b/i.test(slice.slice(0, 600))) continue; // already grabbed as form
        seenIds.add(mid);
        const hM = slice.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i);
        const title = hM ? stripTags(hM[1]) : humanizeId(mid);
        blocks.push({ id: mid, title: (title || humanizeId(mid)).slice(0, 48), body: slice, cat: 'Modales', icon: '🪟' });
      }

      // 3) Bottom Sheets (id="sheet*")
      const sheetRe = /<(div|section|aside)\b([^>]*\bid\s*=\s*["'](sheet[A-Za-z0-9_-]+)["'][^>]*)>/gi;
      let shm;
      while ((shm = sheetRe.exec(html)) !== null && blocks.length < 100) {
        const sid = attrVal(shm[2], 'id');
        if (!sid || seenIds.has(sid)) continue;
        seenIds.add(sid);
        const slice = html.slice(shm.index, Math.min(html.length, shm.index + 8000));
        blocks.push({ id: sid, title: humanizeId(sid), body: slice, cat: 'Bottom Sheets', icon: '📤', forceInclude: true });
      }

      // 4) Main Views / Screens (id="view-*")
      const viewRe = /<(div|section|main)\b([^>]*\bid\s*=\s*["'](view-[A-Za-z0-9_-]+)["'][^>]*)>/gi;
      let vm;
      while ((vm = viewRe.exec(html)) !== null && blocks.length < 130) {
        const vid = attrVal(vm[2], 'id');
        if (!vid || seenIds.has(vid)) continue;
        seenIds.add(vid);
        const nextViewIdx = html.slice(vm.index + 40).search(/<(div|section|main)\b[^>]*\bid\s*=\s*["']view-/i);
        const endViewIdx = nextViewIdx > 0 ? Math.min(html.length, vm.index + 40 + nextViewIdx) : Math.min(html.length, vm.index + 12000);
        const slice = html.slice(vm.index, endViewIdx);
        const hM = slice.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
        const vTitle = hM ? stripTags(hM[1]) : humanizeId(vid);
        blocks.push({ id: vid, title: (vTitle || humanizeId(vid)).slice(0, 48), body: slice, cat: 'Vistas', icon: '📄', forceInclude: true });
      }

      // 5) Floating Action Button (FAB)
      const fabRe = /<button\b([^>]*\b(?:id\s*=\s*["'](fab[A-Za-z0-9_-]*)["']|class\s*=\s*["'][^"']*\bfab-btn\b[^"']*["'])[^>]*)>([\s\S]*?)<\/button>/gi;
      let fabm;
      if ((fabm = fabRe.exec(html)) !== null) {
        const fid = attrVal(fabm[1], 'id') || 'fabAdd';
        if (!seenIds.has(fid)) {
          seenIds.add(fid);
          blocks.push({
            id: fid,
            title: 'Botón FAB (' + (attrVal(fabm[1], 'aria-label') || fid) + ')',
            body: fabm[0],
            cat: 'Navegación & FAB',
            icon: '➕',
            forceInclude: true
          });
        }
      }

      // 6) Navigation Drawer (id="sideDrawer" / *drawer*)
      const drwRe = /<(aside|nav|div)\b([^>]*\bid\s*=\s*["'](sideDrawer|[a-zA-Z0-9_-]*Drawer)["'][^>]*)>/i;
      const drwm = drwRe.exec(html);
      if (drwm) {
        const did = attrVal(drwm[2], 'id') || 'sideDrawer';
        if (!seenIds.has(did)) {
          seenIds.add(did);
          const slice = html.slice(drwm.index, Math.min(html.length, drwm.index + 14000));
          blocks.push({
            id: did,
            title: 'Menú Lateral (' + did + ')',
            body: slice,
            cat: 'Navegación & FAB',
            icon: '☰',
            forceInclude: true
          });
        }
      }

      // 7) Fallback: whole HTML document if nothing structured was detected
      if (!blocks.length && /<(input|select|textarea|button)\b/i.test(html)) {
        const titleM = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
        const cleanName = titleM ? stripTags(titleM[1]) : path.basename(relFile);
        blocks.push({
          id: path.basename(relFile, path.extname(relFile)),
          title: cleanName,
          body: html,
          cat: 'Vistas HTML',
          icon: '🧩'
        });
      }

      for (const blk of blocks.slice(0, 140)) {
        const { fields, buttons } = extractControlsFromHtml(blk.body, relFile, labelsMap);
        if (fields.length || buttons.length || blk.forceInclude) {
          screens.push({
            id: 'real_' + (startIdx + screens.length + 1) + '_' + blk.id.replace(/[^a-zA-Z0-9_-]/g, '_'),
            title: blk.title.slice(0, 48),
            file: relFile,
            icon: blk.icon,
            cat: blk.cat,
            meta: {
              title: blk.title.slice(0, 48),
              subtitle: 'Extraído en vivo de ' + relFile,
              width: 580,
              posReq: 'after_label',
              posHelp: 'after_req',
              posCurr: 'sides',
              posFooter: 'right',
              styleTpl: 'caudal_exec'
            },
            fields,
            buttons,
            relations: [],
            dbTable: ''
          });
        }
      }
      return screens;
    }

    if (req.method === 'POST' && pathname === '/api/project-map') {
      const body = await readJsonBody(req);
      const dir = path.resolve(body.dir || '');
      if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        return sendJson(res, 400, { ok: false, error: 'Carpeta inválida' });
      }
      const tree = walkTreeSafe(dir);
      const flat = [];
      (function collect(nodes) {
        for (const n of nodes) {
          if (n.type === 'file') flat.push(n.path);
          else if (n.children) collect(n.children);
        }
      })(tree);

      const htmlFiles = flat.filter(p => /\.(html?|htm)$/i.test(p) && !/(^|\/)(node_modules|\.git)\//i.test(p));
      const zipArchives = flat.filter(p => /\.zip$/i.test(p));
      const parsedScreens = [];
      for (const rel of htmlFiles.slice(0, 80)) {
        if (parsedScreens.length >= 150) break;
        const abs = path.join(dir, rel);
        try {
          const st = fs.statSync(abs);
          if (st.size > 8 * 1024 * 1024) continue;
          const content = fs.readFileSync(abs, 'utf8');
          const found = parseHtmlScreens(rel, content, parsedScreens.length);
          for (const sc of found) {
            if (parsedScreens.length < 150) parsedScreens.push(sc);
          }
        } catch {}
      }

      // Sort: Formularios & Modales first, then Vistas HTML (with most fields first)
      const catRank = { 'Navegación & FAB': 0, 'Formularios': 1, 'Modales': 2, 'Bottom Sheets': 3, 'Vistas': 4, 'Vistas HTML': 5 };
      parsedScreens.sort((a, b) => {
        const ra = catRank[a.cat] ?? 9;
        const rb = catRank[b.cat] ?? 9;
        if (ra !== rb) return ra - rb;
        return (b.fields.length + b.buttons.length) - (a.fields.length + a.buttons.length);
      });

      // Analyze .md documentation files so Synapse understands how the app works
      const mdFiles = flat.filter(p => /\.md$/i.test(p) && !/(^|\/)(node_modules|\.git)\//i.test(p));
      mdFiles.sort((a, b) => {
        const score = x => /readme|agents|memoria|arquitectura|changelog/i.test(x) ? 0 : 1;
        return score(a) - score(b);
      });
      const docsSummary = [];
      for (const rel of mdFiles.slice(0, 15)) {
        const abs = path.join(dir, rel);
        try {
          const st = fs.statSync(abs);
          if (st.size > 512 * 1024) continue;
          const txt = fs.readFileSync(abs, 'utf8');
          const lines = txt.split(/\r?\n/);
          const titleLine = lines.find(l => /^#\s+/.test(l)) || '';
          const headings = lines.filter(l => /^#{2,3}\s+/.test(l)).map(l => l.replace(/^#+\s*/, '').trim()).slice(0, 12);
          const snippet = lines.filter(l => l.trim() && !/^#/.test(l.trim()) && !/^```/.test(l.trim())).slice(0, 4).join(' ').slice(0, 260);
          docsSummary.push({
            file: rel,
            title: titleLine.replace(/^#+\s*/, '').trim() || path.basename(rel),
            lines: lines.length,
            headings,
            snippet
          });
        } catch {}
      }

      return sendJson(res, 200, {
        ok: true,
        dir,
        parsedScreens,
        docsSummary,
        zipArchives,
        summary: {
          totalFiles: flat.length,
          htmlFiles,
          views: flat.filter(p => /views|modal|screen|\.(html?|htm)$/i.test(p)),
          components: flat.filter(p => /component|\.(js|ts|jsx|tsx|gs)$/i.test(p)),
          flows: flat.filter(p => /flow|diagram|\.drawio$/i.test(p)),
          data: flat.filter(p => /\.(sql|json)$/i.test(p)),
          docs: flat.filter(p => /\.md$/i.test(p))
        }
      });
    }

    // 5g. Native Windows Folder Picker + Recent Projects (v2.1.0)
    const RECENT_FILE = path.join(ROOT_DIR, 'data', 'recent_projects.json');
    function readRecentProjects() {
      try {
        if (!fs.existsSync(RECENT_FILE)) return [];
        const arr = JSON.parse(fs.readFileSync(RECENT_FILE, 'utf8'));
        return Array.isArray(arr) ? arr.slice(0, 10) : [];
      } catch { return []; }
    }
    function saveRecentProject(dirPath) {
      const clean = String(dirPath || '').trim();
      if (!clean) return readRecentProjects();
      fs.mkdirSync(path.dirname(RECENT_FILE), { recursive: true });
      const prev = readRecentProjects().filter(p => p.path.toLowerCase() !== clean.toLowerCase());
      const next = [{ name: path.basename(clean) || clean, path: clean, openedAt: new Date().toISOString() }, ...prev].slice(0, 10);
      fs.writeFileSync(RECENT_FILE, JSON.stringify(next, null, 2), 'utf8');
      return next;
    }

    if (req.method === 'GET' && pathname === '/api/recent-projects') {
      return sendJson(res, 200, { ok: true, items: readRecentProjects() });
    }

    if (req.method === 'POST' && pathname === '/api/recent-projects') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, items: saveRecentProject(body.path) });
    }

    // Pinned / Favorite folders (persisted in data/pinned_folders.json)
    const PINNED_FILE = path.join(ROOT_DIR, 'data', 'pinned_folders.json');
    function readPinnedFolders() {
      try {
        if (!fs.existsSync(PINNED_FILE)) return [];
        const arr = JSON.parse(fs.readFileSync(PINNED_FILE, 'utf8'));
        return Array.isArray(arr) ? arr.slice(0, 20) : [];
      } catch { return []; }
    }
    function savePinnedFolders(list) {
      fs.mkdirSync(path.dirname(PINNED_FILE), { recursive: true });
      fs.writeFileSync(PINNED_FILE, JSON.stringify(list.slice(0, 20), null, 2), 'utf8');
      return list.slice(0, 20);
    }
    if (req.method === 'GET' && pathname === '/api/pinned-folders') {
      return sendJson(res, 200, { ok: true, items: readPinnedFolders() });
    }
    if (req.method === 'POST' && pathname === '/api/pinned-folders') {
      const body = await readJsonBody(req);
      const clean = String(body.path || '').trim();
      const action = body.action || 'toggle';
      if (!clean) return sendJson(res, 400, { ok: false, error: 'Ruta requerida' });
      const prev = readPinnedFolders();
      const exists = prev.some(p => p.path.toLowerCase() === clean.toLowerCase());
      let next = prev;
      if (action === 'remove' || (action === 'toggle' && exists)) {
        next = prev.filter(p => p.path.toLowerCase() !== clean.toLowerCase());
      } else if (!exists) {
        next = [{ name: body.label || path.basename(clean) || clean, path: clean }, ...prev];
      }
      return sendJson(res, 200, { ok: true, items: savePinnedFolders(next) });
    }

    if (req.method === 'GET' && pathname === '/api/list-dirs') {
      const os = require('node:os');
      const requested = String(urlObj.searchParams.get('dir') || '').trim();
      const showHidden = urlObj.searchParams.get('hidden') === '1';
      const SYSTEM_SKIP = new Set(['$recycle.bin', 'system volume information', 'recovery', '$windows.~bt']);
      const PROJECT_MARKERS = ['package.json', 'index.html', 'agents.md', 'forja.blueprint.json', 'synapse.blueprint.json', 'pyproject.toml', 'cargo.toml', '.git'];

      // 1. Enumerate available drives / roots (zero-subprocess, instant)
      let drives = [];
      if (process.platform === 'win32') {
        for (let code = 67; code <= 90; code++) {
          const root = String.fromCharCode(code) + ':\\';
          try { if (fs.existsSync(root)) drives.push(root); } catch {}
        }
      } else {
        drives = ['/'];
      }

      // 2. Quick shortcuts (auto-detect Google Drive, PMO projects, SynapseProjects + OS dirs)
      const home = os.homedir();
      const candidates = [
        { label: 'Inicio', path: home, icon: '🏠' },
        { label: 'Descargas', path: path.join(home, 'Downloads'), icon: '📥' },
        { label: 'Documentos', path: path.join(home, 'Documents'), icon: '📄' },
        { label: 'Escritorio', path: path.join(home, 'Desktop'), icon: '🖥' },
        { label: 'SynapseProjects', path: path.join(home, 'SynapseProjects'), icon: '⚡' }
      ];
      if (process.platform === 'win32') {
        for (const drv of drives) {
          for (const gName of ['My Drive', 'Mi unidad']) {
            const gRoot = path.join(drv, gName);
            if (fs.existsSync(gRoot)) {
              candidates.unshift({ label: 'Google Drive', path: gRoot, icon: '☁' });
              const pmo = path.join(gRoot, 'EDER ALOR (Drive)', '3.- OFFICES', '6.- PMO - OFICINA DE PROYECTOS');
              if (fs.existsSync(pmo)) {
                candidates.splice(1, 0, { label: 'PMO Proyectos', path: pmo, icon: '🚀' });
                const fin = path.join(pmo, 'App Finanzas Personales');
                if (fs.existsSync(fin)) candidates.splice(2, 0, { label: 'Finanzas', path: fin, icon: '💰' });
                const syn = path.join(pmo, 'Synapse Studio');
                if (fs.existsSync(syn)) candidates.splice(3, 0, { label: 'Synapse', path: syn, icon: '⚡' });
              }
            }
          }
        }
      }
      const shortcuts = candidates.filter(s => { try { return fs.existsSync(s.path) && fs.statSync(s.path).isDirectory(); } catch { return false; } });
      const pinned = readPinnedFolders();

      // 3. Resolve & validate target directory
      const target = requested ? path.resolve(requested) : home;
      try {
        const st = fs.statSync(target);
        if (!st.isDirectory()) {
          return sendJson(res, 400, { ok: false, error: 'La ruta no es una carpeta: ' + target, drives, shortcuts });
        }
      } catch (e) {
        return sendJson(res, 404, { ok: false, error: 'No se pudo acceder a la carpeta: ' + target, drives, shortcuts });
      }

      // 4. Read subdirectories safely (ignore symlinks & unreadable system dirs)
      let entries = [];
      try {
        entries = fs.readdirSync(target, { withFileTypes: true });
      } catch (e) {
        return sendJson(res, 403, { ok: false, error: 'Permiso denegado al leer: ' + target, current: target, parent: path.dirname(target) === target ? null : path.dirname(target), drives, shortcuts });
      }

      const dirs = [];
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        if (ent.isSymbolicLink && ent.isSymbolicLink()) continue;
        const low = ent.name.toLowerCase();
        if (SYSTEM_SKIP.has(low)) continue;
        if (!showHidden && ent.name.startsWith('.') && ent.name !== '.github') continue;
        const full = path.join(target, ent.name);
        let isProjectHint = false;
        try {
          for (const mk of PROJECT_MARKERS) {
            if (fs.existsSync(path.join(full, mk))) { isProjectHint = true; break; }
          }
        } catch {}
        dirs.push({ name: ent.name, path: full, isProjectHint });
      }

      dirs.sort((a, b) => {
        if (a.isProjectHint !== b.isProjectHint) return a.isProjectHint ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      });

      const truncated = dirs.length > 300;
      const parent = path.dirname(target) === target ? null : path.dirname(target);
      return sendJson(res, 200, {
        ok: true,
        current: target,
        parent,
        sep: path.sep,
        drives,
        shortcuts,
        pinned,
        dirs: truncated ? dirs.slice(0, 300) : dirs,
        truncated
      });
    }

    if (req.method === 'POST' && pathname === '/api/pick-folder') {
      if (process.platform !== 'win32') {
        return sendJson(res, 400, { ok: false, error: 'El selector nativo de carpetas solo está disponible en Windows local. Pega la ruta manualmente.' });
      }
      const { execFile } = require('node:child_process');
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$owner = New-Object System.Windows.Forms.Form',
        '$owner.TopMost = $true',
        '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
        '$owner.ShowInTaskbar = $true',
        '$owner.Opacity = 0',
        '$owner.Show()',
        '$owner.Activate()',
        '$f = New-Object System.Windows.Forms.FolderBrowserDialog',
        "$f.Description = 'Selecciona la carpeta raiz del proyecto para Synapse Studio'",
        '$f.ShowNewFolderButton = $false',
        'try { if ($f.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($f.SelectedPath) } } finally { $owner.Close(); $owner.Dispose() }'
      ].join('; ');
      return await new Promise((resolve) => {
        execFile('powershell.exe', ['-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-Command', psScript], { timeout: 120000, windowsHide: false }, (err, stdout) => {
          if (err) {
            sendJson(res, 500, { ok: false, error: 'No se pudo abrir el selector de Windows: ' + err.message });
            return resolve();
          }
          const picked = String(stdout || '').trim();
          if (!picked) {
            sendJson(res, 200, { ok: true, cancelled: true, path: '' });
            return resolve();
          }
          saveRecentProject(picked);
          sendJson(res, 200, { ok: true, cancelled: false, path: picked });
          resolve();
        });
      });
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
  console.log(`   SYNAPSE STUDIO v${getInstalledVersion()} (Contrato IA + Disco/SQLite + Auto-Update GitHub)`);
  console.log(`   URL:  http://${HOST}:${PORT}`);
  console.log(`   BD:   ${DB_PATH}`);
  console.log('   Pulsa Ctrl+C en esta ventana para detenerlo.');
  console.log('  ====================================================');
  console.log('');
});

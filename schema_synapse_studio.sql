-- ============================================================================
-- SYNAPSE STUDIO v1.0 — Base de Datos Local (SQLite 3)
-- Propósito: Almacenar proyectos, pantallas/formularios, plantillas reutilizables,
--            relaciones visuales, entidades backend, endpoints API e historial
--            para sincronizar cambios visuales con agentes de IA.
-- ============================================================================
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- 1. Proyectos administrados (desde 0 o existentes como Caudal)
CREATE TABLE IF NOT EXISTS projects (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  slug            TEXT NOT NULL UNIQUE,
  mode            TEXT NOT NULL CHECK (mode IN ('from_scratch', 'existing_app')),
  local_path      TEXT NOT NULL,                -- Ruta elegida por el usuario en su PC
  drive_folder_id TEXT,                         -- ID opcional de carpeta en Google Drive
  stack_frontend  TEXT DEFAULT 'HTML/Tailwind/JS',
  stack_backend   TEXT DEFAULT 'Node.js + SQLite',
  version         TEXT DEFAULT '0.1.0',
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. Pantallas, modales y formularios visuales de cada proyecto
CREATE TABLE IF NOT EXISTS screens_forms (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  screen_key      TEXT NOT NULL,                -- ej. 'modal_nueva_cuenta'
  title           TEXT NOT NULL,
  subtitle        TEXT,
  source_file     TEXT,                         -- ej. 'src/frontend/base.html'
  layout_prefs    TEXT NOT NULL DEFAULT '{}',   -- JSON: { reqPos, helpPos, currPos, footerAlign, modalWidth }
  fields_json     TEXT NOT NULL DEFAULT '[]',   -- JSON: lista ordenada de campos y propiedades
  buttons_json    TEXT NOT NULL DEFAULT '[]',   -- JSON: botones del pie, forma, color, icono, acción
  primitive_json  TEXT NOT NULL DEFAULT '{}',   -- JSON: estilos de ?, +/−, Calc
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(project_id, screen_key)
);

-- 3. Biblioteca global de plantillas reutilizables (botones, tarjetas, controles)
CREATE TABLE IF NOT EXISTS component_templates (
  code            TEXT PRIMARY KEY,             -- ej. 'PLT-BTN-001', 'CMP-017', 'CMP-018'
  name            TEXT NOT NULL,
  category        TEXT NOT NULL,                -- 'button' | 'input' | 'modal' | 'pattern' | 'backend'
  description     TEXT NOT NULL,
  visual_spec     TEXT NOT NULL DEFAULT '{}',   -- JSON: forma, colores, SVG, estados hover/active
  behavior_spec   TEXT NOT NULL DEFAULT '{}',   -- JSON: eventos, ARIA, acciones
  html_snippet    TEXT NOT NULL,
  css_snippet     TEXT,
  js_snippet      TEXT,
  status          TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('draft', 'approved', 'deprecated')),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 4. Grafo de relaciones visuales y lógicas (Frontend <-> Frontend / Frontend <-> Backend)
CREATE TABLE IF NOT EXISTS relations_graph (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  screen_id       TEXT REFERENCES screens_forms(id) ON DELETE CASCADE,
  from_node       TEXT NOT NULL,                -- ej. 'accGroup'
  to_node         TEXT NOT NULL,                -- ej. 'accCatalog'
  relation_kind   TEXT NOT NULL CHECK (relation_kind IN ('inherits', 'calculates', 'toggles', 'validates', 'persists_to')),
  rule_note       TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 5. Diseñador de Backend: Entidades / Tablas de la app destino
CREATE TABLE IF NOT EXISTS backend_entities (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  table_name      TEXT NOT NULL,                -- ej. 'accounts', 'transactions'
  description     TEXT,
  columns_json    TEXT NOT NULL DEFAULT '[]',   -- JSON: [{ name, sqlType, pk, nullable, unique, fk, linkedFieldId }]
  indexes_json    TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(project_id, table_name)
);

-- 6. Diseñador de Backend: Endpoints / Acciones de API
CREATE TABLE IF NOT EXISTS api_endpoints (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  entity_id       TEXT REFERENCES backend_entities(id) ON DELETE SET NULL,
  method          TEXT NOT NULL CHECK (method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  route_path      TEXT NOT NULL,                -- ej. '/api/v1/accounts'
  action_id       TEXT,                         -- Enlaza con ACTION_CATALOG del botón
  request_schema  TEXT NOT NULL DEFAULT '{}',   -- JSON Schema de entrada
  response_schema TEXT NOT NULL DEFAULT '{}',   -- JSON Schema de salida
  auth_required   INTEGER NOT NULL DEFAULT 1,
  notes           TEXT
);

-- 7. Historial de cambios (Undo/Redo + Diffs exactos para la IA)
CREATE TABLE IF NOT EXISTS change_history (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  screen_id       TEXT,
  summary         TEXT NOT NULL,
  diff_json       TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 8. Registro de exportaciones hacia agentes de IA (AGENTS.md + blueprint.json)
CREATE TABLE IF NOT EXISTS agent_exports (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  export_path     TEXT NOT NULL,
  schema_version  TEXT NOT NULL DEFAULT 'forja.blueprint.v1',
  checksum_sha256 TEXT,
  exported_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ==================== SEMILLA INICIAL DE PLANTILLAS APROBADAS ====================
INSERT OR IGNORE INTO component_templates (code, name, category, description, visual_spec, behavior_spec, html_snippet) VALUES
(
  'PLT-BTN-001',
  'Botón circular de ayuda (?) + Tarjeta auto-ajustable',
  'button',
  'Botón circular 16x16 silencioso en reposo con icono SVG regular; abre tarjeta azul auto-ajustable con soporte de viñetas y negritas.',
  '{"size":"16px","shape":"rounded-full","idleBg":"transparent","idleBorder":"rgba(100,116,139,0.42)","hoverColor":"#2563eb","activeBg":"#2563eb"}',
  '{"toggleTarget":"#hint_<id>","ariaExpanded":true,"supportsBullets":true,"autoGrow":true}',
  '<button type="button" class="btn-help-tpl" data-help-for="{{id}}" aria-expanded="false" aria-controls="hint_{{id}}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><circle cx="12" cy="17.5" r="0.8" fill="currentColor" stroke="none"/></svg></button>'
),
(
  'CMP-017',
  'Calculadora Financiera 3 Modos',
  'modal',
  'Calculadora con display total grande, expresión superior con operadores teal, copiar, historial y botón compacto Aplicar.',
  '{"modes":["basic","iva","split"],"applyBtn":"emerald","copyBtn":true,"historyBtn":true}',
  '{"keyboardEnter":"apply","safeParser":true}',
  '<!-- CMP-017 Calculator Modal -->'
),
(
  'CMP-018',
  'Toggle de Signo (+ / −) Contextual',
  'button',
  'Botón 28x28 tonal esmeralda/rosa que invierte signo del monto y actualiza interpretación contable en vivo.',
  '{"size":"28px","shape":"rounded-lg","posColor":"#059669","negColor":"#e11d48"}',
  '{"updatesSignMeaning":true}',
  '<button type="button" data-sign-for="{{id}}" class="w-7 h-7 rounded-lg font-extrabold">+</button>'
);

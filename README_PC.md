# Synapse Studio — Aplicacion Local para Windows (v1.2.0)

**Synapse Studio** es un estudio visual de desarrollo de aplicaciones con IA, asignacion de roles/funciones/permisos, base de datos **SQLite nativa** (`node:sqlite`) y puente determinista hacia agentes IA (`AGENTS.md`, `forja.blueprint.json`, `schema.sql`).

## Instalacion en Windows
1. Haz doble clic en **`INSTALAR_EN_WINDOWS.bat`**.
2. Se instala en `%LOCALAPPDATA%\SynapseStudio` (tu base de datos `data\synapse_studio.db` **nunca** se sincroniza a Google Drive).
3. Se crean accesos directos **Synapse Studio** en **Menu Inicio** y **Escritorio** con el icono oficial **`synapse.ico`**.

## Actualizaciones desde Google Drive
- Ejecuta **`ACTUALIZAR_SYNAPSE.bat`** o usa el boton de actualizacion dentro de la app.
- Antes de actualizar, tu base de datos se respalda automaticamente en `data\backups\synapse_studio_prev.db`.

## Identidad Oficial
- **Logo vector:** `public/icon.svg`
- **Icono Windows multi-tamano:** `public/synapse.ico` (16, 24, 32, 48, 64, 128, 256 px)
- **PWA / App Icon:** `public/synapse-logo-512.png`

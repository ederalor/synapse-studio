# Synapse Studio — Aplicación Local para Windows (v2.11.0)

**Synapse Studio** es un estudio visual de desarrollo de aplicaciones con IA, asignación de roles/funciones/permisos, base de datos **SQLite nativa** (`node:sqlite`), contrato ejecutable `SYNAPSE_CHANGE_CONTRACT` con diff real y puente determinista hacia agentes IA (`AGENTS.md`, `forja.blueprint.json`, `schema.sql`).

## Instalación en Windows
1. Haz doble clic en **`INSTALAR_EN_WINDOWS.bat`**.
2. Se instala en `%LOCALAPPDATA%\SynapseStudio` (tu base de datos `data\synapse_studio.db` **nunca** se sincroniza a Google Drive ni a GitHub).
3. Se crean accesos directos **Synapse Studio** en **Menú Inicio** y **Escritorio** con el ícono oficial **`synapse.ico`**.

## Actualizaciones (GitHub y Google Drive)
- **Desde la app:** Menú **Herramientas → Buscar actualizaciones (GitHub)** o haz clic en el badge de versión cuando aparezca una nueva versión disponible en `ederalor/synapse-studio`.
- **Automática al abrir:** `INICIAR_APP.ps1` consulta `version.json` en GitHub y actualiza los archivos respaldando primero `data\synapse_studio.db` en `data\backups\`.
- **Manual desde Drive:** Ejecuta **`ACTUALIZAR_SYNAPSE.bat`** dentro de la carpeta sincronizada.

## Identidad Oficial
- **Logo vector:** `public/icon.svg`
- **Ícono Windows multi-tamaño:** `public/synapse.ico` (16, 24, 32, 48, 64, 128, 256 px)
- **PWA / App Icon:** `public/synapse-logo-512.png`

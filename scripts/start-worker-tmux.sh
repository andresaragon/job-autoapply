#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# scripts/start-worker-tmux.sh
# Arranque idempotente y seguro del pipeline JobAutoApply en tmux para WSL2
# ==============================================================================

SESSION_NAME="job-autoapply"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$REPO_ROOT/.env.local"

# 1. Validar precondiciones antes de lanzar procesos
if ! command -v tmux >/dev/null 2>&1; then
  echo >&2 "❌ Error: 'tmux' no está instalado en el sistema."
  echo >&2 "   Instálalo con: sudo apt install tmux"
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo >&2 "❌ Error: 'node' no está instalado o no se encuentra en el PATH."
  exit 1
fi

# Validar versión mínima de Node.js (>= 20.6.0 para soporte nativo de --env-file)
NODE_VERSION_STR=$(node -v | sed 's/^v//')
NODE_MAJOR=$(echo "$NODE_VERSION_STR" | cut -d. -f1)
NODE_MINOR=$(echo "$NODE_VERSION_STR" | cut -d. -f2)

if [ "$NODE_MAJOR" -lt 20 ] || { [ "$NODE_MAJOR" -eq 20 ] && [ "$NODE_MINOR" -lt 6 ]; }; then
  echo >&2 "❌ Error: Se requiere Node.js >= 20.6.0 para admitir la bandera nativa --env-file."
  echo >&2 "   Versión de Node detectada: v$NODE_VERSION_STR"
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  echo >&2 "❌ Error: Archivo de configuración .env.local no encontrado en:"
  echo >&2 "   $REPO_ROOT"
  echo >&2 "   Copia .env.example o crea .env.local con las credenciales requeridas."
  exit 1
fi

# Advertir si DISPLAY está vacío (requerido para Chromium visual en WSLg)
if [ -z "${DISPLAY:-}" ]; then
  echo "⚠️  Advertencia: \$DISPLAY no está configurado."
  echo "   WSLg o un servidor X11 es necesario para observar el navegador visualmente."
  echo "   Si estás en modo headless, el worker continuará sin interfaz gráfica."
fi

# 2. Idempotencia: Verificar si la sesión tmux ya existe
if tmux has-session -t "$SESSION_NAME" 2>/dev/null; then
  echo "ℹ️  La sesión tmux '$SESSION_NAME' ya está en ejecución."
  echo "   Para adjuntarte a ella ejecuta:"
  echo "   tmux attach -t $SESSION_NAME"
  exit 0
fi

# 3. Crear sesión tmux desacoplada y configurar ventanas
echo "🚀 Iniciando sesión tmux '$SESSION_NAME'..."

# Ventana 1: api (Next.js dev server)
tmux new-session -d -s "$SESSION_NAME" -n "api" -c "$REPO_ROOT"
tmux send-keys -t "$SESSION_NAME:api" "npm run dev" C-m

# Ventana 2: worker (Playwright worker en modo poll con carga segura de entorno)
tmux new-window -t "$SESSION_NAME" -n "worker" -c "$REPO_ROOT"
tmux send-keys -t "$SESSION_NAME:worker" "sleep 4 && node --env-file=.env.local worker/autoapply-playwright.mjs --poll --interval 15000" C-m

echo "✅ Sesión tmux '$SESSION_NAME' iniciada exitosamente."
echo "   - Ventana 1 ('api'): Servidor Next.js (npm run dev)"
echo "   - Ventana 2 ('worker'): Worker Playwright (node --env-file=.env.local worker/autoapply-playwright.mjs --poll --interval 15000)"
echo ""
echo "👉 Para adjuntarte a la sesión: tmux attach -t $SESSION_NAME"
echo "👉 Para salir de tmux sin detener los procesos: presiona Ctrl+B y luego D"

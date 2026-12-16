#!/bin/bash
# Arranca la pantalla virtual, el servidor VNC (solo dentro del contenedor), noVNC y el lanzador.
# El contenedor termina cuando termina el lanzador (confirmación, tiempo agotado o navegador cerrado).
set -euo pipefail

: "${VNC_PASSWORD:?falta VNC_PASSWORD}"
[[ "$VNC_PASSWORD" =~ ^[A-Za-z0-9]{8}$ ]] || { echo '{"evento":"config_invalida","mensaje":"VNC_PASSWORD debe tener 8 caracteres alfanuméricos (VNC solo usa 8)"}'; exit 1; }
export DISPLAY=:99
SCREEN="${SCREEN:-800x1400x24}"
WIN="${SCREEN%x*}"; export WINDOW_SIZE="${WINDOW_SIZE:-${WIN/x/,}}"

# Sistema de archivos de solo lectura: todo lo que escriben Xvfb y Chromium va a /tmp.
export HOME=/tmp/home XDG_CONFIG_HOME=/tmp/home/.config XDG_CACHE_HOME=/tmp/home/.cache
mkdir -p "$HOME" -m 1777 /tmp/.X11-unix 2>/dev/null || mkdir -p "$HOME" /tmp/.X11-unix
pids=()
limpiar() { kill "${pids[@]}" 2>/dev/null || true; }
trap limpiar EXIT

Xvfb "$DISPLAY" -screen 0 "$SCREEN" -nolisten tcp >/tmp/xvfb.log 2>&1 & pids+=($!)
for _ in $(seq 50); do [ -S /tmp/.X11-unix/X99 ] && break; sleep 0.1; done
[ -S /tmp/.X11-unix/X99 ] || { echo '{"evento":"error","mensaje":"Xvfb no arrancó"}'; exit 1; }

# La contraseña va a un archivo en /tmp (del contenedor) y no aparece en la línea de comandos.
x11vnc -storepasswd "$VNC_PASSWORD" /tmp/vnc.pass >/dev/null 2>&1
unset VNC_PASSWORD
# -localhost: solo noVNC (dentro del contenedor) llega a VNC. -nevershared: un solo visor a la vez.
x11vnc -display "$DISPLAY" -rfbauth /tmp/vnc.pass -rfbport 5900 -localhost -forever -nevershared -noxdamage -quiet >/tmp/x11vnc.log 2>&1 & pids+=($!)
# noVNC escucha en todas las interfaces DEL CONTENEDOR; run.sh solo lo publica en 127.0.0.1 del anfitrión.
websockify --web /usr/share/novnc 0.0.0.0:6080 127.0.0.1:5900 >/tmp/websockify.log 2>&1 & pids+=($!)
echo '{"evento":"pantalla_lista","novnc":"vnc.html","puerto":6080}'

# Sin exec: el trap debe poder apagar Xvfb, x11vnc y websockify cuando el lanzador termine.
node /app/launcher.mjs

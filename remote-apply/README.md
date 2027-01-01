# `remote-apply/`: postular desde el celular (navegador remoto)

El digest de Telegram tiene el botón **Postular**. Al tocarlo, un contenedor efímero abre la vacante en un Chromium **con
cabeza** y con la extensión de `extension/` cargada, que llena el formulario. Tú abres ese navegador desde el celular
(noVNC), revisas, **resuelves el CAPTCHA y pulsas Enviar**. Al llegar la página de «gracias», la extensión marca la vacante
como postulada y el contenedor se apaga.

## Límites que no se mueven
- **Nunca envía el formulario ni resuelve un CAPTCHA.** No hay solver, ni User-Agent falso, ni parches contra la detección
  (el navegador se anuncia como automatizado y eso puede aumentar los CAPTCHAs; se acepta). Una prueba revisa que el código
  del lanzador no contenga clics, teclas, escritura ni `submit`.
- Los secretos (perfil con `diversity`, token del tracker, CV) **no están en el repo ni en la imagen**: se montan en solo
  lectura desde una carpeta del anfitrión (modo 700, archivos 600).
- n8n no toca Docker. Quien lanza el contenedor es `host/poller.py` en el anfitrión.

## Piezas
| Archivo | Qué hace |
|---|---|
| `Dockerfile`, `build.sh` | Imagen multiarquitectura (amd64 y arm64): Xvfb + x11vnc + noVNC + Chromium de Playwright + la extensión. `build.sh` arma un contexto mínimo. |
| `entrypoint.sh` | Pantalla virtual (800x1400 por defecto, `SCREEN=` la cambia), x11vnc solo dentro del contenedor, noVNC con contraseña, y el lanzador. |
| `launcher.mjs` | Playwright (`launchPersistentContext`, `--load-extension`): escribe perfil, tracker y CV en `chrome.storage.local`, abre la vacante, mide (sin tocar nada) si aparece un CAPTCHA y se apaga a los 10 min o al confirmarse. Emite una línea JSON por evento. |
| `run.sh` | `docker run --rm --init --memory=1536m --cpus=1 --pids-limit=512 --cap-drop=ALL --read-only`, noVNC publicado solo en `127.0.0.1`, contraseña nueva por ejecución, vigilante que mata el contenedor si no se apagara. |
| `host/poller.py` | Una pasada por ejecución: lee las vacantes `postular_solicitada` del tracker, lanza `run.sh`, manda el enlace y la contraseña por Telegram y, si no hubo confirmación, devuelve la fila a `propuesta`. |

## Probar en local
```bash
remote-apply/build.sh job-autoapply-remote:test          # ~2,2 GB descomprimida (615 MB comprimida)
CHROMIUM_PATH=<chromium> node --test remote-apply/test/launcher.test.mjs   # lanzador + extensión real, sin pantalla
python3 -m unittest remote-apply/test/poller_test.py -v                    # poller con tracker y Telegram simulados
node remote-apply/test/container.mjs job-autoapply-remote:test            # contenedor real: Xvfb, noVNC, llenado y confirmación
```
`npm run test:remote-apply` corre las dos primeras. La del contenedor necesita Docker y usa `--network=host` (solo en la prueba) y el puerto 6080.

## Carpeta de secretos (la crea y la llena la persona, fuera del repo)
`~/.config/postular-remoto/` (o `$REMOTE_APPLY_SECRETS`), `chmod 700`; cada archivo `chmod 600`:
`perfil.json` (el `candidateProfile` de la extensión, con `diversity`), `tracker_url`, `tracker_token`,
`cv-es.pdf`, `cv-en.pdf` (la clave del nombre es el `cv_sugerido` del tracker), y para el poller:
`telegram_bot_token`, `telegram_chat_id`, `novnc_base_url`. `run.sh` se niega a correr con permisos más abiertos. Al contenedor solo se montan `perfil.json`, `tracker_token` y los CV: el token del bot de Telegram nunca entra.
Un valor de entorno de Docker admite 128 KB como máximo y un CV lo supera: por eso los archivos.

## Instalación en el VPS (NADA de esto está hecho)
1. **Tailscale** en el VPS (la persona inicia sesión) y publicar noVNC solo en la tailnet, por ejemplo
   `tailscale serve --bg --https=6080 http://127.0.0.1:6080`; `novnc_base_url` = `https://<máquina>.<tailnet>.ts.net:6080`.
   (Sintaxis de `tailscale serve` sin verificar en esa versión.) Nunca abrir el puerto en el firewall público.
2. Construir la imagen **en el VPS** (arm64): `remote-apply/build.sh`. Ojo con el disco: la imagen descomprimida pesa ~2 GB; comprueba el espacio libre antes.
3. Crear la carpeta de secretos y copiar el perfil, los CV y los tokens.
4. Temporizador de systemd (usuario con acceso a Docker; no el de n8n):
   ```ini
   # ~/.config/systemd/user/postular-remoto.service
   [Service]
   Type=oneshot
   ExecStart=/usr/bin/python3 %h/job-autoapply/remote-apply/host/poller.py
   # ~/.config/systemd/user/postular-remoto.timer
   [Timer]
   OnBootSec=1min
   OnUnitActiveSec=30s
   [Install]
   WantedBy=timers.target
   ```
   Una pasada que ya tiene un contenedor corriendo sale en seguida (candado de archivo): nunca hay dos a la vez.
5. En Supabase (con OK): migración `20261215_postular_solicitada.sql` y `supabase functions deploy empleo-autofill --no-verify-jwt`;
   en n8n: reimportar `empleo-digest-telegram.json`.

## Qué ve la persona en Telegram
1. Toca **Postular** → «Solicitada». 2. En ≤30 s llega el enlace a noVNC y la contraseña de esa sesión.
3. «Formulario llenado» (y «salió un CAPTCHA» si aplica). 4. Resuelve, envía. 5. «Postulación confirmada».
Si se cierra o vence sin confirmar: la vacante vuelve a `propuesta` y llegan los botones Postular otra vez / Postulé / Descartar
(si ya enviaste y la detección falló, **Postulé** lo registra).
Si el navegador no llega a abrir, el aviso trae el motivo (por ejemplo «Permission denied: run.sh» o el error de docker), la
vacante vuelve a `propuesta` y ese fallo no gasta sus 3 intentos. Al copiar los archivos al VPS, `run.sh` debe seguir
siendo ejecutable (en git está como `100755`).

## Medir la fricción de la IP
`~/.local/state/postular-remoto/eventos.jsonl` (sin contraseñas ni tokens) guarda `lanzando`, `llenado`, `captcha`,
`confirmada`, `sin_confirmar`…: cuántas ejecuciones vieron un CAPTCHA. Si son demasiadas, el siguiente paso es un Exit Node de
Tailscale a nivel de red, sin tocar este código (necesita un equipo en casa siempre encendido).

## Seguridad: decisiones
- **noVNC:** el contenedor lo expone en `0.0.0.0` *dentro* de su red; `run.sh` lo publica en `127.0.0.1` del anfitrión. La
  contraseña (8 caracteres alfanuméricos al azar, el límite de VNC) se genera en cada ejecución y muere con el contenedor; no es de
  una sola conexión porque el celular se desconecta a menudo. Un visor a la vez (`-nevershared`). Complementa a Tailscale, no lo sustituye.
- **Chromium sin sandbox interno** (`--no-sandbox` es el valor por defecto de Playwright en contenedores): el aislamiento es el
  contenedor (usuario sin privilegios, `--cap-drop=ALL`, `no-new-privileges`, sistema de archivos de solo lectura, 1,5 GB, 1 CPU, 512 procesos).
- El contenedor tiene salida a Internet (necesita el portal y el tracker). Quien abre páginas de empleo ahí es la persona.
- El poller y el lanzador solo abren enlaces https de Greenhouse, Lever o Ashby (donde actúa la extensión), comprobando el host con un parser de URL (sin usuario, puerto ni `\\`).
- Una fila no se queda colgada: tras 3 intentos sin confirmar el poller la devuelve a `propuesta` y avisa; `empleo-autofill` lista primero las `postular_solicitada`, así el límite de 30 no las oculta.
- La contraseña y el enlace se mandan solo cuando el contenedor avisa que la pantalla está lista.

## Sin verificar
- **arm64**: la imagen solo se construyó y probó en amd64. Playwright ofrece Chromium para linux-arm64 (la URL existe, 208 MB)
  y Debian bookworm tiene los paquetes en arm64, pero no se ejecutó.
- **Tailscale/`tailscale serve`**, el firewall del VPS y el temporizador: sin instalar ni probar.
- Escritura/uso de noVNC **desde un celular real** (teclado, zoom, desafío de imágenes de hCaptcha).
- Que el CAPTCHA acepte la IP del VPS (solo se sabe con una postulación real; el poller lo mide).
- Las páginas reales de confirmación de Lever, Greenhouse y Ashby (ver `extension/README.md`).
- Que `--user "$(id -u):$(id -g)"` funcione con un uid distinto de 1000 (solo se probó con 1000).

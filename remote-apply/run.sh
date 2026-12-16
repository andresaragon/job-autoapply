#!/usr/bin/env bash
# Lanza UN navegador remoto efímero para una vacante. Sale cuando el contenedor termina (--rm).
#   remote-apply/run.sh --url https://jobs.lever.co/empresa/<uuid>/apply [opciones]
#
# Opciones:  --secrets DIR   carpeta con los secretos (por defecto $REMOTE_APPLY_SECRETS o ~/.config/postular-remoto)
#            --image TAG     imagen (por defecto job-autoapply-remote:local)
#            --port N        puerto de noVNC en 127.0.0.1 del anfitrión (por defecto 6080)
#            --timeout-min N minutos de vida (por defecto 10)
#            --dry-run       imprime el comando de docker (sin secretos) y no lo ejecuta
#            --docker-arg X  argumento extra de docker run (repetible; SOLO para pruebas locales)
#
# Carpeta de secretos (modo 700; cada archivo 600), NUNCA dentro del repo. Al contenedor solo van perfil.json, tracker_token y los CV:
#   perfil.json      candidateProfile de la extensión (con `diversity`)
#   tracker_url      https://<proyecto>.supabase.co/functions/v1/empleo-autofill
#   tracker_token    el AUTOFILL_TOKEN
#   cv-es.pdf, cv-en.pdf ...   un CV por clave (la clave es el cv_sugerido del tracker, en mayúsculas)
#
# stdout: líneas JSON. La primera con "evento":"novnc" trae la contraseña de ESTA ejecución (8 caracteres, al azar,
# válida solo mientras viva el contenedor). noVNC queda en 127.0.0.1: para llegar desde el celular, publícalo por
# Tailscale (tailscale serve) o un túnel SSH; nunca abras el puerto a Internet.
set -euo pipefail

url="" secrets="${REMOTE_APPLY_SECRETS:-$HOME/.config/postular-remoto}" image="job-autoapply-remote:local" port=6080 minutos=10 dry=0 extra=()
while [ $# -gt 0 ]; do
  case "$1" in
    --url) url="$2"; shift 2;;
    --secrets) secrets="$2"; shift 2;;
    --image) image="$2"; shift 2;;
    --port) port="$2"; shift 2;;
    --timeout-min) minutos="$2"; shift 2;;
    --dry-run) dry=1; shift;;
    --docker-arg) extra+=("$2"); shift 2;;
    *) echo "opción desconocida: $1" >&2; exit 2;;
  esac
done
[[ "$url" =~ ^https://[^[:space:]]+$ ]] || { echo "--url debe ser https" >&2; exit 2; }
# (El lanzador comprueba además que el host sea de Greenhouse, Lever o Ashby.)
[[ "$port" =~ ^[0-9]+$ && "$minutos" =~ ^[0-9]+$ && "$minutos" -ge 1 && "$minutos" -le 30 ]] || { echo "--port y --timeout-min (1-30) deben ser números" >&2; exit 2; }

# Permisos: la carpeta y los archivos solo los lee su dueño.
[ -d "$secrets" ] || { echo "no existe la carpeta de secretos: $secrets" >&2; exit 2; }
[ "$(stat -c %a "$secrets")" = 700 ] || { echo "la carpeta de secretos debe ser modo 700: $secrets" >&2; exit 2; }
for f in perfil.json tracker_url tracker_token; do
  [ -f "$secrets/$f" ] || { echo "falta $secrets/$f" >&2; exit 2; }
done
for f in "$secrets"/*; do
  case "$(stat -c %a "$f")" in 600|400) ;; *) echo "permisos inseguros (usa 600): $f" >&2; exit 2;; esac
done

# Solo se monta lo que el navegador necesita (no el token del bot de Telegram ni otros secretos del anfitrión).
montajes=()
for f in perfil.json tracker_token; do montajes+=(-v "$secrets/$f:/run/secrets/$f:ro"); done

# Un CV por archivo cv-<clave>.pdf.
cvs=()
for f in "$secrets"/cv-*.pdf; do
  [ -e "$f" ] || continue
  clave="$(basename "$f" .pdf)"; clave="${clave#cv-}"; clave="$(echo "$clave" | tr 'a-z-' 'A-Z_')"
  cvs+=(-e "CV_${clave}_FILE=/run/secrets/$(basename "$f")")
  montajes+=(-v "$f:/run/secrets/$(basename "$f"):ro")
done

pw="$(head -c 256 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-8)"
[ "${#pw}" -eq 8 ] || { echo "no se pudo generar la contraseña" >&2; exit 1; }
name="postular-remoto-$$"

args=(run --rm --init --name "$name"
  --user "$(id -u):$(id -g)"
  --memory=1536m --memory-swap=1536m --cpus=1 --pids-limit=512 --shm-size=512m
  --cap-drop=ALL --security-opt=no-new-privileges
  --read-only --tmpfs /tmp:rw,exec,nosuid,size=512m
  -p "127.0.0.1:${port}:6080"
  "${montajes[@]}"
  -e VNC_PASSWORD -e JOB_URL="$url" -e TIMEOUT_MIN="$minutos"
  -e CANDIDATE_PROFILE_FILE=/run/secrets/perfil.json
  -e TRACKER_URL="$(tr -d '[:space:]' < "$secrets/tracker_url")"
  -e TRACKER_TOKEN_FILE=/run/secrets/tracker_token
  ${extra[@]+"${extra[@]}"} ${cvs[@]+"${cvs[@]}"} "$image")

if [ "$dry" = 1 ]; then printf 'docker'; printf ' %q' "${args[@]}"; echo; exit 0; fi

# Red de seguridad por si el lanzador no se apagara: pasado el tiempo más un margen, se mata el contenedor.
# Va en su propio grupo de procesos y sin heredar stdout/stderr (si no, quien lea la salida no vería el fin
# hasta que acabara el sleep); al terminar este script se mata el grupo entero.
setsid bash -c 'sleep "$1"; docker kill "$2"' _ $((minutos * 60 + 90)) "$name" >/dev/null 2>&1 </dev/null & vigilante=$!
trap 'kill -- "-$vigilante" 2>/dev/null || true' EXIT

printf '{"evento":"novnc","puerto":%s,"ruta":"/vnc.html?autoconnect=1&resize=scale","password":"%s","contenedor":"%s"}\n' "$port" "$pw" "$name"
export VNC_PASSWORD="$pw"
set +e
docker "${args[@]}"
codigo=$?
exit "$codigo"

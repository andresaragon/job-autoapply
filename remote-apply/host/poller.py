#!/usr/bin/env python3
"""Script del anfitrión: recoge las vacantes en `postular_solicitada` y lanza el navegador remoto (run.sh).

Una pasada por ejecución (la dispara un temporizador de systemd o cron cada minuto). Solo la biblioteca estándar.
  1. Pide al tracker (función empleo-autofill, con su token) las vacantes pendientes y se queda con las solicitadas.
  2. Toma UNA (un contenedor a la vez; un candado de archivo evita pasadas solapadas), saca el enlace del formulario
     de sus notas («Formulario: https://…») y ejecuta run.sh.
  3. Manda por Telegram el enlace a noVNC y la contraseña de esa ejecución. NUNCA envía la postulación: eso lo hace la
     persona en el navegador remoto.
  4. Al terminar: código 0 = la extensión ya la marcó como postulada. Cualquier otro: devuelve la fila a `propuesta`
     (accion=devolver) y manda los botones Postular / Postulé / Descartar por si la persona ya había enviado.
  5. Si el navegador no llega a abrir (run.sh sin permiso, docker caído, falta un secreto…), el aviso lleva el motivo.

Configuración en la carpeta de secretos (la misma de run.sh; archivos 600, fuera del repo):
  tracker_url, tracker_token, telegram_bot_token, telegram_chat_id, novnc_base_url (https://<host>.<tailnet>.ts.net:6080)
Entorno opcional: POSTULAR_SECRETS, POSTULAR_STATE, RUN_SH, TELEGRAM_API_BASE (solo pruebas).
"""
import fcntl
import html
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

AQUI = Path(__file__).resolve().parent
SECRETOS = Path(os.environ.get("POSTULAR_SECRETS", Path.home() / ".config/postular-remoto"))
ESTADO = Path(os.environ.get("POSTULAR_STATE", Path.home() / ".local/state/postular-remoto"))
RUN_SH = os.environ.get("RUN_SH", str(AQUI.parent / "run.sh"))
TELEGRAM = os.environ.get("TELEGRAM_API_BASE", "https://api.telegram.org")
MAX_INTENTOS = 3
# La extensión solo actúa en estos portales: abrir otros no serviría y ampliaría lo que el contenedor visita.
PORTALES = re.compile(r"(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com)$")


def leer(nombre):
    return (SECRETOS / nombre).read_text().strip()


def http(metodo, url, cuerpo=None, cabeceras=None):
    datos = None if cuerpo is None else json.dumps(cuerpo).encode()
    req = urllib.request.Request(url, datos, {"content-type": "application/json", **(cabeceras or {})}, method=metodo)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {}
        finally:
            e.close()


def tracker(metodo="GET", cuerpo=None):
    return http(metodo, leer("tracker_url"), cuerpo, {"x-autofill-token": leer("tracker_token")})


def telegram(texto, botones=None):
    """Mensaje al chat del dueño. Un fallo de Telegram se registra y no detiene el proceso."""
    cuerpo = {"chat_id": leer("telegram_chat_id"), "text": texto, "parse_mode": "HTML", "disable_web_page_preview": True}
    if botones:
        cuerpo["reply_markup"] = {"inline_keyboard": botones}
    try:
        estado = http("POST", f"{TELEGRAM}/bot{leer('telegram_bot_token')}/sendMessage", cuerpo)[0]
        if estado != 200:
            log("telegram_fallo", http=estado)
    except Exception as e:  # noqa: BLE001
        log("telegram_fallo", error=type(e).__name__)


def log(evento, **datos):
    """Una línea JSON por evento en state/eventos.jsonl (sin contraseñas ni tokens): sirve para medir CAPTCHAs."""
    ESTADO.mkdir(parents=True, exist_ok=True)
    with open(ESTADO / "eventos.jsonl", "a") as f:
        f.write(json.dumps({"t": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "evento": evento, **datos}, ensure_ascii=False) + "\n")


def https_permitida(c):
    """True si es https, sin usuario, puerto ni caracteres raros, y el host (según un parser) es un portal soportado."""
    if not isinstance(c, str) or re.search(r"[\\\s\x00-\x1f]", c) or not c.startswith("https://"):
        return False
    try:
        u = urllib.parse.urlsplit(c)
        return bool(u.hostname) and u.username is None and u.password is None and u.port is None and bool(PORTALES.search(u.hostname.lower()))
    except ValueError:
        return False


def formulario_url(v):
    """Enlace https del formulario en un portal soportado, o None."""
    notas = str(v.get("notas") or "")
    candidatos = []
    m = re.search(r"Formulario:\s*(https://[^\s|<>\"')]+)", notas, re.I)
    if m:
        candidatos.append(m.group(1))
    candidatos.append(str(v.get("url") or ""))
    for c in candidatos:
        c = c.rstrip(".,;:")
        if https_permitida(c):
            return c
    return None


def botones(id_):
    return [[{"text": "🚀 Postular otra vez", "callback_data": f"lanz:{id_}"}],
            [{"text": "✅ Postulé", "callback_data": f"post:{id_}"}, {"text": "❌ Descartar", "callback_data": f"desc:{id_}"}]]


def devolver(id_):
    """Código HTTP del tracker, o 0 si no respondió (el aviso por Telegram debe salir igual)."""
    try:
        return tracker("POST", {"id": int(id_), "accion": "devolver"})[0]
    except (OSError, ValueError) as e:
        log("devolver_fallo", id=str(id_), error=type(e).__name__)
        return 0


def motivo_legible(texto, *ocultar):
    """Las últimas líneas útiles de un error, sin tokens ni contraseñas, para Telegram y el registro."""
    for nombre in ("telegram_bot_token", "tracker_token"):
        try:
            ocultar += (leer(nombre),)
        except (OSError, ValueError):
            pass
    for secreto in filter(None, ocultar):
        texto = texto.replace(secreto, "***")
    # docker cierra sus errores con una línea de ayuda que no dice nada del fallo.
    lineas = [x.strip() for x in texto.splitlines() if x.strip() and "docker run --help" not in x]
    return " · ".join(lineas[-3:])[-300:]


def esc(x):
    return html.escape(str(x or ""), quote=False)


def intentos(id_, sumar=False):
    f = ESTADO / "intentos.json"
    datos = json.loads(f.read_text()) if f.exists() else {}
    if sumar:
        datos[str(id_)] = datos.get(str(id_), 0) + 1
        ESTADO.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(datos))
    return datos.get(str(id_), 0)


def olvidar_intentos(id_):
    f = ESTADO / "intentos.json"
    if f.exists():
        datos = json.loads(f.read_text())
        datos.pop(str(id_), None)
        f.write_text(json.dumps(datos))


def lanzar(v, url):
    id_, nombre = str(v["id"]), f"{esc(v.get('empresa'))} — {esc(v.get('titulo'))}"
    try:
        base = leer("novnc_base_url").rstrip("/")
        p = subprocess.Popen([RUN_SH, "--url", url], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    except (OSError, ValueError) as e:
        # Sin esto la pasada moría con un traceback y la persona no se enteraba (31-dic: run.sh sin permiso de ejecución).
        archivo = f": {Path(e.filename).name}" if getattr(e, "filename", None) else ""
        return None, False, motivo_legible((getattr(e, "strerror", None) or type(e).__name__) + archivo)
    visto = {"novnc": False}
    error = ""
    info = {}
    for linea in p.stdout:
        try:
            e = json.loads(linea)
        except ValueError:
            continue
        ev = e.get("evento")
        if ev == "novnc":
            info.update(e)  # run.sh lo imprime antes de arrancar docker: el aviso espera a «pantalla_lista»
        elif ev == "pantalla_lista" and info:
            visto["novnc"] = True
            e = info
            log("novnc", id=id_, contenedor=e.get("contenedor"))  # sin la contraseña
            telegram(f"🖥 <b>{nombre}</b>\nAbre el navegador remoto (solo por Tailscale):\n{esc(base)}{esc(e.get('ruta'))}\n"
                     f"Contraseña de esta sesión: <code>{esc(e.get('password'))}</code>\n"
                     "Revisa lo llenado, resuelve el CAPTCHA si sale y pulsa Enviar tú. Se apaga en 10 min.")
        elif ev == "llenado":
            log("llenado", id=id_)
            telegram("✍️ La extensión terminó de llenar el formulario. Revisa los campos en naranja y envía.")
        elif ev == "sin_llenado":
            log("sin_llenado", id=id_)
            telegram("⚠️ La extensión no llenó el formulario (¿vacante distinta a la del tracker?). Puedes llenarlo a mano en el navegador remoto.")
        elif ev == "captcha":
            log("captcha", id=id_)
            telegram("🧩 Salió un CAPTCHA: resuélvelo tú en el navegador remoto.")
        elif ev in ("confirmada", "timeout", "navegador_cerrado", "error", "config_invalida"):
            log(ev, id=id_)
            if ev in ("error", "config_invalida"):
                error = str(e.get("mensaje") or "")
    stderr = p.stderr.read() or ""
    codigo = p.wait()
    # Con la pantalla ya abierta, stderr es ruido del navegador: solo cuenta el error que informa el lanzador.
    return codigo, visto["novnc"], motivo_legible(error or ("" if visto["novnc"] else stderr), info.get("password"))


def pasada():
    ESTADO.mkdir(parents=True, exist_ok=True)
    candado = open(ESTADO / "candado", "w")
    try:
        fcntl.flock(candado, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return 0  # otra pasada tiene el contenedor: no hay nada que hacer
    estado, datos = tracker()
    if estado != 200:
        log("tracker_fallo", http=estado)
        return 1
    pendientes = [v for v in datos.get("vacantes", []) if v.get("estado") == "postular_solicitada"]
    for v in pendientes:
        id_ = str(v["id"])
        if intentos(id_) >= MAX_INTENTOS:
            # Sin esto la fila quedaría solicitada para siempre (no vence ni sale en el digest).
            olvidar_intentos(id_)
            log("tope_de_intentos", id=id_)
            nombre = f"{esc(v.get('empresa'))} — {esc(v.get('titulo'))}"
            if devolver(id_) == 200:
                telegram(f"⚠️ <b>{nombre}</b>: {MAX_INTENTOS} intentos sin confirmar. La devolví a propuestas; si ya la enviaste, toca «Postulé».", botones(id_))
            continue
        intentos(id_, sumar=True)
        url = formulario_url(v)
        nombre = f"{esc(v.get('empresa'))} — {esc(v.get('titulo'))}"
        if not url:
            devuelta = devolver(id_) == 200
            log("sin_enlace", id=id_)
            telegram(f"⚠️ <b>{nombre}</b>: no tiene un enlace de formulario en Greenhouse, Lever o Ashby." + (" La devolví a propuestas." if devuelta else ""), botones(id_)[1:])
            continue
        log("lanzando", id=id_)
        codigo, novnc, detalle = lanzar(v, url)
        if codigo == 0:
            telegram(f"✅ <b>{nombre}</b>: postulación confirmada y marcada como postulada.")
        else:
            http_devolver = devolver(id_)
            devuelta = http_devolver == 200
            log("sin_confirmar", id=id_, codigo=codigo, devuelta=devuelta, **({"detalle": detalle} if detalle else {}))
            if not novnc and devuelta:
                olvidar_intentos(id_)  # el fallo fue del anfitrión: no gasta los intentos de la vacante
            que = "no se pudo abrir el navegador remoto" if not novnc else "el navegador remoto se cerró sin confirmar el envío"
            if codigo is not None:
                que += f" (código {codigo})"
            causa = f"\nMotivo: <code>{esc(detalle)}</code>\n" if detalle else " "
            # 409: la fila ya no estaba solicitada (p. ej. la extensión la marcó justo al final): no se dice que se devolvió.
            cola = ("La devolví a propuestas." if devuelta else
                    "La vacante ya no estaba en «solicitada» (quizá ya quedó marcada)." if http_devolver == 409 else
                    "No pude devolverla a propuestas; se reintenta sola.")
            telegram(f"⏹ <b>{nombre}</b>: {que}.{causa}{cola} Si ya enviaste la postulación, toca «Postulé».", botones(id_))
        return 0  # un contenedor por pasada
    return 0


if __name__ == "__main__":
    sys.exit(pasada())

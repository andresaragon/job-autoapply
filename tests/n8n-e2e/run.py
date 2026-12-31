#!/usr/bin/env python3
"""E2E de los dos workflows en un n8n desechable (misma versión que el VPS) + Postgres + dobles.
No toca el VPS, Supabase, Telegram ni Gemini. Requiere Docker. Uso: python3 tests/n8n-e2e/run.py
"""
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
IMAGEN = "n8nio/n8n:2.43.4"
P = f"e2e{os.getpid()}"
CHAT = "111"


def sh(*a, entrada=None, ok=True):
    r = subprocess.run(a, input=entrada, capture_output=True, text=True)
    if ok and r.returncode:
        sys.exit(f"FALLO {' '.join(a[:6])}...\n{r.stdout[-2000:]}\n{r.stderr[-2000:]}")
    return r.stdout


def sql(consulta):
    return sh("docker", "exec", "-i", f"{P}-pg", "psql", "-h", "127.0.0.1", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt", entrada=consulta).strip()


def puerto(nombre, interno):
    return sh("docker", "port", nombre, str(interno)).split()[0].rsplit(":", 1)[1]


def http(url, cuerpo=None, cabeceras=None):
    datos = None if cuerpo is None else json.dumps(cuerpo).encode()
    req = urllib.request.Request(url, datos, {"content-type": "application/json", **(cabeceras or {})})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def esperar(que, f, seg=90):
    fin = time.time() + seg
    while time.time() < fin:
        try:
            v = f()
            if v:
                return v
        except Exception:
            pass
        time.sleep(1)
    print(sh("docker", "logs", "--tail", "60", f"{P}-n8n", ok=False))
    sys.exit(f"Tiempo agotado: {que}")


def comprobar(cond, que):
    print(("ok   " if cond else "FALLO ") + que)
    if not cond:
        comprobar.fallos += 1


comprobar.fallos = 0


def preparar(tmp):
    env = dict(os.environ, TELEGRAM_CHAT_ID=CHAT, CRED_TELEGRAM="credtg0000000001", CRED_PG="credpg0000000001", CRED_GEMINI="credgm0000000001")
    flujos = []
    for f in ("empleo-digest-telegram.json", "job-scout-daily.json"):
        r = subprocess.run([sys.executable, str(RAIZ / "n8n/preparar_importacion.py"), str(RAIZ / "n8n" / f)], env=env, capture_output=True, text=True, check=True)
        w = json.loads(r.stdout)
        if w["settings"].get("errorWorkflow") != w["id"]:  # el de correo no existe aquí; el propio sí se prueba
            w["settings"].pop("errorWorkflow", None)
        for n in w["nodes"]:  # único cambio de prueba: cron cada 20 s y destinos hacia los dobles
            if n["type"].endswith("scheduleTrigger"):
                n["parameters"]["rule"]["interval"][0]["expression"] = "*/20 * * * * *"
            u = n["parameters"].get("url", "")
            if "generativelanguage" in u:
                n["parameters"]["url"] = "http://mock:8080/gemini"
            elif u == "={{ $json.url }}":
                n["parameters"]["url"] = "={{ $json.url.replace('https://jobs.lever.co', 'http://mock:8080/ats') }}"
        flujos.append(w)
    creds = [
        {"id": "credtg0000000001", "name": "tg", "type": "telegramApi", "data": {"accessToken": "1:prueba", "baseUrl": "http://mock:8080"}},
        {"id": "credpg0000000001", "name": "pg", "type": "postgres", "data": {"host": f"{P}-pg", "port": 5432, "database": "postgres", "user": "postgres", "password": "x", "ssl": "disable"}},
        {"id": "credgm0000000001", "name": "gm", "type": "httpHeaderAuth", "data": {"name": "x-goog-api-key", "value": "clave-de-prueba"}},
    ]
    (tmp / "creds.json").write_text(json.dumps(creds))
    for w in flujos:
        (tmp / f"{w['id']}.json").write_text(json.dumps(w))
    return [w["id"] for w in flujos]


def main(tmp):
    ids = preparar(tmp)
    os.chmod(tmp, 0o755)
    sh("docker", "network", "create", P)
    sh("docker", "run", "-d", "--name", f"{P}-pg", "--network", P, "-e", "POSTGRES_PASSWORD=x", "postgres:17-alpine")
    esperar("postgres", lambda: "accepting" in sh("docker", "exec", f"{P}-pg", "pg_isready", "-h", "127.0.0.1", ok=False))
    sql((RAIZ / "supabase/tests/fixture.sql").read_text())
    sql((RAIZ / "supabase/migrations/20261214_empleo_digest.sql").read_text())
    sql((RAIZ / "supabase/migrations/20261215_postular_solicitada.sql").read_text())
    largo = "línea de respuesta, con <etiquetas> & comas\n" * 250
    sql(f"update empleo.vacantes set respuestas_sugeridas = $t${largo}$t$, carta = 'Hola' where empresa = 'p-alta'")
    sql("""insert into empleo.vacantes (fuente, empresa, titulo, url, fuente_job_id, estado) values
      ('rutina', 'Otra', 'Otro', 'https://otra.example/x', '00000000-0000-4000-8000-000000000005', 'descartada_por_mi'),
      ('rutina', 'Otra 2', 'Otro 2', 'https://otra.example/careers?id=00000000-0000-4000-8000-000000000006', null, 'descartada_por_mi'),
      ('rutina', 'Acme Inc', 'Data Engineer', 'https://otra.example/y', null, 'descartada_por_mi'),
      ('rutina', 'Compañía Ágil', 'Ingeniería de Datos', 'https://otra.example/w', null, 'descartada_por_mi'),
      ('rutina', 'Otra 3', 'Otro 3', 'https://otra.example/z?id=f00000000-0000-4000-8000-000000000020', null, 'descartada_por_mi')""")
    ident = {e: i for i, e in (l.split("|") for l in sql("select id, empresa from empleo.vacantes").splitlines())}

    sh("docker", "run", "-d", "--name", f"{P}-mock", "--network", P, "--network-alias", "mock", "-p", "127.0.0.1::8080",
       "-v", f"{RAIZ}/tests/n8n-e2e/mock.mjs:/mock.mjs:ro", "--entrypoint", "node", IMAGEN, "/mock.mjs")
    importar = "n8n import:credentials --input=/w/creds.json && " + " && ".join(
        f"n8n import:workflow --input=/w/{i}.json && n8n publish:workflow --id={i}" for i in ids) + " && exec n8n start"
    sh("docker", "run", "-d", "--name", f"{P}-n8n", "--network", P, "-p", "127.0.0.1::5678", "-v", f"{tmp}:/w:ro",
       "-e", "WEBHOOK_URL=https://n8n.prueba/", "-e", "GENERIC_TIMEZONE=America/Bogota", "-e", "N8N_DIAGNOSTICS_ENABLED=false",
       "--entrypoint", "sh", IMAGEN, "-c", importar)
    mock = f"http://127.0.0.1:{puerto(f'{P}-mock', 8080)}"
    n8n = f"http://127.0.0.1:{puerto(f'{P}-n8n', 5678)}"

    def log():
        return json.loads(http(mock + "/log")[1])

    def enviados():
        return [x["body"] for x in log() if x["url"].endswith("/sendMessage")]

    hook = esperar("setWebhook", lambda: next((x["body"] for x in log() if x["url"].endswith("/setWebhook")), None), 180)
    url = n8n + "/" + hook["url"].split("n8n.prueba/", 1)[1]
    secreto = hook["secret_token"]

    # --- digest (cron)
    top = esperar("digest", lambda: [m for m in enviados() if "reply_markup" in m][:5] if len([m for m in enviados() if "reply_markup" in m]) >= 5 else None)
    datos = [b["callback_data"] for m in top for f in m["reply_markup"]["inline_keyboard"] for b in f]
    comprobar(len(datos) == 20 and datos[:4] == [f"{a}:{ident['p-alta']}" for a in ("lanz", "resp", "post", "desc")], "5 mensajes con 4 botones (Postular primero), la de mayor encaje primero")
    comprobar(all(m["parse_mode"] == "HTML" and str(m["chat_id"]) == CHAT and "n8n" not in m["text"] for m in top), "HTML, chat propio y sin firma de n8n")
    comprobar(sql("select count(*) from empleo.vacantes where estado = 'vencida'") == "2", "el cron venció las 2 viejas")

    # --- scout (cron)
    def del_scout(expr="count(*)"):
        return sql(f"select {expr} from empleo.vacantes where fuente = 'gemini-scout'")

    def avisos():
        return [m for m in enviados() if "Scout de vacantes falló" in m["text"]]

    esperar("scout", lambda: del_scout() == "14")
    time.sleep(45)  # al menos dos corridas más: no debe repetir
    esperadas = [1, 4] + list(range(20, 32))
    comprobar(del_scout("string_agg(right(fuente_job_id, 2)::int::text, ' ' order by right(fuente_job_id, 2))")
              == " ".join(map(str, esperadas)),
              "solo entran las nuevas con 200: sin 404, 302, listado ni repetidas por url, job id o empresa + título")
    comprobar(sql("select string_agg(c::text, ' ' order by t) from (select creado_en t, count(*) c from empleo.vacantes where fuente = 'gemini-scout' group by 1) g") == "10 4", "máximo 10 nuevas por corrida")
    comprobar(del_scout("count(*) filter (where url = 'https://jobs.lever.co/fx/' || fuente_job_id and estado = 'nueva' and elegibilidad = 'sin_confirmar')") == "14", "url canónica, job id, estado y elegibilidad")
    comprobar(del_scout("count(*) filter (where titulo = 'Puesto 1, con coma')") == "1", "comas intactas")
    comprobar(not any(x["url"] == "/ats/destino" for x in log()), "no sigue redirecciones")
    gem = [x for x in log() if x["url"] == "/gemini"]
    comprobar(gem and all(x["key"] == "clave-de-prueba" for x in gem) and any("resultado de búsqueda" in x["body"]["contents"][0]["parts"][0]["text"] for x in gem),
              "clave por header y el texto de la búsqueda llega a la extracción")
    comprobar(not avisos(), "sin fallo ni vacantes nuevas, silencio")

    # --- fallos: aviso por Telegram
    http(mock + "/modo", {"fallaGemini": True})
    aviso = esperar("aviso de Gemini", avisos)[0]
    comprobar("Gemini · Búsqueda" in aviso["text"] and str(aviso["chat_id"]) == CHAT, "si Gemini falla avisa al chat y dice el paso")
    http(mock + "/modo", {"fallaGemini": False})
    time.sleep(25)
    previos = len(avisos())
    sql("alter table empleo.vacantes rename to vacantes_fuera")
    esperar("aviso de base", lambda: any("Postgres · Insertar" in m["text"] for m in avisos()[previos:]))
    sql("alter table empleo.vacantes_fuera rename to vacantes")
    comprobar(True, "si la base falla avisa y dice el paso")
    comprobar(del_scout() == "14", "los fallos no dejan filas de más")

    # --- botones
    def tocar(data, chat=111, user=111, clave=secreto):
        return http(url, {"update_id": 1, "callback_query": {"id": "q", "data": data, "from": {"id": user}, "message": {"message_id": 1, "chat": {"id": chat}}}},
                    {"x-telegram-bot-api-secret-token": clave})[0]

    def estado(e):
        return sql(f"select estado from empleo.vacantes where empresa = '{e}'")

    comprobar(tocar(f"post:{ident['p-reciente']}", clave="mala") == 403, "secreto de webhook incorrecto: 403")
    for kw in ({"chat": 222}, {"user": 222}):
        tocar(f"post:{ident['p-reciente']}", **kw)
    tocar(f"post:{ident['p-reciente']} or 1=1")
    time.sleep(8)
    comprobar(estado("p-reciente") == "propuesta", "otro chat, otro usuario o id no numérico no cambian nada")

    tocar(f"post:{ident['p-reciente']}")
    esperar("postulada", lambda: estado("p-reciente") == "postulada")
    comprobar(sql("select fecha_seguimiento - fecha_postulacion from empleo.vacantes where empresa = 'p-reciente'") == "7", "Postulé: seguimiento +7")
    esperar("confirmación", lambda: any("Postulada: p-reciente" in m["text"] for m in enviados()))
    tocar(f"post:{ident['p-reciente']}")
    esperar("segundo toque", lambda: any("Sin cambios" in m["text"] for m in enviados()))
    comprobar(sql("select length(notas) - length(replace(notas, 'Telegram', '')) from empleo.vacantes where empresa = 'p-reciente'") == "8", "doble toque no duplica la nota")
    tocar(f"desc:{ident['p-nula']}")
    esperar("descartada", lambda: estado("p-nula") == "descartada_por_mi")
    comprobar(True, "Descartar")
    tocar(f"desc:{ident['x-ofer']}")
    time.sleep(6)
    comprobar(estado("x-ofer") == "oferta", "un estado protegido no se toca")

    # --- Postular: solo cambia el estado; lanzar el navegador es del script del anfitrión
    sin_cambios = lambda: sum("Sin cambios" in m["text"] for m in enviados())
    tocar(f"lanz:{ident['p-emp-new']}")
    esperar("solicitada", lambda: estado("p-emp-new") == "postular_solicitada")
    esperar("aviso de solicitud", lambda: any("Solicitada: p-emp-new" in m["text"] for m in enviados()))
    comprobar(sql("select notas like '%Postulación remota solicitada desde Telegram%' from empleo.vacantes where empresa = 'p-emp-new'") == "t", "Postular: queda en postular_solicitada con su nota")
    previos = sin_cambios()
    tocar(f"lanz:{ident['p-emp-new']}")
    esperar("segundo Postular", lambda: sin_cambios() == previos + 1)
    comprobar(sql("select length(notas) - length(replace(notas, 'solicitada desde Telegram', '')) from empleo.vacantes where empresa = 'p-emp-new'") == "25", "doble toque en Postular no duplica la nota")
    tocar(f"lanz:{ident['x-ofer']}")
    tocar(f"lanz:{ident['x-post']}")
    time.sleep(6)
    comprobar(estado("x-ofer") == "oferta" and estado("x-post") == "postulada", "Postular no toca estados protegidos")
    tocar(f"post:{ident['p-emp-new']}")
    esperar("postulada desde solicitada", lambda: estado("p-emp-new") == "postulada")
    comprobar(True, "Postulé funciona sobre una vacante ya solicitada")

    antes = len(enviados())
    tocar(f"resp:{ident['p-alta']}")
    partes = esperar("respuestas", lambda: (lambda r: r if any("Hola" in m["text"] for m in r) else None)([m for m in enviados()[antes:] if "reply_markup" not in m and "Hoy no" not in m["text"]]))
    textos = [m["text"].replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&") for m in partes]
    comprobar(len(textos) >= 3 and max(map(len, textos)) <= 4096 and "".join(textos).count("línea de respuesta") == 250, "Respuestas partidas, completas y en orden")
    comprobar(sum(x["url"].endswith("/answerCallbackQuery") for x in log()) >= 3, "cada toque válido se confirma")

    errores = [l for l in sh("docker", "logs", f"{P}-n8n", ok=False).splitlines() if "error" in l.lower()]
    if errores:
        print("-- líneas con 'error' en n8n:", *errores[:8], sep="\n")
    return comprobar.fallos


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as d:
        try:
            sys.exit(1 if main(Path(d)) else 0)
        finally:
            for c in ("n8n", "mock", "pg"):
                sh("docker", "rm", "-f", f"{P}-{c}", ok=False)
            sh("docker", "network", "rm", P, ok=False)

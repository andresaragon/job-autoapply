"""Pruebas del poller del anfitrión: python3 -m unittest remote-apply/test/poller_test.py -v
Tracker y Telegram son un servidor local; run.sh es un script falso. No usa Docker, red real ni secretos reales."""
import importlib.util
import json
import os
import stat
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

AQUI = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("poller", AQUI.parent / "host/poller.py")
poller = importlib.util.module_from_spec(spec)
spec.loader.exec_module(poller)

PASS = "Ab3dEf9Z"


class Fake(BaseHTTPRequestHandler):
    vacantes, posts, telegram = [], [], []
    devolver_codigo = 200

    def log_message(self, *a):
        pass

    def _send(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.headers.get("x-autofill-token") != "tok":
            return self._send({"error": "no"}, 401)
        self._send({"vacantes": Fake.vacantes})

    def do_POST(self):
        cuerpo = json.loads(self.rfile.read(int(self.headers["content-length"])) or b"{}")
        if self.path.startswith("/bot"):
            Fake.telegram.append(cuerpo)
            return self._send({"ok": True})
        Fake.posts.append(cuerpo)
        if cuerpo.get("accion") == "devolver" and Fake.devolver_codigo != 200:
            return self._send({"error": "x"}, Fake.devolver_codigo)
        if cuerpo.get("accion") == "devolver":
            for v in Fake.vacantes:
                if v["id"] == cuerpo["id"]:
                    v["estado"] = "propuesta"
        self._send({"vacante": {"id": cuerpo["id"]}})


def vacante(id_=7, estado="postular_solicitada", notas="Formulario: https://jobs.lever.co/acme/41b478c7-0579-4750-b824-78d3469adef5/apply, Gap: x", **kw):
    return {"id": id_, "estado": estado, "empresa": "Acme <b>", "titulo": "Data Eng", "url": "https://www.linkedin.com/jobs/view/1", "notas": notas, **kw}


class PollerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.srv.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        sec = self.tmp / "sec"
        sec.mkdir()
        for n, c in {"tracker_url": self.base + "/fn", "tracker_token": "tok", "telegram_bot_token": "123:abc", "telegram_chat_id": "111",
                     "novnc_base_url": "https://vps.ejemplo.ts.net:6080/"}.items():
            (sec / n).write_text(c)
        self.run_log = self.tmp / "llamadas"
        self.run_sh = self.tmp / "run.sh"
        self.set_run("0", ["novnc", "pantalla", "llenado", "confirmada"])
        poller.SECRETOS, poller.ESTADO, poller.RUN_SH, poller.TELEGRAM = sec, self.tmp / "estado", str(self.run_sh), self.base
        Fake.vacantes, Fake.posts, Fake.telegram = [], [], []

    def set_run(self, codigo, eventos):
        lineas = {"novnc": '{"evento":"novnc","puerto":6080,"ruta":"/vnc.html?autoconnect=1&resize=scale","password":"%s","contenedor":"c1"}' % PASS,
                  "pantalla": '{"evento":"pantalla_lista"}', "llenado": '{"evento":"llenado"}', "captcha": '{"evento":"captcha","presente":true}', "confirmada": '{"evento":"confirmada"}',
                  "timeout": '{"evento":"timeout"}'}
        cuerpo = "\n".join(f"echo '{lineas[e]}'" for e in eventos)
        self.run_sh.write_text(f"#!/bin/bash\necho \"$@\" >> {self.run_log}\n{cuerpo}\nexit {codigo}\n")
        self.run_sh.chmod(self.run_sh.stat().st_mode | stat.S_IEXEC)

    def llamadas(self):
        return self.run_log.read_text().splitlines() if self.run_log.exists() else []

    def textos(self):
        return [m["text"] for m in Fake.telegram]

    def test_sin_solicitadas_no_lanza_nada(self):
        Fake.vacantes = [vacante(estado="propuesta"), vacante(2, estado="postulada")]
        self.assertEqual(poller.pasada(), 0)
        self.assertEqual(self.llamadas(), [])
        self.assertEqual(Fake.telegram, [])

    def test_solicitada_confirmada(self):
        Fake.vacantes = [vacante()]
        poller.pasada()
        self.assertEqual(self.llamadas(), ["--url https://jobs.lever.co/acme/41b478c7-0579-4750-b824-78d3469adef5/apply"])
        primero = self.textos()[0]
        self.assertIn("https://vps.ejemplo.ts.net:6080/vnc.html?autoconnect=1&amp;resize=scale", primero)  # &amp; = «&» en HTML de Telegram
        self.assertIn(f"<code>{PASS}</code>", primero)
        self.assertIn("Acme &lt;b&gt;", primero)  # los datos de la oferta se escapan
        self.assertTrue(any("confirmada" in t for t in self.textos()))
        self.assertEqual(Fake.posts, [], "con salida 0 la extensión ya la marcó: el script no toca la fila")
        # La contraseña va a Telegram, no al registro local.
        self.assertNotIn(PASS, (poller.ESTADO / "eventos.jsonl").read_text())

    def test_sin_confirmar_devuelve_la_fila_y_ofrece_botones(self):
        Fake.vacantes = [vacante()]
        self.set_run("10", ["novnc", "pantalla", "llenado", "captcha", "timeout"])
        poller.pasada()
        self.assertEqual(Fake.posts, [{"id": 7, "accion": "devolver"}])
        ultimo = Fake.telegram[-1]
        datos = [b["callback_data"] for fila in ultimo["reply_markup"]["inline_keyboard"] for b in fila]
        self.assertEqual(datos, ["lanz:7", "post:7", "desc:7"])
        self.assertIn("Postulé", ultimo["text"])
        self.assertTrue(any("CAPTCHA" in t for t in self.textos()))
        self.assertIn('"evento": "captcha"', (poller.ESTADO / "eventos.jsonl").read_text(), "se mide la fricción")

    def test_la_contrasena_solo_se_manda_cuando_la_pantalla_esta_lista(self):
        Fake.vacantes = [vacante()]
        self.set_run("1", ["novnc"])  # docker falla antes de arrancar el contenedor: no hay enlace que mandar
        poller.pasada()
        self.assertFalse(any(PASS in t for t in self.textos()))
        self.assertIn("no se pudo abrir", self.textos()[-1])

    def test_devolver_con_409_no_dice_que_la_devolvio(self):
        Fake.vacantes = [vacante()]
        self.set_run("10", ["novnc", "pantalla", "timeout"])
        Fake.devolver_codigo = 409
        try:
            poller.pasada()
        finally:
            Fake.devolver_codigo = 200
        self.assertNotIn("La devolví", Fake.telegram[-1]["text"])
        self.assertIn("ya no estaba", Fake.telegram[-1]["text"])

    def test_en_el_tope_de_intentos_la_fila_se_devuelve_y_se_avisa(self):
        # Caso real: «devolver» falla (tracker caído) y la fila sigue solicitada pasada tras pasada.
        Fake.vacantes = [vacante()]
        self.set_run("10", ["novnc", "pantalla", "timeout"])
        Fake.devolver_codigo = 500
        try:
            for _ in range(poller.MAX_INTENTOS):
                poller.pasada()
        finally:
            Fake.devolver_codigo = 200
        Fake.posts, Fake.telegram = [], []
        poller.pasada()  # 4.º intento: ya no se lanza, se devuelve y se avisa
        self.assertEqual(len(self.llamadas()), poller.MAX_INTENTOS)
        self.assertEqual(Fake.posts, [{"id": 7, "accion": "devolver"}])
        self.assertIn("intentos sin confirmar", Fake.telegram[-1]["text"])
        Fake.vacantes[0]["estado"] = "postular_solicitada"  # la persona vuelve a tocar Postular
        poller.pasada()  # el contador se reinició: se lanza otra vez
        self.assertEqual(len(self.llamadas()), poller.MAX_INTENTOS + 1)

    def test_no_arranca_el_contenedor(self):
        Fake.vacantes = [vacante()]
        self.set_run("1", [])
        poller.pasada()
        self.assertEqual(Fake.posts, [{"id": 7, "accion": "devolver"}])
        self.assertIn("no se pudo abrir", self.textos()[-1])

    def test_run_sh_del_repo_es_ejecutable(self):
        # 31-dic: un despliegue lo dejó en 644 y el botón Postular murió tres veces sin avisar.
        self.assertTrue(os.access(AQUI.parent / "run.sh", os.X_OK))

    def test_si_run_sh_no_se_puede_ejecutar_avisa_el_motivo_y_devuelve_la_fila(self):
        Fake.vacantes = [vacante()]
        self.run_sh.chmod(0o644)
        self.assertEqual(poller.pasada(), 0)
        self.assertEqual(Fake.posts, [{"id": 7, "accion": "devolver"}])
        self.assertEqual(len(Fake.telegram), 1)
        texto = Fake.telegram[0]["text"]
        self.assertIn("Acme &lt;b&gt;", texto)
        self.assertIn("no se pudo abrir", texto)
        self.assertIn("Permission denied: run.sh", texto)
        self.assertNotIn("None", texto)
        self.assertIn("La devolví a propuestas", texto)
        datos = [b["callback_data"] for fila in Fake.telegram[0]["reply_markup"]["inline_keyboard"] for b in fila]
        self.assertIn("lanz:7", datos)
        self.assertIn("Permission denied", (poller.ESTADO / "eventos.jsonl").read_text())
        self.assertEqual(poller.intentos(7), 0, "un fallo del anfitrión no gasta los intentos de la vacante")

    def test_si_falta_run_sh_o_la_configuracion_tambien_avisa(self):
        for falta in (self.run_sh, poller.SECRETOS / "novnc_base_url"):
            Fake.vacantes, Fake.posts, Fake.telegram = [vacante()], [], []
            falta.unlink()
            self.assertEqual(poller.pasada(), 0)
            self.assertIn(f"No such file or directory: {falta.name}", self.textos()[-1])
            self.assertEqual(Fake.posts, [{"id": 7, "accion": "devolver"}])
            self.set_run("0", [])

    def test_si_docker_falla_el_aviso_lleva_su_error_sin_secretos(self):
        Fake.vacantes = [vacante()]
        self.run_sh.write_text("#!/bin/bash\nprintf 'docker: Error <x>: bind: address already in use 123:abc tok.\\n\\nRun %s for more information\\n' \"'docker run --help'\" >&2\nexit 125\n")
        poller.pasada()
        texto = self.textos()[-1]
        self.assertIn("docker: Error &lt;x&gt;: bind: address already in use", texto)
        self.assertIn("código 125", texto)
        self.assertNotIn("123:abc", texto)
        self.assertNotIn("for more information", texto)
        self.assertNotIn("123:abc", (poller.ESTADO / "eventos.jsonl").read_text())

    def test_un_error_del_lanzador_antes_de_la_pantalla_va_en_el_aviso(self):
        Fake.vacantes = [vacante()]
        self.run_sh.write_text("#!/bin/bash\necho '{\"evento\":\"config_invalida\",\"mensaje\":\"perfil roto\"}'\nexit 2\n")
        poller.pasada()
        self.assertIn("perfil roto", self.textos()[-1])

    def test_avisa_aunque_el_tracker_no_responda_al_devolver(self):
        self.run_sh.chmod(0o644)
        original, poller.tracker = poller.tracker, lambda metodo="GET", cuerpo=None: (
            (200, {"vacantes": [vacante()]}) if metodo == "GET" else (_ for _ in ()).throw(poller.urllib.error.URLError("caído")))
        try:
            poller.pasada()
        finally:
            poller.tracker = original
        self.assertIn("Permission denied", self.textos()[-1])
        self.assertIn("No pude devolverla", self.textos()[-1])
        self.assertEqual(poller.intentos(7), 1, "si no se devolvió, el tope sigue contando")

    def test_un_cierre_sin_confirmar_no_lleva_motivo_tecnico(self):
        Fake.vacantes = [vacante()]
        self.set_run("10", ["novnc", "pantalla", "timeout"])
        poller.pasada()
        self.assertNotIn("Motivo:", self.textos()[-1])

    def test_enlaces_no_soportados_no_lanzan_nada(self):
        for notas, url in [("sin enlace", "https://www.linkedin.com/jobs/view/1"), ("Formulario: http://jobs.lever.co/a/b", "http://jobs.lever.co/a/b"),
                           ("Formulario: https://evil.com/jobs.lever.co/a", "https://evil.com/x"), ("Formulario: https://jobs.lever.co.evil.com/a", None),
                           ("Formulario: https://user@jobs.lever.co/a", None), ("Formulario: https://evil.com\\.lever.co/apply", None),
                           ("Formulario: https://jobs.lever.co:8443/a", None)]:
            Fake.vacantes, Fake.posts, Fake.telegram = [vacante(notas=notas, url=url)], [], []
            (poller.ESTADO / "intentos.json").unlink(missing_ok=True)
            poller.pasada()
            self.assertEqual(self.llamadas(), [], notas)
            self.assertEqual(Fake.posts, [{"id": 7, "accion": "devolver"}], notas)

    def test_la_url_del_formulario_pierde_la_puntuacion_final(self):
        self.assertEqual(poller.formulario_url({"notas": "Formulario: https://job-boards.greenhouse.io/acme/jobs/1234567, Gap: x"}), "https://job-boards.greenhouse.io/acme/jobs/1234567")
        self.assertEqual(poller.formulario_url({"notas": "", "url": "https://jobs.ashbyhq.com/acme/0b1c2d3e-0000-4000-8000-123456789abc"}), "https://jobs.ashbyhq.com/acme/0b1c2d3e-0000-4000-8000-123456789abc")

    def test_tope_de_intentos_y_una_vacante_por_pasada(self):
        u7 = "https://jobs.lever.co/acme/41b478c7-0579-4750-b824-78d3469adef5/apply"
        u8 = "https://jobs.lever.co/acme/51b478c7-0579-4750-b824-78d3469adef5/apply"
        Fake.vacantes = [vacante(7, notas=f"Formulario: {u7}"), vacante(8, notas=f"Formulario: {u8}")]
        poller.pasada()
        self.assertEqual(self.llamadas(), [f"--url {u7}"], "un contenedor por pasada")
        for _ in range(8):
            poller.pasada()
        llamadas = self.llamadas()
        self.assertEqual(llamadas.count(f"--url {u7}"), poller.MAX_INTENTOS)
        self.assertEqual(llamadas.count(f"--url {u8}"), poller.MAX_INTENTOS, "pasado el tope de una, sigue con la siguiente")

    def test_candado_ocupado_sale_sin_consultar(self):
        import fcntl
        (poller.ESTADO).mkdir(parents=True, exist_ok=True)
        with open(poller.ESTADO / "candado", "w") as f:
            fcntl.flock(f, fcntl.LOCK_EX)
            Fake.vacantes = [vacante()]
            self.assertEqual(poller.pasada(), 0)
        self.assertEqual(self.llamadas(), [])

    def test_token_malo_no_hace_nada(self):
        (poller.SECRETOS / "tracker_token").write_text("otro")
        Fake.vacantes = [vacante()]
        self.assertEqual(poller.pasada(), 1)
        self.assertEqual(self.llamadas(), [])


if __name__ == "__main__":
    unittest.main()

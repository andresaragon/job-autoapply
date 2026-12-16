// Prueba de humo del contenedor REAL (Xvfb + x11vnc + noVNC + Chromium con cabeza + la extensión):
//   remote-apply/build.sh job-autoapply-remote:test && node remote-apply/test/container.mjs [imagen]
// Usa el tracker y el portal simulados (red del anfitrión); no envía nada ni toca servicios reales.
// Comprueba: llenado bajo Xvfb, que noVNC (127.0.0.1) muestra el navegador, la salida 0 al confirmar y los límites del contenedor.
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const IMAGEN = process.argv[2] || "job-autoapply-remote:test";
const EXT = path.resolve(AQUI, "../../extension");
const JOB = "https://job-boards.greenhouse.io/acme/jobs/1234567";
const TOKEN = "t".repeat(32);
const SALIDA = process.env.SCREENSHOT_DIR || os.tmpdir();

// Carpeta de secretos (700/600), como en producción; incluye las páginas simuladas.
const sec = fs.mkdtempSync(path.join(os.tmpdir(), "sec-"));
fs.chmodSync(sec, 0o700);
const poner = (n, c) => { fs.writeFileSync(path.join(sec, n), c, { mode: 0o600 }); };

const posts = [];
const srv = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "content-type, x-autofill-token");
    res.setHeader("content-type", "application/json");
    if (req.method === "POST") posts.push({ token: req.headers["x-autofill-token"], body: JSON.parse(body || "{}") });
    res.end(JSON.stringify(req.method === "POST" ? { vacante: { id: 1 } } : { vacantes: [{ id: "1", empresa: "Acme", titulo: "Data Engineer", fuente: "greenhouse", cv_sugerido: "ES", url: "https://www.linkedin.com/jobs/view/1", notas: `Formulario: ${JOB}`, respuestas_sugeridas: "" }] }));
  });
});
await new Promise((r) => srv.listen(0, "0.0.0.0", r));
const trackerUrl = `http://127.0.0.1:${srv.address().port}/`;

poner("perfil.json", JSON.stringify({ fullName: "Ada Prueba", firstName: "Ada", lastName: "Prueba", email: "ada@example.com", phone: "+57 300 000 0000", location: "Cali, Colombia", diversity: { pronouns: "They/them" } }));
poner("tracker_url", trackerUrl);
poner("tracker_token", TOKEN);
poner("cv-es.pdf", "%PDF-1.4 cv es");
poner("telegram_bot_token", "123:no-debe-llegar-al-contenedor");
// El portal simulado «envía» solo 25 s después de cargar: navega a su página de gracias (lo que haría la persona).
const portal = fs.readFileSync(path.join(EXT, "test/fixtures/portal-dinamico.html"), "utf8").replace("</body>", `<script>setTimeout(() => { location.href = ${JSON.stringify(JOB + "/confirmation")}; }, 25000);</script></body>`);
// Las páginas simuladas van en otra carpeta (el contenedor solo recibe perfil, token y CV de la de secretos).
const mock = fs.mkdtempSync(path.join(os.tmpdir(), "mock-"));
fs.chmodSync(mock, 0o755);
const ponerMock = (n, c) => fs.writeFileSync(path.join(mock, n), c, { mode: 0o644 });
ponerMock("portal.html", portal);
ponerMock("confirmacion.html", fs.readFileSync(path.join(EXT, "test/fixtures/confirmacion.html")));
ponerMock("paginas.json", JSON.stringify({ [JOB]: "/mock/portal.html", [`${JOB}/confirmation`]: "/mock/confirmacion.html" }));

const p = spawn(path.join(AQUI, "../run.sh"), ["--url", JOB, "--secrets", sec, "--image", IMAGEN, "--port", "6080", "--timeout-min", "3",
  "--docker-arg", "--network=host", "--docker-arg", "-e", "--docker-arg", "MOCK_PAGES_FILE=/mock/paginas.json", "--docker-arg", "-v", "--docker-arg", `${mock}:/mock:ro`], { stdio: ["ignore", "pipe", "pipe"] });
const eventos = [];
let buf = "";
let nombre = "";
p.stdout.on("data", (d) => {
  buf += d;
  for (const l of buf.split("\n").slice(0, -1)) { try { eventos.push(JSON.parse(l)); } catch { /* no JSON */ } }
  buf = buf.slice(buf.lastIndexOf("\n") + 1);
});
let stderr = "";
p.stderr.on("data", (d) => (stderr += d));
const esperar = async (f, ms, que) => { for (let t = 0; t < ms; t += 250) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 250)); } throw new Error(`tiempo agotado: ${que}\n${JSON.stringify(eventos)}\n${stderr}`); };
const fin = new Promise((r) => p.on("close", r));

try {
  const novnc = await esperar(() => eventos.find((e) => e.evento === "novnc"), 15000, "evento novnc");
  assert.match(novnc.password, /^[A-Za-z0-9]{8}$/);
  nombre = novnc.contenedor;
  await esperar(() => eventos.find((e) => e.evento === "pantalla_lista"), 60000, "pantalla lista");

  // Límites reales del contenedor.
  const insp = JSON.parse(execFileSync("docker", ["inspect", nombre]))[0].HostConfig;
  assert.equal(insp.Memory, 1536 * 1024 * 1024);
  assert.equal(insp.NanoCpus, 1e9);
  assert.equal(insp.ReadonlyRootfs, true);
  // Solo los secretos que el navegador necesita; el resto de la carpeta (p. ej. el token del bot) no llega.
  const monts = JSON.parse(execFileSync("docker", ["inspect", nombre]))[0].Mounts.map((m) => m.Destination).sort();
  assert.deepEqual(monts, ["/mock", "/run/secrets/cv-es.pdf", "/run/secrets/perfil.json", "/run/secrets/tracker_token"].sort());
  assert.deepEqual(insp.CapDrop, ["ALL"]);

  // noVNC: se conecta con un navegador del anfitrión y se ve el Chromium remoto. Contraseña mala = no entra.
  const nav = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--no-sandbox"] });
  const v = await nav.newPage({ viewport: { width: 420, height: 800 } });
  await v.goto(`http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale`);
  await v.waitForSelector("#noVNC_password_input", { timeout: 20000 });
  await v.fill("#noVNC_password_input", "malaclave");
  await v.click("#noVNC_credentials_button");
  await v.waitForTimeout(3000);
  assert.ok(!(await v.locator("#noVNC_status.noVNC_status_normal").count()), "con contraseña mala no debe conectar");
  await v.goto(`http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale`);
  await v.waitForSelector("#noVNC_password_input", { timeout: 20000 });
  await v.fill("#noVNC_password_input", novnc.password);
  await v.click("#noVNC_credentials_button");
  await v.waitForSelector("canvas", { state: "visible", timeout: 20000 });

  await esperar(() => eventos.find((e) => e.evento === "llenado"), 90000, "llenado");
  await v.waitForTimeout(1500);
  await v.screenshot({ path: path.join(SALIDA, "novnc-celular.png") });
  await nav.close();

  const codigo = await Promise.race([fin, new Promise((r) => setTimeout(() => r("sin salir"), 120000))]);
  assert.equal(codigo, 0, `debía salir con 0 al confirmar; eventos: ${JSON.stringify(eventos.map((e) => e.evento))}\n${stderr}`);
  assert.deepEqual(posts, [{ token: TOKEN, body: { id: 1 } }], "un POST con el id");
  assert.ok(eventos.some((e) => e.evento === "confirmada"));
  const vivo = execFileSync("docker", ["ps", "-aq", "--filter", `name=${nombre}`]).toString().trim();
  assert.equal(vivo, "", "el contenedor se destruye (--rm)");
  console.log("OK contenedor:", eventos.map((e) => e.evento).join(" > "));
} finally {
  if (nombre) { try { execFileSync("docker", ["kill", nombre], { stdio: "ignore" }); } catch { /* ya terminó */ } }
  srv.close();
  fs.rmSync(sec, { recursive: true, force: true });
  fs.rmSync(mock, { recursive: true, force: true });
}

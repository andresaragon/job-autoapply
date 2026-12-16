// Pruebas del lanzador: node --test remote-apply/test   (necesita CHROMIUM_PATH si Playwright no tiene su Chromium)
// Sin pantalla: HEADLESS_NEW=1. Todo el tráfico es local (tracker y portal simulados); no se envía nada.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { armarAlmacen, lanzar, validarUrl } from "../launcher.mjs";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(AQUI, "../../extension");
const JOB = "https://job-boards.greenhouse.io/acme/jobs/1234567";
const TOKEN = "t".repeat(32);
const PERFIL = { fullName: "Ada Prueba", firstName: "Ada", lastName: "Prueba", email: "ada@example.com", phone: "+57 300 000 0000", location: "Cali, Colombia", diversity: { pronouns: "They/them" } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "launcher-test-"));
const archivo = (nombre, contenido) => { const f = path.join(tmp, nombre); fs.writeFileSync(f, contenido); return f; };
const CV_ES = archivo("cv-es.pdf", "%PDF-1.4 cv es");
const base = (extra = {}) => ({
  JOB_URL: JOB, CANDIDATE_PROFILE_FILE: archivo("perfil.json", JSON.stringify(PERFIL)), TRACKER_URL: "http://127.0.0.1:1/", TRACKER_TOKEN_FILE: archivo("token", TOKEN + "\n"),
  CV_ES_FILE: CV_ES, ...extra,
});

test("el almacén lleva perfil, tracker y CV en base64; el token del archivo se recorta", () => {
  const a = armarAlmacen(base());
  assert.equal(a.candidateProfile.diversity.pronouns, "They/them");
  assert.deepEqual(a.trackerConfig, { url: "http://127.0.0.1:1/", token: TOKEN });
  assert.equal(a.cvFiles.ES.name, "cv-es.pdf");
  assert.equal(Buffer.from(a.cvFiles.ES.data, "base64").toString(), "%PDF-1.4 cv es");
  assert.equal(a.autoFill, true);
});

test("configuración inválida: sin perfil, sin email, tracker en http público o sin token", () => {
  assert.throws(() => armarAlmacen({ ...base(), CANDIDATE_PROFILE_FILE: undefined }), /CANDIDATE_PROFILE/);
  assert.throws(() => armarAlmacen({ ...base(), CANDIDATE_PROFILE: "{}", CANDIDATE_PROFILE_FILE: undefined }), /email/);
  assert.throws(() => armarAlmacen({ ...base(), CANDIDATE_PROFILE: "no json", CANDIDATE_PROFILE_FILE: undefined }), /JSON/);
  assert.throws(() => armarAlmacen({ ...base(), TRACKER_URL: "http://tracker.ejemplo.com/" }), /https/);
  assert.throws(() => armarAlmacen({ ...base(), TRACKER_TOKEN_FILE: undefined }), /TRACKER/);
});

test("JOB_URL: solo https y solo Greenhouse, Lever o Ashby", () => {
  assert.equal(validarUrl(JOB), JOB);
  for (const u of ["https://evil.com/a", "https://evil.com\\.lever.co/apply", "https://jobs.lever.co.evil.com/a", "https://user@jobs.lever.co/a", "https://jobs.lever.co:8443/a", "http://x.com/a", "javascript:alert(1)", "file:///etc/passwd", "no es url", undefined]) assert.throws(() => validarUrl(u), u);
});

test("el lanzador nunca envía: no hay clics, teclas, escritura ni submit en su código", () => {
  const src = fs.readFileSync(path.join(AQUI, "../launcher.mjs"), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(src, /\.(click|dblclick|tap|press|type|fill|check|setInputFiles|dispatchEvent|submit|requestSubmit)\(/);
  assert.doesNotMatch(src, /user-?agent|webdriver|stealth|addInitScript|captcha.?solver|2captcha|capsolver/i);
});

// --- Flujo completo con el Chromium real y la extensión real ---
async function conTracker(fn) {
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
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}/`, posts); } finally { srv.close(); }
}
async function correr(env, alAbrir) {
  const lineas = [];
  const log = console.log;
  console.log = (l) => lineas.push(String(l));
  try {
    const codigo = await lanzar({ env: { EXTENSION_DIR: EXT, HEADLESS_NEW: "1", CHROMIUM_PATH: process.env.CHROMIUM_PATH, ...env }, alAbrir });
    return { codigo, eventos: lineas.map((l) => JSON.parse(l)), crudo: lineas.join("\n") };
  } finally { console.log = log; }
}
const paginas = () => archivo("paginas.json", JSON.stringify({
  [JOB]: path.join(EXT, "test/fixtures/portal-dinamico.html"),
  [`${JOB}/confirmation`]: path.join(EXT, "test/fixtures/confirmacion.html"),
}));

test("llena la vacante del tracker, detecta la confirmación, la marca y sale con 0; nunca envía ni filtra secretos", async () => {
  await conTracker(async (trackerUrl, posts) => {
    let envios = null;
    const r = await correr({ ...base({ TRACKER_URL: trackerUrl }), MOCK_PAGES_FILE: paginas(), TIMEOUT_MIN: "2" }, async (ctx) => {
      // La persona «envía» desde noVNC: aquí solo se simula que el portal navega a su página de «gracias».
      ctx.on("page", async (p) => {
        await p.waitForSelector("#job-autoapply-toast", { timeout: 30_000 });
        envios = await p.evaluate(() => [window.__submits, window.__sendClicks, document.querySelector("#resume")?.files?.[0]?.name]);
        await p.goto(`${JOB}/confirmation`);
      });
    });
    assert.equal(r.codigo, 0, r.crudo);
    const nombres = r.eventos.map((e) => e.evento);
    for (const e of ["almacen_listo", "abierta", "extension", "confirmada"]) assert.ok(nombres.includes(e), `falta ${e}: ${nombres}`);
    assert.deepEqual(envios, [0, 0, "cv-es.pdf"], "no envió nada y adjuntó el CV del tracker");
    assert.deepEqual(posts, [{ token: TOKEN, body: { id: 1 } }], "un solo POST con el id");
    assert.ok(!r.crudo.includes(TOKEN) && !r.crudo.includes("ada@example.com") && !r.crudo.includes(Buffer.from("%PDF-1.4 cv es").toString("base64")), "la salida no lleva secretos");
  });
});

test("sin confirmación se apaga solo al agotar el tiempo (código 10) y sin marcar nada", async () => {
  await conTracker(async (trackerUrl, posts) => {
    const r = await correr({ ...base({ TRACKER_URL: trackerUrl }), MOCK_PAGES_FILE: paginas(), TIMEOUT_MIN: "0.1" });
    assert.equal(r.codigo, 10, r.crudo);
    assert.ok(r.eventos.some((e) => e.evento === "timeout"));
    assert.equal(posts.length, 0);
  });
});

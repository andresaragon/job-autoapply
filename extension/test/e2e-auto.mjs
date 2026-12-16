// Prueba E2E del llenado automático: npm run test:extension:e2e
//
// Carga la extensión real, sirve el fixture como si fuera un portal de Greenhouse (route) y un tracker
// local, y comprueba que al ABRIR la página se llene sola, sin tocar el popup y sin enviar nada.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = fs.readFileSync(path.join(EXT, "test/fixtures/portal-dinamico.html"), "utf8");
const JOB = "https://job-boards.greenhouse.io/acme/jobs/1234567";

const PROFILE = {
  fullName: "Ada Prueba", firstName: "Ada", lastName: "Prueba",
  email: "ada@example.com", phone: "+57 300 000 0000", location: "Cali, Colombia",
  diversity: { pronouns: "They/them" }, // valor de prueba: los pronombres salen del perfil local
};
const VACANTES = [{
  id: "1", empresa: "Acme", titulo: "Data Engineer", fuente: "greenhouse", cv_sugerido: "ES",
  // El enlace del formulario viene en notas y termina en coma, como lo deja la rutina.
  url: "https://www.linkedin.com/jobs/view/999", notas: `Formulario: ${JOB}, Gap: nada`,
  respuestas_sugeridas: "",
}];
const pdf = (name) => ({ name, type: "application/pdf", data: Buffer.from(`%PDF-1.4 ${name}`).toString("base64") });
const CVS = { EN: pdf("cv-en.pdf"), ES: pdf("cv-es.pdf") };

const CONFIRMACION = fs.readFileSync(path.join(EXT, "test/fixtures/confirmacion.html"), "utf8");
let trackerCalls = [];
let trackerPosts = [];
let pendientes = VACANTES; // lo que responde el tracker (la vacante deja de estar pendiente al marcarla)
const tracker = http.createServer((req, res) => {
  trackerCalls.push(req.method);
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "content-type, x-autofill-token");
    res.setHeader("content-type", "application/json");
    if (req.method === "POST") trackerPosts.push(JSON.parse(body || "{}"));
    res.end(JSON.stringify(req.method === "POST" ? { vacante: { id: 1 } } : { vacantes: pendientes }));
  });
});
await new Promise((r) => tracker.listen(0, "127.0.0.1", r));

const ctx = await chromium.launchPersistentContext("", {
  headless: false,
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ["--headless=new", `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  viewport: { width: 1100, height: 1300 },
});

const state = (page) => page.evaluate(() => {
  const v = (id) => document.getElementById(id);
  const single = (id) => v(id).closest(".field").querySelector(".select__single-value")?.textContent || "";
  const orange = (el) => [el, el.closest(".field")].some((x) => x && x.style.borderColor.includes("245, 158, 11") || x?.querySelector(".select__control")?.style.borderColor.includes("245, 158, 11"));
  const pressed = (q) => document.querySelector(`[data-q="${q}"][aria-pressed="true"]`)?.textContent || "";
  return {
    first: v("first_name").value,
    phone: v("phone").value,
    contract: single("c_contract"), us: single("c_us"), amb: single("c_amb"), unk: single("c_unk"), country: single("c_country"),
    city: v("c_city").value,
    lever: v("location-input").value,
    typed: ["c_contract", "c_us", "c_amb", "c_unk", "c_country"].map((id) => v(id).value).join(""),
    orangeAmb: orange(v("c_amb")), orangeUnk: orange(v("c_unk")),
    sponsor: pressed("sponsor"), product: pressed("product"),
    consent: v("consent").checked,
    promo: v("promo").checked,
    pronouns: [...document.querySelectorAll("input[name=pronouns]")].filter((b) => b.checked).map((b) => b.value).join(),
    resume: [...v("resume").files].map((f) => f.name).join(),
    cover: v("cover_letter").files.length,
    submits: window.__submits, sendClicks: window.__sendClicks,
    toast: document.getElementById("job-autoapply-toast")?.textContent || "",
  };
});

try {
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker"));
  await ctx.route("https://job-boards.greenhouse.io/**", (route) => route.fulfill({ contentType: "text/html", body: FIXTURE }));
  const setup = (extra) => sw.evaluate((data) => chrome.storage.local.set(data), {
    candidateProfile: PROFILE,
    trackerConfig: { url: `http://127.0.0.1:${tracker.address().port}/`, token: "t".repeat(32) },
    cvFiles: CVS,
    autoFill: true,
    ...extra,
  });
  // Al instalarse, la extensión escribe un perfil vacío: esperar a que termine antes de poner el de prueba.
  while (!(await sw.evaluate(async () => (await chrome.storage.local.get("candidateProfile")).candidateProfile))) {
    await new Promise((r) => setTimeout(r, 100));
  }
  await setup();

  // 1. Vacante del tracker: se llena sola.
  const page = await ctx.newPage();
  await page.goto(JOB);
  await page.waitForSelector("#job-autoapply-toast", { timeout: 25000 });
  const s = await state(page);
  assert.equal(s.first, "Ada");
  assert.equal(s.phone, "+1 555 ya escrito", "no pisa lo que ya está escrito");
  assert.equal(s.contract, "Yes", "desplegable con respuesta: queda elegida una opción real");
  assert.equal(s.us, "No", "nunca declara autorización en EE.UU.");
  assert.equal(s.amb, "", "dos opciones posibles: no se adivina");
  assert.equal(s.unk, "", "pregunta sin respuesta: no se toca");
  assert.equal(s.typed, "", "no deja texto escrito en un desplegable");
  assert.ok(s.orangeAmb && s.orangeUnk, "los desplegables sin elegir quedan en naranja");
  assert.equal(s.country, "Colombia+57");
  assert.equal(s.city, "Cali, Valle del Cauca, Colombia", "nunca California");
  assert.equal(s.lever, "Cali, Valle del Cauca, COL", "ubicación elegida de la lista, no solo escrita");
  assert.equal(s.sponsor, "No");
  assert.equal(s.product, "", "botón Sí/No sin respuesta: no se toca");
  assert.equal(s.consent, true, "marca el consentimiento de datos para postular");
  assert.equal(s.promo, false, "nunca marca el de publicidad");
  assert.equal(s.pronouns, "They/them", "grupo de casillas con el título a seis niveles (Lever): marca solo la del perfil");
  assert.equal(s.resume, "cv-es.pdf", "adjunta el CV que sugiere el tracker");
  assert.equal(s.cover, 0, "el CV no va en otros adjuntos");
  assert.equal(s.submits, 0, "nunca envía el formulario");
  assert.equal(s.sendClicks, 0);
  assert.ok(!trackerCalls.includes("POST"), "llenar no marca la vacante como postulada");

  // 2. Otra vacante del mismo portal y empresa: no se llena (la empresa sola no basta).
  const other = await ctx.newPage();
  await other.goto("https://job-boards.greenhouse.io/acme/jobs/7654321");
  await other.waitForTimeout(5000);
  const o = await state(other);
  assert.deepEqual([o.first, o.contract, o.resume, o.toast], ["", "", "", ""]);

  // 3. Con el llenado automático apagado no hace nada.
  await setup({ autoFill: false });
  const off = await ctx.newPage();
  await off.goto(JOB);
  await off.waitForTimeout(5000);
  const f = await state(off);
  assert.deepEqual([f.first, f.contract, f.resume, f.toast], ["", "", "", ""]);

  // 4. Sin CV guardado en ese idioma: no usa el otro y lo avisa.
  await setup({ cvFiles: { EN: CVS.EN } });
  const nocv = await ctx.newPage();
  await nocv.goto(JOB);
  await nocv.waitForSelector("#job-autoapply-toast", { timeout: 25000 });
  const n = await state(nocv);
  assert.equal(n.resume, "");
  assert.match(n.toast, /CV/);

  // 5. Detector de confirmación: llenar la vacante, y al llegar a la página de «gracias» marcarla como postulada.
  await setup();
  await ctx.route("https://job-boards.greenhouse.io/acme/jobs/1234567/confirmation", (route) => route.fulfill({ contentType: "text/html", body: CONFIRMACION }));
  const logs = [];
  const watch = (p) => p.on("console", (m) => { if (m.text().startsWith("JobAutoApply:")) logs.push(m.text()); });
  const until = async (re, ms = 20000) => {
    for (let t = 0; t < ms; t += 200) {
      if (logs.some((l) => re.test(l))) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.fail(`no apareció en consola ${re}; hubo: ${logs.join(" | ")}`);
  };

  // 5a. Sin llenado previo en esa pestaña: la página de «gracias» sola no marca nada.
  trackerPosts = [];
  const solo = await ctx.newPage();
  watch(solo);
  await solo.goto(`${JOB}/confirmation`);
  await until(/NO registrada \(sin-registro\)/);
  assert.ok(logs.some((l) => /confirmación detectada por .*texto:/.test(l)), "registra qué señal disparó");
  assert.equal(trackerPosts.length, 0, "sin llenado previo no se marca");

  // 5b. Llenada en la pestaña y luego página de «gracias»: se marca con el id de la vacante.
  logs.length = 0;
  const flujo = await ctx.newPage();
  watch(flujo);
  await flujo.goto(JOB);
  await flujo.waitForSelector("#job-autoapply-toast", { timeout: 25000 });
  assert.equal(trackerPosts.length, 0, "llenar no marca");
  await flujo.goto(`${JOB}/confirmation`);
  await until(/postulación registrada \(vacante 1\)/);
  assert.deepEqual(trackerPosts, [{ id: 1 }], "un solo POST con el id de la vacante");
  assert.equal((await flujo.evaluate(() => window.__submits)) ?? 0, 0, "la extensión no envió nada");

  // 5c. Si el tracker ya no la tiene pendiente (ya marcada), no se vuelve a marcar.
  logs.length = 0; trackerPosts = [];
  const otra = await ctx.newPage();
  watch(otra);
  await otra.goto(JOB);
  await otra.waitForSelector("#job-autoapply-toast", { timeout: 25000 });
  pendientes = [];
  await otra.goto(`${JOB}/confirmation`);
  await until(/NO registrada \(vacante-no-pendiente\)/);
  assert.equal(trackerPosts.length, 0);
  pendientes = VACANTES;

  console.log("OK: llenado automático y detector de confirmación");
} finally {
  await ctx.close();
  tracker.close();
}

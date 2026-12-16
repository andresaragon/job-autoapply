// Lanzador del navegador remoto: abre una vacante en Chromium CON CABEZA y con la extensión de `extension/`
// cargada, le entrega el perfil, el tracker y los CV, y la deja llenarse sola.
//
// NUNCA envía el formulario ni resuelve nada: la persona revisa, resuelve el CAPTCHA (si sale) y pulsa
// «Submit» ella misma desde noVNC. No hay User-Agent falso ni ningún ajuste para ocultar la automatización.
//
// Entradas (variables de entorno; los secretos también pueden venir de un archivo con el sufijo _FILE,
// porque un valor de entorno admite como máximo 128 KB y los CV lo superan):
//   JOB_URL                      https de la vacante (obligatorio)
//   CANDIDATE_PROFILE[_FILE]     JSON del perfil (candidateProfile de la extensión, con `diversity`)
//   TRACKER_URL, TRACKER_TOKEN[_FILE]   conexión con la función empleo-autofill
//   CV_<CLAVE>_FILE              un PDF por idioma, p. ej. CV_ES_FILE y CV_EN_FILE (clave = cv_sugerido del tracker)
//   TIMEOUT_MIN                  minutos antes de apagarse (10 por defecto)
//   EXTENSION_DIR                carpeta de la extensión (/app/extension)
//   CHROMIUM_PATH                ejecutable de Chromium (solo si no es el de Playwright)
//   HEADLESS_NEW=1               solo para pruebas sin pantalla (sin Xvfb)
//   MOCK_PAGES_FILE              solo para pruebas: JSON { "<url>": "<archivo html>" } servido con route.fulfill
//
// Salida: una línea JSON por evento en stdout ({"evento": ...}), sin secretos. Código de salida:
//   0 postulación confirmada · 10 tiempo agotado sin confirmación · 11 navegador cerrado · 1 configuración inválida
import { chromium } from "playwright";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const emit = (evento, extra = {}) => console.log(JSON.stringify({ evento, t: new Date().toISOString(), ...extra }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Lee un valor de entorno o, si no está, del archivo que indique `<NOMBRE>_FILE`. */
export function secreto(env, nombre, { binario = false } = {}) {
  if (env[nombre] && !binario) return env[nombre];
  const f = env[`${nombre}_FILE`];
  if (!f) return undefined;
  const data = fs.readFileSync(f);
  return binario ? data : data.toString("utf8").trim();
}

/** Arma lo que se escribe en chrome.storage.local de la extensión. Lanza Error si falta algo. */
export function armarAlmacen(env) {
  const crudo = secreto(env, "CANDIDATE_PROFILE");
  if (!crudo) throw new Error("falta CANDIDATE_PROFILE o CANDIDATE_PROFILE_FILE");
  let perfil;
  try { perfil = JSON.parse(crudo); } catch { throw new Error("CANDIDATE_PROFILE no es JSON"); }
  if (!perfil?.email) throw new Error("el perfil no trae email");
  const token = secreto(env, "TRACKER_TOKEN");
  if (!env.TRACKER_URL || !token) throw new Error("faltan TRACKER_URL y TRACKER_TOKEN");
  if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(env.TRACKER_URL)) throw new Error("TRACKER_URL debe ser https");
  const cvFiles = {};
  for (const k of Object.keys(env)) {
    const m = /^CV_([A-Z0-9_]+)_FILE$/.exec(k);
    if (!m) continue;
    const data = fs.readFileSync(env[k]);
    cvFiles[m[1]] = { name: path.basename(env[k]), type: "application/pdf", data: data.toString("base64") };
  }
  return { candidateProfile: perfil, trackerConfig: { url: env.TRACKER_URL, token }, cvFiles, autoFill: true };
}

export function validarUrl(u) {
  let url;
  try { url = new URL(u); } catch { throw new Error("JOB_URL no es una URL"); }
  if (url.protocol !== "https:") throw new Error("JOB_URL debe ser https");
  if (url.username || url.password || url.port) throw new Error("JOB_URL no admite usuario ni puerto");
  // Solo donde actúa la extensión; el host se lee ya normalizado por el parser (evil.com\\.lever.co => evil.com).
  if (!/(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com)$/.test(url.hostname)) throw new Error("JOB_URL no es de Greenhouse, Lever ni Ashby");
  return url.href;
}

/** Hay un desafío de CAPTCHA en la página (solo se mide: nada lo resuelve). */
const CAPTCHA_SELECTOR = "iframe[src*='hcaptcha.com'], iframe[src*='google.com/recaptcha'], iframe[src*='recaptcha.net'], iframe[src*='challenges.cloudflare.com'], .h-captcha, .g-recaptcha, .cf-turnstile";

export async function lanzar({ env = process.env, alAbrir } = {}) {
  const jobUrl = validarUrl(env.JOB_URL);
  const almacen = armarAlmacen(env);
  const ext = path.resolve(env.EXTENSION_DIR || path.join(AQUI, "extension"));
  if (!fs.existsSync(path.join(ext, "manifest.json"))) throw new Error(`no hay extensión en ${ext}`);
  const minutos = Number(env.TIMEOUT_MIN || 10);
  const perfilDir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-"));

  const ctx = await chromium.launchPersistentContext(perfilDir, {
    headless: false,
    executablePath: env.CHROMIUM_PATH || undefined,
    viewport: null,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--window-position=0,0",
      ...(env.HEADLESS_NEW === "1" ? ["--headless=new", "--window-size=1100,1300"] : []),
      ...(env.WINDOW_SIZE ? [`--window-size=${env.WINDOW_SIZE}`] : [])],
  });
  let salida = null;
  let cerrar;
  const fin = new Promise((r) => (cerrar = r));
  const terminar = (codigo, evento, extra) => { if (salida === null) { salida = codigo; emit(evento, extra); cerrar(codigo); } };
  ctx.on("close", () => terminar(11, "navegador_cerrado"));
  const reloj = setTimeout(() => terminar(10, "timeout", { minutos }), minutos * 60_000);
  process.once("SIGTERM", () => terminar(143, "sigterm"));

  try {
    const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 30_000 }));
    // Al instalarse, la extensión escribe un perfil vacío: esperar a que termine antes de poner el nuestro.
    for (let i = 0; i < 100 && !(await sw.evaluate(async () => (await chrome.storage.local.get("candidateProfile")).candidateProfile)); i++) await sleep(100);
    await sw.evaluate((d) => chrome.storage.local.set(d), almacen);
    emit("almacen_listo", { cv: Object.keys(almacen.cvFiles) }); // solo las claves de los CV, nunca su contenido

    if (env.MOCK_PAGES_FILE) {
      for (const [url, file] of Object.entries(JSON.parse(fs.readFileSync(env.MOCK_PAGES_FILE, "utf8")))) {
        const body = fs.readFileSync(file, "utf8");
        await ctx.route(url, (route) => route.fulfill({ contentType: "text/html", body }));
      }
    }
    if (alAbrir) await alAbrir(ctx);

    const page = await ctx.newPage();
    page.on("console", (m) => {
      const t = m.text();
      if (!t.startsWith("JobAutoApply:")) return;
      emit("extension", { texto: t.slice(0, 300) });
      if (/postulación registrada/.test(t)) setTimeout(() => terminar(0, "confirmada", { texto: t.slice(0, 300) }), 2500);
    });
    await page.goto(jobUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    emit("abierta", { host: new URL(jobUrl).hostname });

    // Vigila (sin tocar nada) si la extensión llenó y si apareció un CAPTCHA, para medir la fricción con esta IP.
    let llenado = false;
    let captcha = false;
    const inicio = Date.now();
    while (salida === null) {
      await Promise.race([sleep(2000), fin]);
      if (salida !== null) break;
      try {
        if (!llenado) {
          const toast = await page.evaluate(() => document.getElementById("job-autoapply-toast")?.textContent || "");
          if (toast) { llenado = true; emit("llenado", { resumen: toast.replace(/\s+/g, " ").trim().slice(0, 200) }); }
          else if (Date.now() - inicio > 90_000 && !llenado) { llenado = true; emit("sin_llenado", { motivo: "la extensión no mostró su aviso: vacante no emparejada con el tracker, o formulario distinto" }); }
        }
        if (!captcha && (await page.locator(CAPTCHA_SELECTOR).count()) > 0) { captcha = true; emit("captcha", { presente: true }); }
      } catch { /* la página está navegando */ }
    }
  } catch (err) {
    terminar(1, "error", { mensaje: String(err && err.message || err).slice(0, 300) });
  } finally {
    clearTimeout(reloj);
    const codigo = await fin;
    // Cerrar el navegador sin quedarse colgado si no responde.
    await Promise.race([ctx.close().catch(() => {}), sleep(10_000)]);
    fs.rmSync(perfilDir, { recursive: true, force: true });
    return codigo;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let codigo = 1;
  try {
    codigo = await lanzar();
  } catch (err) {
    emit("config_invalida", { mensaje: String(err && err.message || err).slice(0, 300) });
  }
  // Salir ya: el contenedor no debe seguir vivo por un proceso de Playwright que no termina.
  process.exit(codigo);
}

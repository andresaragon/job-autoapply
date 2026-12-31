// Formulario real de Sezzle (preguntas públicas de Greenhouse) con desplegables tipo react-select.
// Tracker, banco y perfil son ficticios. node extension/test/e2e-sezzle.mjs
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const QUESTIONS = JSON.parse(fs.readFileSync(path.join(EXT, "test/fixtures/sezzle-questions.json"), "utf8"));
const WIDGETS = fs.readFileSync(path.join(EXT, "test/fixtures/portal-dinamico.html"), "utf8").match(/<script>([\s\S]*)<\/script>/)[1];
const JOB = "https://job-boards.greenhouse.io/sezzle/jobs/8060838003";

const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const select = (id, label, options, required) => `<div class="field" data-widget="select" data-options='${esc(JSON.stringify(options))}'><label id="l-${id}" for="${id}">${esc(label)}${required ? "*" : ""}</label>
<div class="select__control"><div class="select__value"></div><input id="${id}" role="combobox" aria-expanded="false" aria-required="${required}" aria-labelledby="l-${id}"></div></div>`;
const fields = QUESTIONS.map((q) => {
  const req = q.required ? "required" : "";
  const label = `<label for="${q.name}">${esc(q.label)}${q.required ? "*" : ""}</label>`;
  if (q.type === "select") return select(q.name, q.label, q.options, q.required);
  if (q.type === "location") return select(q.name, q.label, ["Cali, Valle del Cauca, Colombia", "California, United States"], q.required);
  if (q.type === "textarea") return q.name === "resume_text" ? "" : `<div class="field">${label}<textarea id="${q.name}" ${req}></textarea></div>`;
  return `<div class="field">${label}<input id="${q.name}" name="${q.name}" type="${q.type}" ${req}></div>`;
}).join("\n");
// Trampas: una nota del tracker, un campo de etnia y preguntas que se contestan a mano.
const extra = `<div class="field"><label for="ethnicity">Ethnicity</label><input id="ethnicity" name="ethnicity" type="text"></div>
<div class="field"><label for="human">Are you using an automated script to apply?*</label><input id="human" type="text" required></div>`;
const PAGE = `<!doctype html><meta charset="utf-8"><body><form id="application_form">${fields}${extra}<button id="send">Submit application</button></form>
<div class="dropdown-results"></div><input class="location-input" id="location-input" style="display:none">
<script>${WIDGETS}</script></body>`;

const t = (q, a) => `### ${q}\n${a}`;
const respuestas = [
  t("First Name / Last Name / Email", "Ada Prueba / ada@example.com"),
  t("Do you have an eligible work authorization to work in Colombia? (required, dropdown)", "Yes"),
  t("Do you have a Bachelor's in computer science or similar fields?", "Yes"),
  t("Years of data/software engineering experience", "5"),
  t("Which university did you graduate from? (Bachelor's)", "Universidad de Ejemplo"),
  t("What is your undergraduate GPA?", 'Elige "3.9 - 3.99"'),
  t("What is your salary expectation?", "4500 (contractor basis)\nSi el campo solo acepta números, escribe 4500 y explica en otra parte."),
  t("How did you hear about this opportunity?", 'Elige "Company Website"'),
  t("What is your English level?", 'Elige "Advanced" (B2/C1) en el desplegable.'),
  t("Are you using an automated script to apply?", "No"),
].join("\n\n");
const DATA = {
  vacantes: [{ id: "1", empresa: "Sezzle", titulo: "Data Engineer II", fuente: "greenhouse", url: JOB, cv_sugerido: "EN", respuestas_sugeridas: respuestas, carta: "Dear team,\nI would like to apply." }],
  banco: [{ empresa: null, pregunta: "What is your salary expectation?", respuesta: "4000 USD" }],
};
const PROFILE = { fullName: "Ada María Prueba Ejemplo", email: "ada@example.com", phone: "+57 300 000 0000", linkedin: "https://www.linkedin.com/in/ada-ejemplo", location: "Cali, Colombia" };

const tracker = http.createServer((req, res) => {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "content-type, x-autofill-token");
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(DATA));
});
await new Promise((r) => tracker.listen(0, "127.0.0.1", r));
const ctx = await chromium.launchPersistentContext("", {
  headless: false, executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ["--headless=new", `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
try {
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker"));
  while (!(await sw.evaluate(async () => (await chrome.storage.local.get("candidateProfile")).candidateProfile))) await new Promise((r) => setTimeout(r, 100));
  await sw.evaluate((d) => chrome.storage.local.set(d), { candidateProfile: PROFILE, trackerConfig: { url: `http://127.0.0.1:${tracker.address().port}/`, token: "t".repeat(32) }, autoFill: true,
    cvFiles: { EN: { name: "cv.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.4").toString("base64") } } });
  await ctx.route("https://job-boards.greenhouse.io/**", (route) => route.fulfill({ contentType: "text/html", body: PAGE }));
  const page = await ctx.newPage();
  if (process.env.DEBUG) { page.on("console", (m) => console.log("console:", m.text())); page.on("pageerror", (e) => console.log("pageerror:", e.message)); }
  await page.goto(JOB);
  await page.waitForSelector("#job-autoapply-toast", { timeout: 90000 });
  const got = await page.evaluate((qs) => Object.fromEntries(qs.concat([{ name: "ethnicity" }, { name: "human" }]).map((q) => {
    const el = document.getElementById(q.name);
    if (!el) return [q.name, undefined];
    if (el.type === "file") return [q.name, [...el.files].map((f) => f.name).join()];
    return [q.name, el.getAttribute("role") === "combobox" ? el.closest(".field").querySelector(".select__single-value")?.textContent || "" : el.value];
  })), QUESTIONS);
  if (process.env.DEBUG) console.log(await page.locator("#job-autoapply-toast").textContent(), await page.locator("[role=listbox]").count());
  console.log(Object.fromEntries(QUESTIONS.concat([{ name: "ethnicity", label: "Ethnicity" }, { name: "human", label: "automated script" }]).map((q) => [q.label.slice(0, 50), got[q.name]?.slice(0, 40)])));
  const byLabel = (start) => got[QUESTIONS.find((q) => q.label.startsWith(start)).name];
  const expected = {
    "First Name": "Ada María", "Last Name": "Prueba Ejemplo", Email: "ada@example.com", Phone: PROFILE.phone,
    "Do you have an eligible": "Yes", "What country and city": "Cali, Colombia", "Do you have a Bachelor": "Yes",
    "How many years": "5", "Which university": "Universidad de Ejemplo", "What is your undergraduate GPA": "3.9 - 3.99",
    "What is your monthly": "4500", "How did you hear": "Company Website", "Linkedin": PROFILE.linkedin,
    Location: "Cali, Valle del Cauca, Colombia",
  };
  for (const [label, value] of Object.entries(expected)) assert.equal(byLabel(label), value, label);
  assert.match(byLabel("What is your English level"), /^B2 /);
  for (const l of ["VeteranStatus", "Race", "Gender", "Please upload"]) assert.equal(byLabel(l), "", `${l} queda a mano`);
  assert.equal(got.ethnicity, "");
  assert.equal(got.human, "");
  console.log("OK: formulario de Sezzle");
} finally {
  await ctx.close();
  tracker.close();
}

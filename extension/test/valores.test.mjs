// Valores que llegan al formulario: node --test extension/test
// Datos ficticios. Los casos «Empresa Z» y «Empresa A» reproducen fallos descritos, no copian el tracker.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const M = createRequire(import.meta.url)("../matcher.js");
const NOW = new Date(2026, 11, 31);
const vac = (respuestas, extra = {}) => ({ empresa: "Empresa Z", fuente: "greenhouse", respuestas_sugeridas: respuestas, ...extra });
const resolve = (label, vacante, profile = {}) => {
  const m = M.matchQuestion(label, M.answerItems(vacante, profile, NOW));
  return !m || m.item.skip ? null : M.answerFor(m.item, label);
};

test("1: una nota interna nunca forma parte del valor", () => {
  const v = vac("### What is your salary expectation?\n4500 (contractor basis)\nSi el campo solo acepta números, escribe 4500 y aclara en otra parte.");
  assert.equal(resolve("What is your monthly GROSS salary expectation in USD?", v), "4500");
});

test("1: ante la duda, vacío", () => {
  for (const nota of ["Si el formulario pide anual, multiplica por 12.", "Elige la opción que mejor encaje.", 'Elige "A" si es remoto, si no "B".', "4500, ojo: confirmar antes"]) {
    assert.equal(resolve("What is your salary expectation?", vac(`### What is your salary expectation?\n${nota}`)), null, nota);
  }
});

test("2: desplegables: valor entre comillas, GPA, fuente e inglés B2", () => {
  const items = M.answerItems(vac([
    '### What is your English level?\nElige "Advanced" (B2/C1) en el desplegable.',
    '### What is your undergraduate GPA?\nSelecciona "3.9 - 3.99".',
    '### How did you hear about this opportunity?\nElige "Company Website"',
  ].join("\n\n")), {}, NOW);
  const pick = (label, options) => {
    const { item } = M.matchQuestion(label, items);
    return options[M.pickOption(options, item.value, item)];
  };
  const cefr = ["B1 – Intermediate: main points.", "B2 – Upper Intermediate: fluent.", "C1 – Advanced: fluently.", "C2 – Proficient: all."];
  assert.equal(pick("What is your English level?", cefr), cefr[1]);
  assert.equal(pick("What is your English level?", ["Basic", "Intermediate", "Advanced"]), "Advanced");
  assert.equal(pick("What is your undergraduate GPA?", ["3.8 - 3.89", "3.9 - 3.99", "4.0 - 4.09"]), "3.9 - 3.99");
  assert.equal(pick("How did you hear about this opportunity?", ["Company Website", "LinkedIn", "Other"]), "Company Website");
});

test("3: palabras completas; nada de palabras cortas en preguntas largas", () => {
  const city = (label, attrs = []) => M.keywordMatches("city", { label, attrs });
  assert.equal(city("Ethnicity"), false);
  assert.equal(city("", ["job_application_ethnicity"]), false);
  assert.equal(city("In which city did you attend your last university program?"), false);
  assert.equal(city("City*"), true);
  assert.equal(city("", ["candidateCity"]), true);
  assert.equal(M.keywordMatches("first name", { label: "", attrs: ["firstName"] }), true);
  assert.equal(M.keywordMatches("nombre", { label: "Nombre de la empresa", attrs: [] }), false);
  assert.equal(M.keywordMatches("address", { label: "Email address", attrs: [] }), false);
});

test("4: number y date reciben su formato", () => {
  const f = (value, o) => M.formatForField(value, { now: NOW, label: "", ...o });
  assert.equal(f("USD 4,000/month", { type: "number" }), "4000");
  assert.equal(f("5+ years", { type: "number" }), "5");
  assert.equal(f("between 3 and 5", { type: "number" }), null);
  assert.equal(f("3 weeks", { type: "number", intent: "notice", label: "Notice period in days" }), null);
  assert.equal(f("3 semanas", { type: "date", intent: "start_date" }), "2027-01-21");
  assert.equal(f("15/02/2027", { type: "date" }), "2027-02-15");
  assert.equal(f("3 weeks", { type: "text", intent: "start_date", label: "Start date" }), "3 weeks");
  assert.equal(f("soon", { type: "date" }), null);
});

test("4: moneda o periodo distintos no se convierten", () => {
  const v = vac("### What is your salary expectation?\nUSD 4000/month");
  assert.equal(resolve("Salary expectation (COP)", v), null);
  assert.equal(resolve("Annual salary expectation", v), null);
});

test("5: años por materia, sin relajar tecnologías", () => {
  const v = vac("### Years of data/software engineering experience\n5\n\n### How many years of experience do you have working with Python?\n0");
  const sz = "How many years of experience do you have in data engineering or software engineering, including hands-on ownership of production data pipelines and operational workflows?";
  assert.equal(resolve(sz, v), "5");
  assert.equal(resolve("How many years of experience do you have in data engineering or software engineering, including Spark?", v), null);
  assert.equal(resolve("How many years of experience do you have with Java?", v), null);
  assert.equal(resolve("How many years of data engineering experience with Python and Spark do you have?", v), null);
});

test("6: encabezados agrupados y sufijos", () => {
  const items = M.parseAnswers("### First Name / Last Name / Email / Phone\nAda Prueba, ada@example.com\n\n### What is your undergraduate GPA? (required, dropdown)\n3.9");
  assert.equal(items.length, 1);
  assert.equal(items[0].question, "What is your undergraduate GPA?");
});

test("8: prioridad banco de empresa > tracker válido > banco general > código", () => {
  const q = "What is your salary expectation?";
  const tracker = `### ${q}\nUSD 4500/month`;
  const general = { empresa: null, pregunta: q, respuesta: "4000 USD" };
  const own = { empresa: "Empresa Z", pregunta: q, respuesta: "4200 USD" };
  assert.equal(resolve(q, vac(tracker, { banco: [general, own] })), "4200 USD");
  assert.equal(resolve(q, vac(tracker, { banco: [general, { ...own, empresa: "Otra" }] })), "USD 4500/month");
  assert.equal(resolve(q, vac(`### ${q}\n[COMPLETAR: salario]`, { banco: [general] })), "4000 USD");
  assert.equal(resolve(q, vac("", {})), null, "sin banco ni tracker no hay salario en el código");
  assert.equal(resolve("Availability start date", vac("")), null);
  assert.equal(resolve("Availability start date", vac("", { banco: [{ pregunta: "Availability start date", respuesta: "3 weeks" }] })), "3 weeks");
  assert.equal(resolve(q, vac("", {}), { salaryExpectation: "USD 3900" }), null, "el salario viejo del perfil no se usa");
});

test("10: nombre y apellido desde fullName", () => {
  assert.deepEqual(M.splitName({ fullName: "Ana Lucía Pérez Gómez" }), { firstName: "Ana Lucía", lastName: "Pérez Gómez" });
  assert.deepEqual(M.splitName({ fullName: "Ada Prueba" }), { firstName: "Ada", lastName: "Prueba" });
  assert.deepEqual(M.splitName({ fullName: "Ada María Prueba" }), { firstName: "", lastName: "" });
  assert.deepEqual(M.splitName({ fullName: "Ada María Prueba", firstName: "Ada María" }), { firstName: "Ada María", lastName: "Prueba" });
});

test("verificación humana, scripts y declaraciones: siempre a mano", () => {
  const labels = ["Are you a human? Type yes", "Are you using an automated script to apply?", "I certify that the information is true and accurate", "Declaro que la información es verídica"];
  const v = vac(labels.map((l) => `### ${l}\nYes`).join("\n\n"));
  for (const l of labels) {
    assert.equal(M.isManual(l), true, l);
    assert.equal(resolve(l, v), null, l);
  }
  assert.equal(M.isDataConsent("I declare the information is true and consent to the processing of my personal data"), false);
  assert.equal(M.isManual("How would you self-declare your ethnic background?"), false);
});

test("caso Empresa A: ciudad no va en etnia y la nota no viaja", () => {
  assert.equal(M.keywordMatches("city", { label: "Race / Ethnicity", attrs: [] }), false);
  const v = vac('### What is your English level?\nElige "Advanced" (B2/C1) en el desplegable.', { empresa: "Empresa A" });
  assert.equal(resolve("What is your English level?", v), "B2 (Upper Intermediate)");
});

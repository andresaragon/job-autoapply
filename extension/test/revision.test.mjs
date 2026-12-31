// Entradas de la revisión independiente: cada una escribía un valor incorrecto.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const M = createRequire(import.meta.url)("../matcher.js");
const NOW = new Date(2026, 11, 31);
const t = (q, a) => `### ${q}\n${a}`;
const vac = (respuestas = "", banco = []) => ({ empresa: "Acme Inc.", respuestas_sugeridas: respuestas, banco });
const resolve = (label, v = vac()) => {
  const m = M.matchQuestion(label, M.answerItems(v, {}));
  return !m || m.item.skip ? null : M.answerFor(m.item, label);
};
const num = (label, v) => {
  const value = resolve(label, v);
  return value === null ? null : M.formatForField(value, { type: "number", label, now: NOW });
};

test("1: un número dentro de una frase no va a un campo numérico", () => {
  assert.equal(num("How many years of experience do you have with Python?"), null);
  const zero = vac("", [{ pregunta: "How many years of experience do you have with Python?", respuesta: 0 }]);
  assert.equal(num("How many years of experience do you have with Python?", zero), "0");
  for (const v of ["4k USD", "$4.5k"]) assert.equal(M.formatForField(v, { type: "number" }), null, v);
});

test("2: el texto largo nunca se recorta", () => {
  for (const carta of ["Hola equipo,\n\nTrabajo con SQL.\n\nSi la vacante sigue abierta, me encantaría conversar.\n\nSaludos, Ada",
    "Dear team,\n\nI have worked with SQL for years and I like it a lot, truly, every day.\n\nNote that I also led a migration.\n\nAda"]) {
    assert.equal(M.cleanLetter(carta), carta);
    const e = M.extractAnswer(carta);
    assert.ok(e.doubt || e.value === carta, carta);
  }
  assert.equal(M.cleanLetter("Hola [completar: nombre]"), "");
});

test("3: otro nivel de estudios no se contesta con el pregrado", () => {
  const v = vac([t("Do you have a Bachelor's in computer science or similar fields?", "Yes"), t("Which university did you graduate from?", "U Ejemplo"), t("What is your undergraduate GPA?", "3.9")].join("\n\n"));
  for (const q of ["Do you have a Master's degree?", "Do you have a PhD degree in Computer Science?", "Do you hold a degree in nursing?", "Do you have a Bachelor's in nursing?",
    "What university did you attend for your Master's?", "What is your high school GPA?", "What is your GPA (out of 5.0)?"]) assert.equal(resolve(q, v), null, q);
});

test("4: inglés con el nivel al final de la opción", () => {
  const items = M.answerItems(vac(t("What is your English level?", 'Elige "Advanced" (B2/C1) en el desplegable.')), {});
  const { item } = M.matchQuestion("What is your English level?", items);
  const pick = (o) => o[M.pickOption(o, item.value, item)];
  assert.equal(pick(["Intermediate (B1)", "Upper Intermediate (B2)", "Advanced (C1)"]), "Upper Intermediate (B2)");
  assert.equal(pick(["Intermediate (B1-B2)", "Advanced (C1-C2)"]), "Intermediate (B1-B2)");
  assert.equal(pick(["Intermediate (B1-B2)", "Upper Intermediate (B2)"]), "Upper Intermediate (B2)");
  assert.equal(resolve("What is your level of English?"), "B2");
});

test("5: años de una tecnología no responden por otra", () => {
  const v = vac([t("How many years of experience do you have with SQL?", "8"), t("How many years of experience do you have with Oracle?", "2"),
    t("Years of experience with Python and Spark", "3"), t("Years of experience", "6"), t("Years of data engineering experience", "5")].join("\n\n"));
  assert.equal(resolve("How many years of experience do you have with Oracle?", v), "2");
  assert.equal(resolve("How many years of experience do you have with SQL?", v), "8");
  assert.notEqual(resolve("How many years of experience do you have with Python?", v), "3");
  for (const q of ["How many years of experience do you have with R?", "How many years of experience do you have in C?",
    "How many years of experience do you have in data engineering, including Informatica?",
    "How many years of experience do you have in data engineering, including BigQuery and Looker?",
    "How many years of experience do you have in data engineering, management, and leadership?"]) assert.equal(resolve(q, v), null, q);
});

test("6: más formas de nota interna", () => {
  for (const a of ["3 weeks - verificar con Santiago", "3 weeks\nEste campo es opcional", "Usar 4500", "Respuesta: 4500", "PENDIENTE: confirmar", "TODO", "4500 USD\nPuedes subir a 5000 si preguntan."]) {
    const e = M.extractAnswer(a);
    assert.ok(e.doubt || /^(3 weeks|4500 USD)$/.test(e.value), `${a} -> ${e.value}`);
  }
  for (const a of ["Dejar vacío", "No aplica, dejar en blanco"]) assert.equal(M.parseAnswers(t("Cover letter", a))[0].skip, true, a);
  assert.equal(M.extractAnswer("(602) 555 1234").value, "(602) 555 1234");
});

test("7: banco: alcance desconocido, filas retiradas y preguntas parecidas", () => {
  const why = "Why do you want to work here?";
  assert.equal(resolve(why, vac("", [{ pregunta: why, respuesta: "Because Globex rocks", empresa_nombre: "Globex" }])), null);
  const q = "What is your salary expectation?";
  assert.equal(resolve(q, vac("", [{ pregunta: q, respuesta: "3900 USD", vigente: false }, { pregunta: q, respuesta: "4000 USD" }])), "4000 USD");
  assert.equal(resolve("Tell us about your Kafka experience", vac("", [{ pregunta: "Experience", respuesta: "5 years SQL" }])), null);
});

test("8: fechas", () => {
  const v = vac("", [{ pregunta: "Availability start date", respuesta: "3 weeks" }]);
  for (const q of ["Start date of your last job", "Education start date"]) assert.equal(resolve(q, v), null, q);
  const f = (value, label, type = "text") => M.formatForField(value, { type, label, intent: "start_date", now: NOW });
  assert.equal(f("3 weeks", "Earliest start date (MM/DD/YYYY)"), "01/21/2027");
  assert.equal(f("3 weeks", "Start date (YYYY-MM-DD)"), "2027-01-21");
  assert.equal(f("3 weeks", "Start date (DD/MM/AAAA)"), "21/01/2027");
  assert.equal(f("31/02/2027", "Start date", "date"), null);
});

test("9: salario en otra moneda, periodo o tiempo verbal", () => {
  const v = vac("", [{ pregunta: "What is your salary expectation?", respuesta: "4000 USD" }]);
  for (const q of ["What is your current salary?", "Salary expectation in EUR", "Salary expectation (GBP)", "Salary expectation (MXN)",
    "Salary expectation per week", "Salary expectation per annum", "Salary expectation (K USD / yr)"]) assert.equal(resolve(q, v), null, q);
});

test("10: verificación humana y datos de terceros", () => {
  for (const q of ["Did you use AI or automation to complete this application?", "Did you complete this application yourself?", "Please confirm you are a real person",
    "Is this application being submitted by an automated agent?", "Prove you're not a robot", "I acknowledge that all statements made are truthful"]) assert.equal(M.isManual(q), true, q);
  for (const [kw, label] of [["phone", "Emergency contact phone"], ["email", "Email of your reference"], ["full name", "Full name of your manager"],
    ["city", "City of birth"], ["country", "Country of citizenship"], ["website", "Company website"], ["address", "Street Address"]]) {
    assert.equal(M.keywordMatches(kw, { label }), false, label);
  }
  assert.equal(M.keywordMatches("city", { attrs: ["Enter the city of your university"] }), false);
  for (const [kw, label] of [["linkedin", "What is your LinkedIn profile URL?"], ["phone", "Phone number (with country code)"], ["nombre", "Nombres"]]) {
    assert.equal(M.keywordMatches(kw, { label }), true, label);
  }
  assert.deepEqual(M.splitName({ fullName: "Juan de la Cruz" }), { firstName: "", lastName: "" });
});

// ---- Segunda ronda ----
test("r2-1: mencionar GitHub, LinkedIn o teléfono no es pedirlos", () => {
  for (const [kw, label] of [["github", "Have you used GitHub Actions?"], ["github", "How many years have you used GitHub Actions?"],
    ["linkedin", "Did you find this job on LinkedIn?"], ["phone", "Have you worked in a phone support role?"], ["phone", "Do you own an Android phone?"]]) {
    assert.equal(M.keywordMatches(kw, { label }), false, label);
  }
});

test("r2-2: manda la pregunta idéntica; respuestas distintas sin idéntica quedan vacías", () => {
  const gpa = "What is your undergraduate GPA?";
  assert.equal(resolve(gpa, vac(`${t("What is your high school GPA?", "4.7")}\n\n${t(gpa, "3.9")}`)), "3.9");
  assert.equal(resolve(gpa, vac(t("What was your Master's GPA?", "4.2"))), null);
  assert.equal(resolve("What is your expected salary?", vac(`${t("What is your current salary?", "2500 USD")}\n\n${t("What is your expected salary?", "4500 USD")}`)), "4500 USD");
  const sponsor = vac(`${t("Do you require visa sponsorship now?", "No")}\n\n${t("Will you require visa sponsorship in the future?", "Yes")}`);
  assert.equal(resolve("Do you require visa sponsorship?", sponsor), null);
  assert.equal(resolve("Which city do you live in?", vac(t("Country of birth", "Chile"))), "Cali, Colombia");
});

test("r2-3: estudios solo del pregrado en computación", () => {
  const v = vac([t("Do you have a Bachelor's in computer science or similar fields?", "Yes"), t("What is your undergraduate GPA?", "3.9"), t("Which university did you graduate from?", "U Ejemplo")].join("\n\n"));
  for (const q of ["Do you have a Bachelor's degree in Mechanical Engineering?", "Do you have a Bachelor's degree from an accredited US institution?",
    "What is your graduate GPA?", "What was your MSc GPA?", "Which university did you attend for graduate school?"]) assert.equal(resolve(q, v), null, q);
});

test("r2-4: avisos sin confirmar", () => {
  for (const a of ["Yes (verificar antes de enviar)", "3.9 (pendiente de confirmar)", 'Elige "Yes" solo si el puesto es remoto.', "4500 - check with Ada first", "TBD", "No sé", "Por definir",
    "N/A - ask Ada", "4500 USD, no bajar de 4000", "3 weeks\nVerificar con Ada", "4500\nNegociable hasta 5000 si insisten",
    "3 weeks. Hay que verificar con Ada antes de enviar porque el contrato actual todavía no tiene fecha de salida acordada."]) assert.equal(M.extractAnswer(a).doubt, true, a);
  assert.equal(M.cleanLetter("Dear [Hiring Manager], hello"), "");
});

test("r2-5: lugares y fechas de otra cosa", () => {
  for (const q of ["City of birth", "Country of citizenship", "City where you graduated", "Location of your last employer", "Country Code"]) assert.equal(resolve(q), null, q);
  const v = vac(t("Availability start date", "3 weeks"));
  for (const q of ["Start date of your last job", "Education start date", "Employment start date", "University start date"]) assert.equal(resolve(q, v), null, q);
  assert.equal(resolve("Availability start date", v), "3 weeks");
});

test("r2-6: declaraciones e IA a mano; filas retiradas o con alcance", () => {
  for (const q of ["I confirm all details provided are correct and I accept the privacy policy", "Did you use ChatGPT to write your answers?",
    "Were these responses generated by an LLM?", "Did a script submit this?", "Confirm that you personally filled out this form"]) assert.equal(M.isManual(q), true, q);
  const q = "What is your salary expectation?";
  assert.equal(resolve(q, vac("", [{ pregunta: q, respuesta: "3900 USD", activa: false }, { pregunta: q, respuesta: "4000 USD" }])), "4000 USD");
  assert.equal(resolve(q, vac("", [{ pregunta: q, respuesta: "9999 USD", alcance: "Globex" }])), null);
});

// ---- Formas reales de las filas del banco (valores ficticios) ----
test("banco: «Sí (Yes)», preaviso como fecha de inicio y GPA con su escala", () => {
  const banco = [
    { pregunta: "Do you have work authorization to work in Colombia?", respuesta: "Sí (Yes)" },
    { pregunta: "Availability / notice period to start", respuesta: "2 semanas (2 weeks)" },
    { pregunta: "Undergraduate GPA (scale 1 to 5)", respuesta: "4.1" },
  ];
  const v = vac("", banco);
  assert.equal(resolve("Do you have an eligible work authorization to work in Colombia?", v), "Yes");
  assert.equal(resolve("Are you legally authorized to work in Colombia?"), "Yes");
  for (const q of ["What is your notice period?", "When can you start?", "Availability start date"]) assert.equal(resolve(q, v), "2 weeks", q);
  assert.equal(resolve("Start date of your last job", v), null);
  assert.equal(resolve("What is your undergraduate GPA?", v), "4.1");
  assert.equal(resolve("What is your GPA (out of 4.0)?", v), null);
});

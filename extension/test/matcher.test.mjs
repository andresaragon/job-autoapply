// Tests del matcher: node --test extension/test
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const M = require("../matcher.js");

const NEW_FORMAT = `### Tell us about your experience. (300–2000)
Backend engineer with 5+ years at Open Intelligence.

### Are you already legally authorized to work in the United States? (sin límite)
No. I'm based in Colombia and would work remotely from Colombia.

### Will you now, or in the future, require sponsorship for employment visa status (e.g. H-1B visa status)?
No. I'm applying to work remotely from Colombia.

### What is your salary expectation?
[COMPLETAR: expectativa salarial en USD]

PENDIENTES:
- salario`;

const OLD_FORMAT = `- Location/authorization: Based in Colombia; available as contractor or employee for remote work from Colombia.
- Years: SQL 5+; Oracle 5+; Python (Pandas/NumPy): personal projects.
- Availability: [completar].`;

test("parsea el formato nuevo con límites y pendientes", () => {
  const items = M.parseAnswers(NEW_FORMAT);
  assert.equal(items.length, 4);
  assert.equal(items[0].question, "Tell us about your experience.");
  assert.deepEqual(items[0].limit, { min: 300, max: 2000 });
  assert.equal(items[0].intent, "experience");
  assert.equal(items[1].intent, "us_auth");
  assert.equal(items[2].intent, "sponsorship");
  assert.equal(items[3].pending, true);
  assert.ok(!items[3].answer.includes("PENDIENTES"));
});

test("parsea el formato antiguo de viñetas", () => {
  const items = M.parseAnswers(OLD_FORMAT);
  assert.equal(items.length, 3);
  assert.equal(items[0].intent, "based");
  assert.equal(items[2].pending, true);
});

test("empareja etiquetas reales de formularios por intención", () => {
  const items = M.withDefaults(M.parseAnswers(NEW_FORMAT));
  const cases = [
    ["Are you legally authorized to work in the US?*", "us_auth"],
    ["Will you now or in the future require sponsorship for employment visa status?", "sponsorship"],
    ["Where are you based?", "based"],
    ["How many years of experience do you have working with Python?", "python_years"],
    ["Tell us about your experience.", "experience"],
  ];
  for (const [label, intent] of cases) {
    const m = M.matchQuestion(label, items);
    assert.ok(m, `sin match para: ${label}`);
    assert.equal(m.item.intent, intent, label);
  }
});

test("nunca responde autorización EE.UU. con la respuesta de ubicación", () => {
  const items = M.parseAnswers(OLD_FORMAT); // sin defaults: solo trae 'based'
  const m = M.matchQuestion("Are you legally authorized to work in the United States?", items);
  assert.equal(m, null);
});

test("no inventa match para preguntas desconocidas", () => {
  const items = M.withDefaults(M.parseAnswers(NEW_FORMAT));
  assert.equal(M.matchQuestion("Do you have a driver's license?", items), null);
  assert.equal(M.matchQuestion("Are you willing to relocate?", items), null);
  assert.equal(M.matchQuestion("Pronouns", items), null);
});

test("elige la opción correcta en selects de sí/no", () => {
  const opts = ["Select...", "Yes", "No"];
  assert.equal(M.pickOption(opts, "No. I'm based in Colombia."), 2);
  assert.equal(M.pickOption(["--", "Sí", "No"], "Sí, tengo 5+ años."), 1);
  assert.equal(M.pickOption(opts, "I don't have professional Python experience"), -1);
  assert.equal(M.pickOption(["Argentina", "Colombia", "Mexico"], "Colombia"), 1);
});

test("respuestas base cubren filtros si la vacante no los trae", () => {
  const items = M.withDefaults([]);
  const m = M.matchQuestion("Are you authorized to work in the United States?", items);
  assert.match(m.item.answer, /^No\./);
});

test("detecta licencia de conducir y selecciona Yes cuando viene en la vacante", () => {
  const items = M.parseAnswers("- Driver's license: Yes");
  const m = M.matchQuestion("Do you have a driver's license?", items);
  assert.equal(m.item.intent, "driver_license");
  assert.equal(m.item.answer, "Yes");
  assert.equal(M.pickOption(["No", "Yes"], m.item.answer), 1);
  assert.equal(M.detectIntent("¿Tiene licencia de conducir?"), "driver_license");
});

test("detecta disponibilidad de reubicación y selecciona No cuando viene en la vacante", () => {
  const items = M.parseAnswers("- Relocation: No. I am seeking 100% remote positions from Colombia.");
  const m = M.matchQuestion("Are you willing to relocate?", items);
  assert.equal(m.item.intent, "relocate");
  assert.equal(m.item.answer, "No. I am seeking 100% remote positions from Colombia.");
  assert.equal(M.pickOption(["Yes", "No"], m.item.answer), 1);
  assert.equal(M.detectIntent("¿Estás dispuesto a reubicar?"), "relocate");
});

test("no asume licencia ni reubicación sin respuesta explícita, pero respeta respuestas del perfil", () => {
  const defaults = M.withDefaults([]);
  assert.equal(M.matchQuestion("Do you have a driver's license?", defaults), null);
  assert.equal(M.matchQuestion("Are you willing to relocate?", defaults), null);

  const profileAnswers = M.withDefaults([], [
    ["Do you have a driver's license?", "Yes"],
    ["Are you willing to relocate?", "No. I am seeking 100% remote positions from Colombia."],
  ]);
  const license = M.matchQuestion("Do you have a driver's license?", profileAnswers);
  const relocation = M.matchQuestion("Are you willing to relocate?", profileAnswers);

  assert.equal(license.item.answer, "Yes");
  assert.equal(M.pickOption(["No", "Yes"], license.item.answer), 1);
  assert.equal(relocation.item.answer, "No. I am seeking 100% remote positions from Colombia.");
  assert.equal(M.pickOption(["Yes", "No"], relocation.item.answer), 1);
});

test("distingue autorización laboral local de autorización estadounidense", () => {
  const items = M.withDefaults([]);
  const local = M.matchQuestion("Are you legally authorized to work in Colombia?", items);
  const residence = M.matchQuestion("Are you authorized to work in your country of residence?", items);
  const workAuthCol = M.matchQuestion("Do you have work authorization in Colombia?", items);
  const workAuthRes = M.matchQuestion("Do you have work authorization in your country of residence?", items);
  const us = M.matchQuestion("Are you legally authorized to work in the United States?", items);
  const usWorkAuth = M.matchQuestion("Do you have work authorization in the United States?", items);

  assert.equal(local.item.intent, "local_auth");
  assert.equal(local.item.answer, "Yes. I am legally authorized to work in Colombia.");
  assert.equal(residence.item.intent, "local_auth");
  assert.equal(workAuthCol.item.intent, "local_auth");
  assert.equal(workAuthRes.item.intent, "local_auth");
  assert.equal(us.item.intent, "us_auth");
  assert.equal(usWorkAuth.item.intent, "us_auth");
  assert.match(us.item.answer, /^No\./);
  assert.match(usWorkAuth.item.answer, /^No\./);
});

test("encuentra la vacante del tracker para la pestaña abierta", () => {
  const vacantes = [
    { id: 1, empresa: "Backblaze", url: "https://job-boards.greenhouse.io/backblaze/jobs/5287532008", notas: "" },
    { id: 2, empresa: "OneSix", url: "https://himalayas.app/companies/onesix/jobs/data-engineer", notas: "ATS: Lever | form: https://jobs.lever.co/onesix/abc-123/apply" },
    { id: 3, empresa: "ClanX (para Periskope)", url: "https://himalayas.app/companies/clanx/jobs/ai-engineer-remote", notas: "" },
  ];
  assert.equal(M.matchVacante("https://job-boards.greenhouse.io/backblaze/jobs/5287532008?gh_src=x", vacantes).vacante.id, 1);
  assert.equal(M.matchVacante("https://jobs.lever.co/onesix/abc-123/apply", vacantes).vacante.id, 2);
  assert.equal(M.matchVacante("https://jobs.ashbyhq.com/clanx/999/application", vacantes).vacante.id, 3);
  assert.equal(M.matchVacante("https://jobs.lever.co/otraempresa/xyz", vacantes), null);
});

test("el salario del perfil reemplaza al pendiente del tracker, no a una respuesta real", () => {
  const extras = [["What is your salary expectation?", "USD 3,500/month"]];
  const conPendiente = M.withDefaults(M.parseAnswers(NEW_FORMAT), extras);
  const m = M.matchQuestion("What is your salary expectation?", conPendiente);
  assert.equal(m.item.answer, "USD 3,500/month");
  assert.equal(m.item.pending, false);

  const conRespuesta = M.withDefaults(M.parseAnswers("### Salary expectation\nUSD 40/hour"), extras);
  assert.equal(M.matchQuestion("Expected salary?", conRespuesta).item.answer, "USD 40/hour");

  const sinPerfil = M.withDefaults(M.parseAnswers(NEW_FORMAT), [["What is your salary expectation?", ""]]);
  assert.equal(M.matchQuestion("What is your salary expectation?", sinPerfil).item.pending, true);
});

test("contratista y 'how did you hear' tienen respuesta por defecto", () => {
  const items = M.withDefaults([], [["How did you hear about us?", M.sourceLabel("linkedin")]]);
  const c = M.matchQuestion("Are you comfortable working as an independent contractor?*", items);
  assert.equal(c.item.intent, "contractor");
  assert.equal(M.pickOption(["Yes", "No"], c.item.answer), 0);
  assert.equal(M.matchQuestion("How did you hear about us?", items).item.answer, "LinkedIn");
  assert.equal(M.sourceLabel("getonboard"), "Get on Board");
  assert.equal(M.sourceLabel("greenhouse"), "Online job board");
  assert.equal(M.sourceLabel(null), "");
});

test("con dos opciones del mismo sentido no elige ninguna", () => {
  assert.equal(M.pickOption(["No, I will not", "No, but I will later"], "No. I'm based in Colombia."), -1);
  assert.equal(M.pickOption(["Yes", "No"], "No. I'm based in Colombia."), 1);
});

test("el enlace de las notas vale aunque termine en coma o punto", () => {
  const url = "https://jobs.ashbyhq.com/acme/0f0e0d0c-aaaa-bbbb-cccc-000000000000";
  for (const fin of [",", "."]) {
    const found = M.matchVacante(`${url}/application`, [{ id: "1", empresa: "X", url: "https://example.com", notas: `Formulario: ${url}${fin} Gap: x` }]);
    assert.equal(found?.reason, "url");
  }
});

test("elige su ciudad en la lista de un portal, nunca otra parecida", () => {
  const lever = ["Cali, Valle del Cauca, COL", "Çalı, Bursa, TUR", "Cali, Majune, Niassa, MOZ"];
  assert.equal(M.pickPlace(lever, "Cali, Colombia"), 0);
  assert.equal(M.pickPlace(["California, United States", "Cali, Colorado, USA"], "Cali, Colombia"), -1);
  assert.equal(M.pickPlace(["British Columbia", "Colombia+57"], "Cali, Colombia"), 1);
});

// ---- Hallazgos de la revisión independiente ---------------------------------

const answerFor = (label) => M.matchQuestion(label, M.withDefaults([]))?.item.answer ?? null;

test("preguntas legales dudosas o invertidas se dejan a mano", () => {
  for (const label of [
    "Are you legally authorized to work in the country where this position is located?",
    "Are you NOT authorized to work in the United States?",
    "Will you be able to work without visa sponsorship?",
    "Are you eligible to work with us?",
    "Are you legally authorized to work in Canada?",
  ]) assert.equal(answerFor(label), null, label);
  assert.match(answerFor("Are you legally authorized to work in the US?"), /^No/);
  assert.match(answerFor("Are you authorized to work in the U.S.?"), /^No/);
  assert.match(answerFor("Will you now or in the future require sponsorship?"), /^No/);
});

test("un Sí o No que afirma algo más no se elige", () => {
  const options = ["Yes, I am authorized", "No, I will require sponsorship now or in the future"];
  assert.equal(M.pickOption(options, "No. I'm based in Colombia."), -1);
});

test("años con otra tecnología no heredan los de SQL o Python", () => {
  for (const label of [
    "How many years of experience do you have with NoSQL databases?",
    "How many years of experience do you have with PostgreSQL?",
    "How many years of experience do you have working with Java?",
  ]) assert.equal(answerFor(label), null, label);
  assert.match(answerFor("How many years of SQL experience do you have?"), /^5\+/);
});

test("el llenado automático exige la misma oferta, no algo parecido", () => {
  const uuid = "0f0e0d0c-aaaa-bbbb-cccc-000000000000";
  const v = (url, notas = "") => [{ id: "1", empresa: "Acme", url, notas }];
  const gh = "https://job-boards.greenhouse.io/acme/jobs/91234567";
  assert.ok(M.matchExact("https://boards.greenhouse.io/acme/jobs/91234567?gh_src=x", v(gh)));
  assert.equal(M.matchExact("https://job-boards.greenhouse.io/evil/jobs/1234567", v(gh)), null);
  assert.equal(M.matchExact("https://job-boards.greenhouse.io/evil/jobs/91234567", v(gh)), null);
  assert.equal(M.matchExact(`https://jobs.ashbyhq.com/otra/${uuid}`, v("https://x.com", "https://jobs.ashbyhq.com")), null);
  assert.equal(M.matchExact(`https://jobs.lever.co/acme/${uuid}`, v("https://jobs.lever.co/acme")), null);
  assert.ok(M.matchExact(`https://jobs.lever.co/acme/${uuid}/apply`, v("https://x.com", `Formulario: https://jobs.lever.co/acme/${uuid}, Gap`)));
});

test("reconoce «Santiago de Cali» como su ciudad, sin confundirla con otras Santiago", () => {
  assert.equal(M.pickPlace(["Santiago de Cali, Valle del Cauca, Colombia"], "Cali, Colombia"), 0);
  assert.equal(M.pickPlace(["Santiago, Chile", "Santiago de Cali, COL", "Santiago de Compostela, Spain"], "Cali, Colombia"), 1);
  assert.equal(M.pickPlace(["Santiago de Cali, Valle, Mexico", "Santiago de Chile"], "Cali, Colombia"), -1);
  assert.deepEqual(M.cityNames("Cali, Colombia"), ["cali", "santiago de cali"]);
  assert.deepEqual(M.cityNames("Bogotá, Colombia"), ["bogota"]);
});

test("no elige una ciudad que no es la suya", () => {
  assert.equal(M.pickPlace(["Bogotá, Colombia", "São Paulo, Brazil"], "Cali, Colombia"), -1);
  assert.equal(M.pickPlace(["Calima, Valle, Colombia", "Cali, Valle, Colombia"], "Cali, Colombia"), 1);
  assert.equal(M.pickPlace(["Col. Roma Norte, Ciudad de México"], "Cali, Colombia"), -1);
  assert.equal(M.pickPlace(["Argentina", "Colombia"], "Cali, Colombia"), 1);
});

test("autorización para trabajar sin país no se responde con la de EE.UU.", () => {
  for (const label of [
    "Do you have valid work authorization for the country you are applying in?",
    "Do you have work authorization?",
    "¿Estás legalmente autorizado para trabajar?",
    "Are you authorized to work in the country you're applying to?",
  ]) assert.equal(answerFor(label), null, label);
  assert.match(answerFor("Do you have US work authorization?"), /^No/);
  assert.match(answerFor("Do you have work authorization in the United States?"), /^No/);
  assert.match(answerFor("¿Estás autorizado para trabajar en Estados Unidos?"), /^No/);
});

test("el país es la última parte de la ubicación del perfil", () => {
  assert.equal(M.pickPlace(["Argentina", "Colombia"], "Cali, Valle del Cauca, Colombia"), 1);
});

// Etiquetas reales de CI&T (Lever, 15-dic-2026) frente a los títulos del tracker.
const CIT = `### Name of current employer ✱
Open Intelligence

### Availability start date ✱ (DD/MM/AAAA)
[COMPLETAR: fecha concreta]

### Relatives, close friends, or acquaintances working at CI&T ✱ (Yes/No)
[COMPLETAR: Sí/No]`;

test("empresa actual y fecha de inicio se emparejan aunque la redacción difiera", () => {
  const items = M.parseAnswers(CIT);
  const empresa = M.matchQuestion(
    "Confirm the name of the company where you work / Confirme o nome da empresa em que você trabalha atualmente",
    items
  );
  assert.ok(empresa, "sin match para la empresa actual");
  assert.equal(empresa.item.answer, "Open Intelligence");
  assert.equal(empresa.item.pending, false);

  const inicio = M.matchQuestion("When will you be available to start working with us? (DD/MM/AAAA)", items);
  assert.ok(inicio, "sin match para la fecha de inicio");
  assert.equal(inicio.item.pending, true); // el dato falta: no se rellena, se pide a mano
});

test("la empresa actual no se confunde con otras preguntas", () => {
  const items = M.parseAnswers(CIT);
  assert.equal(M.matchQuestion("Why do you want to work at our company?", items), null);
  assert.equal(M.matchQuestion("Do you have any relatives who currently work at CI&T?", items)?.item.pending ?? true, true);
});

// Datos fijos de Santiago (15-dic-2026): cubren los [COMPLETAR] que se repiten en cada vacante.
const TRACKER_PENDIENTES = `### Availability start date ✱ (DD/MM/AAAA)
[COMPLETAR: fecha concreta]

### Relatives, close friends, or acquaintances working at CI&T ✱ (Yes/No)
[COMPLETAR: Sí/No]

### Accessibility needs ✱
[COMPLETAR: elige tú]

### Salary expectation ✱ (bruto, en pesos colombianos)
[COMPLETAR: expectativa en COP]

### Gender identity / LGBTQIAP+ / Ethnic self-declaration / Disability (opcionales)
A tu criterio (puedes elegir "Prefer not to say").`;

function conFijos(now = new Date(2026, 11, 15)) {
  return M.withDefaults(M.parseAnswers(TRACKER_PENDIENTES), M.fixedExtras(now));
}

test("fecha de inicio = hoy + 1 mes, con el día ajustado al fin de mes", () => {
  const dia = (d) => M.fixedExtras(d).find(([q]) => /start date/i.test(q))[1];
  assert.equal(dia(new Date(2026, 11, 15)), "15/01/2027");
  assert.equal(dia(new Date(2026, 0, 31)), "28/02/2026");
  assert.equal(dia(new Date(2028, 0, 31)), "29/02/2028");
  assert.equal(dia(new Date(2026, 11, 31)), "31/01/2027");
});

test("los datos fijos reemplazan los [COMPLETAR] del tracker", () => {
  const items = conFijos();
  const ask = (label) => M.matchQuestion(label, items);

  const inicio = ask("When will you be available to start working with us? (DD/MM/AAAA)");
  assert.equal(inicio.item.pending, false);
  assert.equal(inicio.item.answer, "15/01/2027");

  const familiares = ask("Do you have any relatives (such as parents, in-laws), close friends, or acquaintances who currently work at CI&T?");
  assert.equal(familiares.item.pending, false);
  assert.equal(familiares.item.answer, "No");
  assert.equal(M.pickOption(["Yes", "No"], familiares.item.answer), 1);

  const acceso = ask("Do you require any type of accessibility for the selection process and/or in your daily life?");
  assert.equal(acceso.item.pending, false);
  assert.equal(acceso.item.answer, "I do not require any accessibility");
  assert.equal(M.pickOption(["I require some accessibility", "I do not require any accessibility"], acceso.item.answer), 1);
});

test("el encabezado opcional de discapacidad/género no se cuela como respuesta de accesibilidad", () => {
  const items = conFijos();
  const acceso = M.matchQuestion("Do you require any type of accessibility?", items);
  assert.doesNotMatch(acceso.item.answer, /criterio/i);
  assert.equal(M.matchQuestion("Disability status", items)?.item.answer ?? null, null);
});

test("el salario sale en USD o en COP según lo que pida el campo", () => {
  const items = conFijos();
  const usd = M.matchQuestion("What is your salary expectation?", items);
  assert.equal(M.answerFor(usd.item, "What is your salary expectation?"), "USD 3,900/month");
  for (const label of ["Expectativa salarial en pesos colombianos", "Salary expectation (COP)", "Desired salary in Colombian pesos"]) {
    const m = M.matchQuestion(label, items);
    assert.equal(M.answerFor(m.item, label), "COP 13,600,000/month", label);
  }
});

test("el salario fijo manda sobre el del perfil (un USD del perfil no puede ir a un campo en pesos)", () => {
  const items = M.withDefaults(M.parseAnswers(TRACKER_PENDIENTES), [...M.fixedExtras(new Date(2026, 11, 15)), ["What is your salary expectation?", "USD 4000/month, negotiable"]]);
  const label = "What is your salary expectation? (please inform the gross amount in Colombian Pesos)";
  const m = M.matchQuestion(label, items);
  assert.equal(M.answerFor(m.item, label), "COP 13,600,000/month");
});

const NIVELES = [
  "Select...",
  "Basic. Example: I understand basic sentences and can introduce myself.",
  "Intermediate I. Example: I can participate in meetings, but I partially understand what has been said.",
  "Intermediate II. Example: I can participate in meetings and discuss topics with the support of colleagues.",
  "Advanced. Example: I can actively participate in conversations about familiar topics.",
  "Proficient. Example: I can lead discussions, provide detailed explanations, and negotiate effectively.",
];

test("elige la opción que empieza por la respuesta (nivel de idioma de CI&T)", () => {
  assert.equal(M.pickOption(NIVELES, "Advanced  (tu nivel es B2/C1; si la descripción de \"Advanced\" no te encaja, elige la más cercana)"), 4);
  assert.equal(M.pickOption(NIVELES, "Proficient (nativo)"), 5);
  assert.equal(M.pickOption(NIVELES, "Advanced"), 4);
});

test("no adivina cuando la respuesta corta cuadra con varias opciones o con ninguna", () => {
  assert.equal(M.pickOption(NIVELES, "Intermediate"), -1); // I y II
  assert.equal(M.pickOption(NIVELES, "Native"), -1);
  assert.equal(M.pickOption(["Remote", "Remote-first hybrid"], "Remote"), 0); // la exacta gana
});

test("la pregunta de discapacidad no recibe la respuesta de accesibilidad", () => {
  const items = conFijos();
  const m = M.matchQuestion("To understand better your necessities or any accommodations you need for our process & interviews, we would like to know if you are a person with disabilities?", items);
  assert.equal(m, null);
});

test("«notice period» no recibe una fecha", () => {
  const items = conFijos();
  const m = M.matchQuestion("What is your notice period?", items);
  assert.ok(!m || m.item.answer !== "15/01/2027");
});

test("la empresa actual tiene respuesta por defecto", () => {
  const m = M.matchQuestion("What is the name of your current employer?", M.withDefaults([], []));
  assert.equal(m.item.answer, "Open Intelligence");
});

// Consentimiento de datos para postular (Santiago, 15-dic-2026: debe quedar marcado solo).
const CONSENT_SELECT = "By selecting the option below, I declare that I have read, understood, and agree to the terms of this document, and I consent to the processing of my personal data by CI&T and Lever for the purposes described herein. Read the document here: https://drive.google.com/file/d/1dMaskYl2VD1AtN9MfiHrZiA-YFYwq8aI/view";
const CONSENT_RECLUTAMIENTO = "Concordo que mis datos personales sean almacenados y procesados por CI&T o terceros, exclusivamente para fines de reclutamiento y selección";
const CONSENT_MARKETING = "Autorizo a CI&T a enviar información a través de redes sociales, teléfono y correo electrónico sobre nuevas oportunidades de empleo.";

test("reconoce el consentimiento de datos para postular y no el de publicidad", () => {
  assert.equal(M.isDataConsent(CONSENT_SELECT), true);
  assert.equal(M.isDataConsent(CONSENT_RECLUTAMIENTO), true);
  assert.equal(M.isDataConsent(CONSENT_MARKETING), false);
  assert.equal(M.isDataConsent("I agree to receive marketing emails and the processing of my personal data for promotions"), false);
  assert.equal(M.isDataConsent("I certify that I am over 18"), false);
});

test("el desplegable de consentimiento se empareja con «Consent Term» y elige la única opción", () => {
  const items = M.parseAnswers(`### Consent Term ✱
"I have read and accept the terms of this consent for the processing of my personal data by CI&T." (las casillas opcionales, a tu criterio)`);
  const m = M.matchQuestion(CONSENT_SELECT, items);
  assert.ok(m, "sin match para el consentimiento");
  const opciones = ["Select...", "I have read and accept the terms of this consent for the processing of my personal data by CI&T."];
  assert.equal(M.pickOption(opciones, M.answerFor(m.item, CONSENT_SELECT)), 1);
  assert.equal(M.matchQuestion(CONSENT_MARKETING, items), null);
});

test("«Dejar en blanco» del tracker es una instrucción de omitir, no una respuesta", () => {
  const items = M.parseAnswers(`### How did you hear about the job opening? (opcional)
Dejar en blanco: la encontré en el portal de empleo de CI&T (Lever) y ninguna opción corresponde.

### Where are you based?
Cali, Colombia`);
  const m = M.matchQuestion("How did you hear about our job opening?", items);
  assert.equal(m.item.skip, true);
  assert.equal(M.matchQuestion("Where are you based?", items).item.skip, false);
});

// Autodeclaración de diversidad: sale del perfil local, nunca del repo. Valores de prueba neutros.
const PERFIL_DIV = { diversity: { gender: "Prefer not to say", lgbtq: "Prefer not to say", ethnicity: "I do not wish to disclose", disability: "Yes" } };
const DIV = {
  genero: ["Would you like to tell us your gender identity? We ask about gender identity to better understand and support the diverse identities of our employees and to ensure our workplace is inclusive.",
    ["Cisgender Man", "Cisgender Woman", "Transgender Man", "Transgender Woman", "Non-Binary", "Prefer not to say", "Other"], "Prefer not to say"],
  lgbt: ["Are you part of the LGBTQIAP+ community?", ["Yes", "No", "Prefer not to say"], "Prefer not to say"],
  etnia: ["How would you self-declare? Collecting information on ethnic backgrounds allows us to ensure our diversity and inclusion efforts are effective and to address any potential disparities.",
    ["Black, Afro-Colombian, Raizal, Palenquero (NARP)", "Gypsy or room", "Indigenous", "Non Ethnic Population", "I do not wish to disclose", "Not Declared"], "I do not wish to disclose"],
  discap: ["To understand better your necessities or any accommodations you need for our process & interviews, we would like to know if you are a person with disabilities?", ["Yes", "No"], "Yes"],
};
const conDiv = () => M.withDefaults(M.parseAnswers(TRACKER_PENDIENTES), M.fixedExtras(new Date(2026, 11, 15), PERFIL_DIV));

test("las preguntas de diversidad se responden con lo que trae el perfil local", () => {
  const items = conDiv();
  for (const [clave, [label, opciones, esperada]] of Object.entries(DIV)) {
    const m = M.matchQuestion(label, items);
    assert.ok(m, `sin match: ${clave}`);
    assert.equal(m.item.pending, false, clave);
    assert.equal(opciones[M.pickOption(opciones, M.answerFor(m.item, label))], esperada, clave);
  }
});

test("sin datos de diversidad en el perfil no se responde nada (ni queda el «A tu criterio» del tracker)", () => {
  const items = M.withDefaults(M.parseAnswers(TRACKER_PENDIENTES), M.fixedExtras(new Date(2026, 11, 15), {}));
  for (const [, [label, opciones]] of Object.entries(DIV)) {
    const m = M.matchQuestion(label, items);
    assert.ok(!m || m.item.skip, label); // el elemento «A tu criterio» es skip: el campo opcional se omite
  }
});

test("el tipo de discapacidad («si aplica») se deja vacío", () => {
  assert.equal(M.matchQuestion("If applicable, please tell us what type of disability you have:", conDiv()), null);
});

// Pronombres (casillas de Lever): salen del tracker o, si no, del perfil local.
const PRONOMBRES = ["He/him", "She/her", "They/them", "Xe/xem", "Ze/hir", "Ey/em", "Hir/hir", "Fae/faer", "Hu/hu"];

test("pronombres: el tracker manda y elige una sola casilla, aunque la respuesta lleve una nota", () => {
  const items = M.withDefaults(M.parseAnswers(`### Pronouns (opcional)
He/him (el banco dice He/His; este formulario solo ofrece He/him)`), M.fixedExtras(new Date(2026, 11, 15), {}));
  const m = M.matchQuestion("Pronouns", items);
  assert.ok(m, "sin match para Pronouns");
  assert.equal(PRONOMBRES[M.pickOption(PRONOMBRES, M.answerFor(m.item, "Pronouns"))], "He/him");
});

test("pronombres: sin respuesta del tracker se usan los del perfil local; sin ninguno no se marca nada", () => {
  const conPerfil = M.withDefaults([], M.fixedExtras(new Date(2026, 11, 15), { diversity: { pronouns: "They/them" } }));
  const m = M.matchQuestion("Pronouns", conPerfil);
  assert.equal(PRONOMBRES[M.pickOption(PRONOMBRES, m.item.answer)], "They/them");
  const sin = M.withDefaults([], M.fixedExtras(new Date(2026, 11, 15), {}));
  assert.equal(M.matchQuestion("Pronouns", sin), null);
});

// ---- Detector de «postulación enviada» (Lever, Greenhouse, Ashby). Páginas reales SIN verificar. ----
const LEVER_OK = "https://jobs.lever.co/ciandt/41b478c7-0579-4750-b824-78d3469adef5/thanks";
const GRACIAS = "Thanks for applying! Application submitted. We'll be in touch.";

test("confirmación: texto y URL de «thanks» juntos son señal suficiente", () => {
  const s = M.confirmationSignals({ url: LEVER_OK, text: GRACIAS, formPresent: false, formSeen: true });
  assert.deepEqual(s.filter((x) => x.startsWith("url:")), ["url:thanks"]);
  assert.ok(s.some((x) => x.startsWith("texto:")));
  assert.ok(s.includes("sin-formulario"));
  assert.equal(M.isConfirmation(s), true);
});

test("confirmación: texto en español y sin cambio de URL (Ashby) vale si el formulario ya no está", () => {
  const s = M.confirmationSignals({ url: "https://jobs.ashbyhq.com/acme/0b1c2d3e-0000-4000-8000-123456789abc/application", text: "¡Gracias por postularte! Hemos recibido tu postulación.", formPresent: false, formSeen: true });
  assert.deepEqual(s.filter((x) => x.startsWith("url:")), []);
  assert.equal(M.isConfirmation(s), true);
});

test("confirmación: el texto solo no basta si el formulario sigue ahí y la URL no cambió", () => {
  const s = M.confirmationSignals({ url: "https://job-boards.greenhouse.io/acme/jobs/1234567", text: "Thank you for applying to Acme", formPresent: true });
  assert.ok(s.some((x) => x.startsWith("texto:")));
  assert.equal(M.isConfirmation(s), false);
});

test("confirmación: la URL sola o el formulario ausente solos no bastan", () => {
  assert.equal(M.isConfirmation(M.confirmationSignals({ url: LEVER_OK, text: "Algo distinto", formPresent: true })), false);
  assert.equal(M.isConfirmation(M.confirmationSignals({ url: "https://jobs.lever.co/acme/41b478c7-0579-4750-b824-78d3469adef5", text: "Cargando…", formPresent: false, formSeen: true })), false);
  assert.equal(M.isConfirmation(M.confirmationSignals({ url: LEVER_OK, text: "", formPresent: false, formSeen: true })), false);
});

test("confirmación: una página de descripción con frases de agradecimiento no cuenta si el formulario nunca se vio en ella", () => {
  const url = "https://jobs.lever.co/acme/41b478c7-0579-4750-b824-78d3469adef5";
  const texto = "Once your application is submitted, our team will review it. Thank you for applying early.";
  const s = M.confirmationSignals({ url, text: texto, formPresent: false, formSeen: false });
  assert.equal(M.isConfirmation(s), false);
  assert.equal(s.includes("sin-formulario"), false);
});

test("confirmación: «success» o «thanks» como nombre de empresa (primer segmento) no cuenta como señal de URL", () => {
  const s = M.confirmationSignals({ url: "https://jobs.lever.co/success/41b478c7-0579-4750-b824-78d3469adef5/apply", text: "", formPresent: true });
  assert.deepEqual(s, []);
  const g = M.confirmationSignals({ url: "https://job-boards.greenhouse.io/acme/jobs/1234567?confirmation=true", text: "", formPresent: true });
  assert.deepEqual(g, ["url:confirmation"]);
});

test("confirmación: textos de «ya existe una cuenta» o del formulario no se toman por envío", () => {
  for (const t of ["Submit application", "By submitting this application you agree", "Please upload your application", "You must complete your application"]) {
    assert.equal(M.confirmationSignals({ url: LEVER_OK, text: t, formPresent: false }).some((x) => x.startsWith("texto:")), false, t);
  }
});

const REC = { vacanteId: "7", url: "https://jobs.lever.co/ciandt/41b478c7-0579-4750-b824-78d3469adef5/apply", ts: 1_000_000 };
const PENDIENTES = [{ id: 7, empresa: "CI&T" }, { id: 8, empresa: "Otra" }];
const base = { record: REC, url: LEVER_OK, pending: PENDIENTES, now: REC.ts + 20 * 60_000 };

test("aceptar confirmación: llenado antes en la pestaña, mismo portal y empresa, vacante pendiente", () => {
  assert.deepEqual(M.acceptConfirmation(base), { ok: true, id: "7", reason: "ok" });
});

test("aceptar confirmación: rechaza sin registro de llenado, con registro viejo y otra empresa u otro portal", () => {
  assert.equal(M.acceptConfirmation({ ...base, record: null }).ok, false);
  assert.equal(M.acceptConfirmation({ ...base, now: REC.ts + 4 * 3600_000 }).reason, "registro-viejo");
  assert.equal(M.acceptConfirmation({ ...base, url: "https://jobs.lever.co/otra/41b478c7-0579-4750-b824-78d3469adef5/thanks" }).reason, "otra-empresa");
  assert.equal(M.acceptConfirmation({ ...base, url: "https://jobs.ashbyhq.com/ciandt/x/success" }).reason, "otro-portal");
});

test("aceptar confirmación: otra oferta de la misma empresa no vale, ni la raíz de la empresa", () => {
  assert.equal(M.acceptConfirmation({ ...base, url: "https://jobs.lever.co/ciandt/aaaaaaaa-0579-4750-b824-78d3469adef5/thanks" }).reason, "otra-oferta");
  assert.equal(M.acceptConfirmation({ ...base, url: "https://jobs.lever.co/ciandt/thanks" }).reason, "otra-oferta");
  const gh = { vacanteId: "7", url: "https://job-boards.greenhouse.io/acme/jobs/1234567", ts: REC.ts };
  assert.equal(M.acceptConfirmation({ ...base, record: gh, url: "https://job-boards.greenhouse.io/acme/jobs/1234567/confirmation" }).ok, true);
  assert.equal(M.acceptConfirmation({ ...base, record: gh, url: "https://job-boards.greenhouse.io/acme/jobs/9999999/confirmation" }).reason, "otra-oferta");
});

test("aceptar confirmación: la vacante tiene que seguir pendiente en el tracker (no se marca dos veces)", () => {
  assert.equal(M.acceptConfirmation({ ...base, pending: [{ id: 8 }] }).reason, "vacante-no-pendiente");
  assert.equal(M.acceptConfirmation({ ...base, pending: [] }).ok, false);
  assert.equal(M.acceptConfirmation({ ...base, record: { ...REC, vacanteId: "" } }).ok, false);
});

test("aceptar confirmación: compara el id como texto (postgres.js devuelve bigint como string)", () => {
  assert.equal(M.acceptConfirmation({ ...base, pending: [{ id: "7" }] }).ok, true);
});

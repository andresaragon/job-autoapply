/**
 * Matcher de preguntas — JobAutoApply
 *
 * Lógica pura (sin DOM) para:
 *  1. Parsear `respuestas_sugeridas` del tracker (empleo.vacantes) en pares pregunta → respuesta.
 *  2. Emparejar la etiqueta de un campo del formulario con la mejor respuesta disponible.
 *  3. Elegir la opción correcta en selects / radios de sí-no.
 *
 * Se carga en el content script (junto a content.js) y también en Node para los tests.
 */
(function (root) {
  "use strict";

  // Respuestas que nunca se rellenan automáticamente: el dato falta y Santiago debe completarlo.
  const PENDING_RE = /\[\s*completar[^\]]*\]/i;
  const SKIP_RE = /^\s*(dejar en blanco|dejar vacio|leave (it )?(blank|empty)|omitir|a tu criterio)\b/i;

  // Intenciones conocidas. Cada una se reconoce por regex sobre el texto normalizado
  // (minúsculas, sin tildes). El orden importa: la primera que coincide gana.
  const INTENTS = [
    { id: "sponsorship", re: /sponsor|h-?1b|visa status|visa sponsorship|patrocinio/ },
    { id: "local_auth", re: /(authori[sz]ed|eligible|legally|work authori[sz]ation).*(country of residence|colombia)|autorizad[oa].*(colombia|pais de residencia)/ },
    { id: "us_auth", re: /(authori[sz]ed|eligible|legally).*(work).*(united states|\busa\b|\bu\.s\.|\b(in|for) (the )?us\b)|work authori[sz]ation.*(united states|\busa\b|\bu\.s\.|in (the )?us\b)|(united states|\busa?\b|\bu\.s\.) work authori[sz]ation|autorizad[oa].*(trabajar|laborar).*(estados unidos|ee\.? ?uu)/ },
    // Sin país nombrado no hay respuesta por defecto: la contesta la persona.
    { id: "work_auth", re: /work authori[sz]ation|autorizad[oa].*(trabajar|laborar)/ },
    { id: "driver_license", re: /driver('?s)? license|licencia de conducir/ },
    { id: "relocate", re: /willing to relocate|relocation|dispuesto a reubicar/ },
    { id: "based", re: /where are you (based|located)|current location|country of residence|where do you (live|reside)|en que (pais|ciudad) (vives|resides)|ubicacion|^location$|^(location|city|country)\b/ },
    { id: "heard", re: /how did you (hear|find|learn)|where did you (hear|find)|como te enteraste|referral source|^source$/ },
    { id: "contractor", re: /independent contractor|as a contractor|contractor (basis|role|position|agreement)|\b1099\b|contratista/ },
    { id: "python_years", re: /(years|anos).*(python)|python.*(years|anos|experience)/ },
    { id: "sql_years", re: /(years|anos).*(\bsql\b|\bpl\/?sql\b|\boracle\b)|(\bsql\b|\bpl\/?sql\b|\boracle\b).*(years|anos)/ },
    // "Name of current employer" (tracker) = "Confirm the name of the company where you work" (formulario).
    { id: "employer", re: /company where you (currently )?(work|are working)|name of (the |your )?(current )?(employer|company)|current (employer|company)|empresa actual|empleador actual/ },
    { id: "consulting", re: /consult(ing|ancy)|agency/ },
    { id: "salary", re: /salary|compensation|pay expectation|expected (rate|pay)|hourly rate|rate expectation|expectativa salarial|aspiracion salarial|tarifa/ },
    // Fecha concreta de inicio (se contesta con una fecha) frente a preaviso/disponibilidad (texto libre).
    { id: "start_date", re: /start date|when can you start|when (will|can) you (be available|start)|available to (start|begin)|availability to start|earliest start|fecha de inicio/ },
    { id: "notice", re: /notice period|^availability$|disponibilidad|preaviso/ },
    // Declaraciones: solo valen si la pregunta es exactamente de ese tipo.
    { id: "relatives", re: /(relatives|acquaintances|family members|familiares|parientes).*(work|employ|trabaj)/ },
    { id: "accessibility", re: /accessib/ },
    // Autodeclaración de diversidad (siempre opcional y siempre con respuesta fija de Santiago).
    { id: "gender_identity", re: /gender identity|identidad de genero/ },
    { id: "pronouns", re: /pronouns|pronombres/ },
    { id: "lgbtq", re: /lgbt/ },
    { id: "ethnicity", re: /self-?declare|ethnic|etnic|autodeclar/ },
    { id: "disability", re: /person with disabilit|persona con discapacidad|have a disability|disability status/ },
    // Consentimiento de datos para postular (no el de publicidad).
    { id: "consent", re: /^(?!.*(marketing|newsletter|oportunidades|opportunities|redes sociales|social media|sms|whatsapp)).*((consent|consiento|concordo|acepto).*(personal data|datos personales)|(personal data|datos personales).*(consent|consiento|concordo|acepto))|^consent( terms?)?$/ },
    { id: "why_company", re: /why (do you want|are you interested|.*interested in)|why (join|work)|what (drew|attracts)|por que te interesa|por que quieres/ },
    { id: "excites", re: /what (kind of )?work excites|what excites you|que te motiva/ },
    { id: "hardest_bug", re: /hardest bug|toughest bug|most difficult (bug|problem)|tracked down/ },
    { id: "experience", re: /tell us about your experience|describe your (relevant )?experience|skills and achievements|work experience|experiencia profesional/ },
    { id: "education", re: /education|academic background|estudios|formacion/ },
    { id: "english", re: /english (level|proficiency)|nivel de ingles/ },
    { id: "cloud", re: /\b(aws|azure|gcp|google cloud|cloud)\b.*(experience|years)/ },
    { id: "linkedin", re: /linkedin/ },
    { id: "github", re: /github/ },
    { id: "cover_letter", re: /cover letter|carta de presentacion|additional information|anything else/ },
  ];

  // Respuestas que no se pueden aproximar: solo valen si la pregunta es exactamente de ese tipo.
  const LEGAL = new Set(["sponsorship", "local_auth", "us_auth", "work_auth"]);
  const STRICT = new Set([...LEGAL, "python_years", "sql_years", "relatives", "accessibility", "consent", "pronouns", "gender_identity", "lgbtq", "ethnicity", "disability"]);
  // Preguntas negadas o que dependen del país del puesto: las contesta la persona.
  const TRICKY_RE = /\b(not|without)\b|\bsin (patrocinio|visa|autorizacion)\b|\bno (estas|esta|tienes)\b/;
  const JOB_COUNTRY_RE = /country (where|in which|you are applying|you're applying)|country of (this|the) (position|role|job)|pais (donde|en el que)/;

  const STOPWORDS = new Set(
    (
      "a an the and or of to in on for with your you we us our is are be do did have has how what when where which who why " +
      "tell about please any if so this that it its at as by from me my i el la los las de del y o en con tu te que por para un una"
    ).split(" ")
  );

  function normalize(text) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[*✱?¿!¡:"“”()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function tokens(text) {
    return normalize(text)
      .split(/[^a-z0-9+#/.-]+/)
      .map((t) => t.replace(/^[./-]+|[./-]+$/g, ""))
      .filter((t) => t.length > 1 && !STOPWORDS.has(t));
  }

  function detectIntent(text) {
    const n = normalize(text);
    if (!n) return null;
    for (const intent of INTENTS) {
      if (intent.re.test(n)) return intent.id;
    }
    return null;
  }

  // Quita "(300–2000 chars)", "(50-1000)", etc. del título de la pregunta.
  function stripLimit(question) {
    return String(question).replace(/\s*\((?:[^()]*\d[^()]*)\)\s*$/, "").trim();
  }

  function parseLimit(question) {
    const m = String(question).match(/\((?:[^()]*?)(\d{2,5})\s*(?:[-–]\s*(\d{2,5}))?[^()]*\)\s*$/);
    if (!m) return null;
    return m[2] ? { min: Number(m[1]), max: Number(m[2]) } : { min: 0, max: Number(m[1]) };
  }

  /**
   * Parsea el texto de respuestas_sugeridas. Soporta dos formatos:
   *   A) "### Pregunta exacta (límite)\nRespuesta en una o varias líneas"
   *   B) "- Etiqueta: respuesta" (formato antiguo de la rutina)
   * Ignora la sección final "PENDIENTES:".
   */
  function parseAnswers(raw) {
    const text = String(raw || "").replace(/\r\n/g, "\n");
    const items = [];

    if (/^#{2,4}\s+/m.test(text)) {
      const blocks = text.split(/^#{2,4}\s+/m).slice(1);
      for (const block of blocks) {
        const lines = block.split("\n");
        const header = lines.shift().trim();
        let body = lines.join("\n");
        body = body.split(/^\s*PENDIENTES\s*:/im)[0];
        body = body.replace(/^```[a-z]*\n?|```\s*$/gim, "").trim();
        if (!header || !body) continue;
        items.push(makeItem(stripLimit(header), body, parseLimit(header)));
      }
      return items;
    }

    for (const line of text.split("\n")) {
      const m = line.match(/^\s*[-*]\s*([^:]{2,80}):\s*(.+)$/);
      if (m) items.push(makeItem(m[1].trim(), m[2].trim(), null));
    }
    return items;
  }

  function makeItem(question, answer, limit) {
    return {
      question,
      answer,
      limit,
      intent: detectIntent(question),
      pending: PENDING_RE.test(answer),
      // "Dejar en blanco: …" es una instrucción: el campo opcional se omite sin marcarlo.
      skip: SKIP_RE.test(answer),
      tokens: tokens(question),
    };
  }

  function overlapScore(a, b) {
    if (!a.length || !b.length) return 0;
    const setB = new Set(b);
    let hits = 0;
    for (const t of new Set(a)) if (setB.has(t)) hits++;
    return hits / Math.min(new Set(a).size, setB.size);
  }

  /**
   * Devuelve { item, score, reason } con la mejor respuesta para una etiqueta de campo, o null.
   * Reglas: misma intención (score 1) o solapamiento de palabras ≥ 0.6.
   */
  function matchQuestion(label, items) {
    const labelIntent = detectIntent(label);
    const labelTokens = tokens(label);
    let best = null;
    const plain = normalize(label);
    if (LEGAL.has(labelIntent) && (TRICKY_RE.test(plain) || (labelIntent !== "sponsorship" && JOB_COUNTRY_RE.test(plain)))) return null;
    // "Años con X": sin intención conocida, solo vale una pregunta del tracker idéntica.
    const minOverlap = /\b(years|anos)\b/.test(plain) ? 1 : 0.6;

    for (const item of items) {
      let score = 0;
      let reason = "";
      if (labelIntent && item.intent === labelIntent) {
        score = 1;
        reason = `intent:${labelIntent}`;
      } else if (!STRICT.has(item.intent) && !STRICT.has(labelIntent)) {
        // Además del título, la intención puede venir del cuerpo en el formato "- Etiqueta: …".
        const overlap = overlapScore(labelTokens, item.tokens);
        if (overlap >= minOverlap) {
          score = 0.6 + overlap * 0.3;
          reason = `overlap:${overlap.toFixed(2)}`;
        }
      }
      if (score > 0 && (!best || score > best.score)) best = { item, score, reason };
    }
    return best;
  }

  /**
   * Para selects / radios: deduce "sí" o "no" a partir del texto de la respuesta.
   * Solo devuelve algo cuando la respuesta empieza claramente por sí/no.
   */
  function yesNoFromAnswer(answer) {
    const n = normalize(answer);
    if (/^(no)\b/.test(n)) return "no";
    if (/^(yes|si)\b/.test(n)) return "yes";
    return null;
  }

  function pickOption(optionTexts, answer) {
    const yn = yesNoFromAnswer(answer);
    const norm = optionTexts.map(normalize);
    if (yn) {
      // "No, I will require sponsorship" afirma algo más que "no": solo vale el Sí o No a secas.
      const re = yn === "yes" ? /^(yes|si)\.?$/ : /^no\.?$/;
      const hits = norm.map((o, i) => (re.test(o) ? i : -1)).filter((i) => i >= 0);
      if (hits.length) return hits.length === 1 ? hits[0] : -1;
    }
    // Coincidencia exacta o la opción contenida al inicio de la respuesta (p. ej. "Colombia").
    const na = normalize(answer);
    const exact = norm.findIndex((o) => o && (o === na || na.startsWith(o + " ") || na.startsWith(o + ",")));
    if (exact >= 0) return exact;
    // Opciones largas ("Advanced. Example: …") frente a una respuesta corta con nota entre paréntesis:
    // vale la opción que empieza por la respuesta (sin la nota), si es una sola.
    const head = normalize(String(answer).replace(/\([^)]*\)/g, " "));
    if (head.length < 3) return -1;
    const starts = norm
      .map((o, i) => (o.startsWith(head) && !/[a-z0-9]/.test(o.charAt(head.length) || "") ? i : -1))
      .filter((i) => i >= 0);
    return starts.length === 1 ? starts[0] : -1;
  }

  /**
   * Para listas de países o ciudades: la única opción de Colombia o, si hay varias, la de su ciudad.
   */
  // Nombre oficial con el que algunos portales listan la ciudad.
  const CITY_ALIASES = { cali: ["santiago de cali"] };

  /** Nombres con los que se puede buscar o reconocer su ciudad: el del perfil y los alias. */
  function cityNames(location) {
    const city = normalize(String(location || "").split(",")[0]);
    return city ? [city, ...(CITY_ALIASES[city] || [])] : [];
  }

  function pickPlace(optionTexts, location) {
    const parts = String(location || "").split(",").map((p) => normalize(p).trim());
    const city = parts[0];
    const country = parts.length > 1 ? parts[parts.length - 1] : "";
    if (!city) return -1;
    const norm = optionTexts.map(normalize);
    // Vale su ciudad en Colombia (Lever abrevia "COL") o la opción que es solo el país.
    const inColombia = /(^|[^a-z])colombia([^a-z]|$)|,\s*col$/;
    const names = cityNames(location).map((n) => n.replace(/[^a-z ]/g, ""));
    const isCity = new RegExp(`^(${names.join("|")})([^a-z]|$)`);
    const inCity = norm.findIndex((o) => isCity.test(o) && inColombia.test(o));
    if (inCity >= 0) return inCity;
    return norm.findIndex((o) => new RegExp(`^${country || "colombia"}(\\s*\\+\\s*\\d+)?$`).test(o));
  }

  /**
   * Respuestas base de filtro (del banco de respuestas del proyecto). Solo se usan cuando
   * la vacante del tracker no trae su propia respuesta para esa intención, y solo con vacantes
   * del tracker, que ya pasaron la validación de elegibilidad (remoto desde Colombia/LATAM).
   */
  const DEFAULT_ANSWERS = [
    ["Where are you based?", "Cali, Colombia (UTC-5)."],
    ["Are you legally authorized to work in the United States?", "No. I'm based in Colombia and would work remotely from Colombia."],
    ["Are you legally authorized to work in Colombia?", "Yes. I am legally authorized to work in Colombia."],
    // Driver license and relocation are intentionally omitted: confirm them per application.
    ["Will you require visa sponsorship?", "No. I'm applying to work remotely from Colombia, so I wouldn't need a US work visa for this role."],
    [
      "How many years of experience do you have working with Python?",
      "I don't have professional Python experience yet; I've used it in personal projects (a text-to-SQL RAG system with local LLMs, data work with Pandas/NumPy). My professional experience is 5+ years in SQL and PL/SQL/Oracle.",
    ],
    ["How many years of experience do you have with SQL?", "5+ years, professionally (SQL, PL/SQL, Oracle)."],
    ["What is the name of your current employer?", "Open Intelligence"],
    ["Are you comfortable working as an independent contractor?", "Yes. I'm open to working as an independent contractor, paid in USD."],
  ].map(([q, a]) => makeItem(q, a, null));

  // "How did you hear about us?" según la fuente del tracker (empleo.vacantes.fuente).
  const SOURCE_LABELS = {
    linkedin: "LinkedIn",
    indeed: "Indeed",
    getonboard: "Get on Board",
    himalayas: "Himalayas",
    torre: "Torre",
    jobgether: "Jobgether",
    themuse: "The Muse",
    remotive: "Remotive",
    weworkremotely: "We Work Remotely",
  };

  function sourceLabel(fuente) {
    const key = String(fuente || "").toLowerCase().replace(/[^a-z]/g, "");
    if (!key) return "";
    return SOURCE_LABELS[key] || "Online job board";
  }

  /**
   * `extras` son respuestas del perfil ([pregunta, respuesta]). Reemplazan a la respuesta del
   * tracker con su misma intención solo si esa está pendiente ([COMPLETAR]) o no existe.
   */
  function withDefaults(items, extras = []) {
    let result = items.slice();
    for (const [q, a, alt] of extras) {
      if (!a) continue;
      const extra = makeItem(q, a, null);
      if (alt) extra.alt = alt;
      if (!extra.intent || extra.pending) continue;
      if (result.some((i) => i.intent === extra.intent && !i.pending && !i.skip)) continue;
      result = result.filter((i) => i.intent !== extra.intent).concat(extra);
    }
    const have = new Set(result.map((i) => i.intent).filter(Boolean));
    return result.concat(DEFAULT_ANSWERS.filter((d) => !have.has(d.intent)));
  }

  // Fecha de hoy + 1 mes (preaviso de Santiago) como DD/MM/AAAA; el día se ajusta al fin de mes.
  function startDate(now) {
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const lastDay = new Date(y, m + 1, 0).getDate();
    const d = new Date(y, m, Math.min(now.getDate(), lastDay));
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  }

  // Respuestas que no cambian de una vacante a otra y que el tracker deja como [COMPLETAR].
  // Decididas por Santiago (2026-12-15). Salario: 3.900 USD; en COP ≈ 3.494 COP/USD (15-dic-2026), redondeado.
  // `profile.diversity` (género, LGBTQIAP+, etnia, discapacidad) vive solo en el almacenamiento local de la
  // extensión: son datos sensibles y este repo es público, así que no hay valores por defecto aquí.
  function fixedExtras(now = new Date(), profile = null) {
    const d = (profile && profile.diversity) || {};
    return [
      ["What is your salary expectation?", "USD 3,900/month", { cop: "COP 13,600,000/month" }],
      ["Availability start date", startDate(now)],
      ["Do you have relatives or acquaintances working at the company?", "No"],
      ["Do you require any type of accessibility?", "I do not require any accessibility"],
      ["What are your pronouns?", d.pronouns],
      ["Would you like to tell us your gender identity?", d.gender],
      ["Are you part of the LGBTQIAP+ community?", d.lgbtq],
      ["How would you self-declare your ethnic background?", d.ethnicity],
      ["Are you a person with disabilities?", d.disability],
    ].map(([q, a, alt]) => (a ? [q, String(a).trim(), alt] : [q, "", alt]));
  }

  // Respuesta a poner en un campo concreto: el salario cambia de moneda según lo que pida la etiqueta.
  function answerFor(item, label) {
    if (item.alt && item.alt.cop && /\bcop\b|peso|colombian/.test(normalize(label))) return item.alt.cop;
    return item.answer;
  }

  // Casilla o desplegable que pide aceptar el tratamiento de los datos personales para esta postulación.
  // Nunca el de publicidad: ofertas futuras, redes sociales, teléfono, boletines.
  const DATA_RE = /personal data|datos personales|datos pessoais|personal information|privacy|privacidad|tratamiento de datos/;
  const AGREE_RE = /consent|consiento|concordo|autorizo|acepto|accept|agree|acknowledge|declare/;
  const PROMO_RE = /marketing|newsletter|promo|oportunidades|opportunities|redes sociales|social media|\bsms\b|whatsapp|enviar informacion|send (me )?(information|updates|emails?)|contact me|future (job|roles|positions)/;
  function isDataConsent(label) {
    const n = normalize(label);
    return DATA_RE.test(n) && AGREE_RE.test(n) && !PROMO_RE.test(n);
  }

  function slug(text) {
    return normalize(String(text || "").replace(/\(.*?\)/g, "")).replace(/[^a-z0-9]+/g, "");
  }

  function urlKey(url) {
    try {
      const u = new URL(url);
      const path = u.pathname.replace(/\/(apply|application|applications\/new)\/?$/, "").replace(/\/+$/, "");
      return (u.hostname.replace(/^www\./, "") + path).toLowerCase();
    } catch {
      return "";
    }
  }

  /**
   * Busca qué vacante del tracker corresponde a la pestaña abierta. Devuelve { vacante, reason } o null.
   * Orden: URL exacta (url o enlaces en notas) → id numérico del ATS → slug de la empresa en la ruta del ATS.
   */
  function matchVacante(tabUrl, vacantes) {
    const tabKey = urlKey(tabUrl);
    if (!tabKey) return null;
    const linksOf = (v) => [v.url].concat((String(v.notas || "").match(/https?:\/\/[^\s|)"']+/g) || []).map((l) => l.replace(/[.,;:]+$/, "")));

    for (const v of vacantes) {
      if (linksOf(v).some((l) => { const k = urlKey(l); return k && (tabKey === k || tabKey.startsWith(k + "/")); })) {
        return { vacante: v, reason: "url" };
      }
    }
    const ids = (tabUrl.match(/\d{6,}/g) || []);
    for (const v of vacantes) {
      const hay = linksOf(v).join(" ") + " " + (v.fuente_job_id || "");
      if (ids.some((id) => hay.includes(id))) return { vacante: v, reason: "job-id" };
    }
    let path = "";
    try { path = new URL(tabUrl).pathname.toLowerCase(); } catch { /* url inválida */ }
    const segments = path.split("/").filter(Boolean).map((s) => s.replace(/[^a-z0-9]/g, ""));
    for (const v of vacantes) {
      const s = slug(v.empresa);
      if (s.length >= 4 && segments.includes(s)) return { vacante: v, reason: "empresa" };
    }
    return null;
  }

  // Identidad de una oferta: portal, empresa e identificador. null si la URL no es de una oferta concreta.
  function jobKey(url) {
    let u;
    try { u = new URL(url); } catch { return null; }
    const [company, a, b] = u.pathname.toLowerCase().split("/").filter(Boolean);
    const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
    if (/^(job-)?boards(\.eu)?\.greenhouse\.io$/.test(u.hostname)) return a === "jobs" && /^\d+$/.test(b) ? `gh/${company}/${b}` : null;
    if (/^jobs(\.eu)?\.lever\.co$/.test(u.hostname)) return uuid.test(a) ? `lever/${company}/${a}` : null;
    if (u.hostname === "jobs.ashbyhq.com") return uuid.test(a) ? `ashby/${company}/${a}` : null;
    return null;
  }

  // Para entregar datos sin clic: la oferta abierta tiene que ser la del tracker, no una parecida.
  function matchExact(tabUrl, vacantes) {
    const key = jobKey(tabUrl);
    if (!key) return null;
    return vacantes.find((v) => [v.url]
      .concat(String(v.notas || "").match(/https?:\/\/[^\s|)"']+/g) || [])
      .some((link) => jobKey(String(link).replace(/[.,;:]+$/, "")) === key)) || null;
  }

  // ---- Detector de «postulación enviada» (Lever, Greenhouse, Ashby) ----
  // Las páginas reales de confirmación NO están verificadas: las señales son una hipótesis razonable y
  // cada disparo (o disparo a medias) se registra en la consola para confirmarlas en la primera postulación.
  const THANKS_URL_TOKENS = new Set(["thanks", "thank-you", "thankyou", "confirmation", "confirmed", "success", "submitted", "gracias", "application-submitted", "application-confirmation"]);
  // Se aplican sobre texto ya normalizado (minúsculas, sin acentos). «Submit application» o
  // «By submitting this application» no coinciden: piden el verbo ya cumplido.
  const THANKS_TEXT = [
    ["thank-you-for-applying", /\bthank(?:s| you) for applying\b/],
    ["application-submitted", /\b(?:your )?application (?:has been |was |is )?(?:successfully )?(?:submitted|received|sent)\b/],
    ["received-your-application", /\bwe(?:'ve| have) received your application\b/],
    ["gracias-por-postular", /\bgracias por (?:postular|aplicar|tu postulacion|tu solicitud)/],
    ["postulacion-enviada", /\b(?:postulacion|solicitud) (?:ha sido |fue )?(?:enviada|recibida)\b/],
    ["hemos-recibido", /\bhemos recibido tu (?:postulacion|solicitud)\b/]
  ];
  const CONFIRMATION_MAX_AGE_MS = 3 * 3600_000;

  // formSeen: el formulario estuvo visible antes en esta misma carga de página (Ashby cambia de pantalla sin recargar).
  // Sin eso, «no hay formulario» es lo normal en una página de descripción y no prueba nada.
  function confirmationSignals({ url, text, formPresent, formSeen }) {
    const signals = [];
    let u = null;
    try { u = new URL(url); } catch { /* sin señales de URL */ }
    if (u) {
      // El primer segmento es la empresa («success» o «thanks» podrían serlo): no cuenta.
      const parts = u.pathname.toLowerCase().split("/").filter(Boolean).slice(1);
      const query = (u.search + "&" + u.hash).toLowerCase().split(/[?#&=/]+/).filter(Boolean);
      const hit = parts.concat(query).find((t) => THANKS_URL_TOKENS.has(t));
      if (hit) signals.push("url:" + hit);
    }
    const n = normalize(text);
    const found = THANKS_TEXT.find(([, re]) => re.test(n));
    if (found) signals.push("texto:" + found[0]);
    if (!formPresent && formSeen) signals.push("sin-formulario");
    return signals;
  }

  // El texto de agradecimiento hace falta siempre; solo no basta: lo respalda la URL o que el formulario ya no esté.
  function isConfirmation(signals) {
    return signals.some((x) => x.startsWith("texto:")) && signals.some((x) => x.startsWith("url:") || x === "sin-formulario");
  }

  // Decide en el background si una confirmación detectada en una pestaña vale para marcar la vacante:
  // se llenó antes en esa pestaña (record), es el mismo portal y empresa, y sigue pendiente en el tracker.
  function acceptConfirmation({ record, url, pending, now }) {
    if (!record || !record.vacanteId) return { ok: false, reason: "sin-registro" };
    if (!(now - record.ts <= CONFIRMATION_MAX_AGE_MS)) return { ok: false, reason: "registro-viejo" };
    let a, b;
    try { a = new URL(record.url); b = new URL(url); } catch { return { ok: false, reason: "url-invalida" }; }
    if (a.hostname !== b.hostname) return { ok: false, reason: "otro-portal" };
    const segs = (x) => x.pathname.toLowerCase().split("/").filter(Boolean);
    const sa = segs(a), sb = segs(b);
    if (!sa[0] || sa[0] !== sb[0]) return { ok: false, reason: "otra-empresa" };
    // Misma oferta: la ruta de la confirmación cuelga de la ruta donde se llenó (sin su /apply final).
    while (/^(apply|application|applications)$/.test(sa[sa.length - 1] || "")) sa.pop();
    if (sa.length < 2 || !sa.every((seg, i) => sb[i] === seg)) return { ok: false, reason: "otra-oferta" };
    const id = String(record.vacanteId);
    if (!(pending || []).some((v) => String(v.id) === id)) return { ok: false, reason: "vacante-no-pendiente" };
    return { ok: true, id, reason: "ok" };
  }

  const api = { confirmationSignals, isConfirmation, acceptConfirmation, isDataConsent, fixedExtras, answerFor, matchExact, pickPlace, cityNames, matchVacante, urlKey, withDefaults, sourceLabel, DEFAULT_ANSWERS, normalize, tokens, detectIntent, parseAnswers, matchQuestion, pickOption, yesNoFromAnswer, parseLimit, stripLimit, PENDING_RE };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.JobAutoApplyMatcher = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

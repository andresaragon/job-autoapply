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
  const SKIP_RE = /^\s*(no aplica[,.;:]? )?(dejar en blanco|dejar vacio|leave (it )?(blank|empty)|omitir|a tu criterio)\b/i;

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
    { id: "university", re: /(which|what) university|university.*(graduate|attend)|universidad/ },
    { id: "gpa", re: /\bgpa\b|grade point|promedio (academico|acumulado)/ },
    { id: "bachelor", re: /(do you (have|hold)|tienes|cuentas con).*(bachelor|titulo universitario|pregrado)/ },
    { id: "based", re: /(country|city).*(do you (currently )?(reside|live)|are you (based|located))|where are you (based|located)|current location|country of residence|where do you (live|reside)|en que (pais|ciudad) (vives|resides)|ubicacion|^location$|^(location|city|country)\b/ },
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
    { id: "english", re: /english (level|proficiency)|(level|proficiency) (of|in) english|nivel de ingles/ },
    { id: "cloud", re: /\b(aws|azure|gcp|google cloud|cloud)\b.*(experience|years)/ },
    { id: "linkedin", re: /linkedin/ },
    { id: "github", re: /github/ },
    { id: "cover_letter", re: /cover letter|carta de presentacion|additional information|anything else/ },
  ];

  // Respuestas que no se pueden aproximar: solo valen si la pregunta es exactamente de ese tipo.
  const LEGAL = new Set(["sponsorship", "local_auth", "us_auth", "work_auth"]);
  const STRICT = new Set([...LEGAL, "python_years", "sql_years", "english", "gpa", "bachelor", "university", "relatives", "accessibility", "consent", "pronouns", "gender_identity", "lgbtq", "ethnicity", "disability"]);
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

  // Verificación humana, automatización y declaraciones: las contesta la persona, diga lo que diga el tracker.
  const MANUAL_RE = /captcha|are you (a )?(human|robot)|human verification|verificacion humana|eres (un )?(humano|robot)|automated (script|tool|program|means|software)|\bbots?\b|\bi (hereby )?(certify|attest|affirm)\b|\b(certifico|juro)\b|\bdeclara(tion|cion)\b|certification that|(\bi (hereby )?declare|\bdeclaro)[^.]{0,60}(information|informacion|true|accurate|correct|verdad|veridic)|(information|informacion|answers|respuestas)[^.]{0,60}(\btrue\b|accurate|correct|veridic|verdader)|real (person|human)|robot|automated agent|truthful|(\bai\b|automation|automated|artificial intelligence).*(application|apply|this form)|(application|this form).*(\bai\b|automated|automation)|complete[d]? (this|the) (application|form) (yourself|personally|by yourself)|chatgpt|\bllm\b|generated by|did a script|personally (filled|completed)|\bconfirm\b.*\b(correct|accurate|true)\b/;
  function isManual(label) {
    return MANUAL_RE.test(normalize(label));
  }

  // Quita los sufijos que describen el control: "(required, dropdown)".
  const SUFFIX_RE = /\((?:[^()]*\b(?:required|optional|dropdown|obligatorio|opcional|desplegable|text|texto|number|numero|date|fecha|checkbox|radio)\b[^()]*)\)/gi;
  function cleanLabel(text) {
    return String(text || "").replace(SUFFIX_RE, " ").replace(/[*✱]/g, " ").replace(/\s+/g, " ").trim();
  }

  // "First Name / Last Name / Email": el tracker agrupa datos que salen del perfil; no es una pregunta.
  const CONTACT_RE = /^(first name|last name|full name|name|e-?mail( address)?|phone( number)?|linkedin( profile| url)?|github|location|city|country|nombre( completo)?|apellidos?|correo|telefono|celular)$/;
  function isGroupedHeader(header) {
    const parts = String(header).split(/\s+\/\s+/);
    return parts.length > 1 && parts.every((p) => CONTACT_RE.test(normalize(cleanLabel(p))));
  }

  // Líneas y marcas que son instrucciones para quien llena, no parte de la respuesta.
  const NOTE_LINE_RE = /^\s*(?:⚠|(?:si (?:el|la|te|solo|no|hay|es|piden|pide|aparece|lo)|ojo|nota:|note:|importante|en caso|escribe|elige|selecciona|marca|pon|usa|adjunta|sube|deja|puedes|este campo|este formulario|confirma|revisa|verifica|ajusta|cambia|menciona|aclara|agrega|añade|responde|contesta|recuerda|indica|no escribas|no pongas)(?![a-záéíóúñ])|if (?:the )?(?:field|form|dropdown|option)\b|(?:choose|select|pick|enter|type|use|write) (?:the |this )?["“0-9])/i;
  const NOTE_ANY_RE = /(?:^|[^a-záéíóúñ])(?:escribe|elige|selecciona|adjunta|ojo:|nota:|note:|importante:|confirmar antes)|\bif the (?:field|form|dropdown)\b|\bsi (?:el|la) (?:campo|formulario|desplegable|lista|opci[oó]n|pregunta)\b|\ben el (?:campo|desplegable|formulario)\b|\[|\]|<-|→/i;
  // Marcas de trabajo pendiente que no pueden ir en ningún campo.
  const TODO_RE = /\b(verificar|confirmar|revisar|consultar|preguntar(?:le)?|puedes|usar|respuesta:|pendiente|este (?:campo|formulario)|opcional|dejar)(?![a-záéíóúñ])|\bTODO\b/i;
  // Avisos de que el valor no está cerrado: valen en cualquier parte de la respuesta.
  const UNSURE_RE = /\b(verificar|confirmar|revisar|consultar|preguntar(le)?|pendiente|por definir|no se(?![a-z])|no bajar|negociable|no mencionar|check with|tbd|solo si|only if)\b|[-–(]\s*ask\b/;
  const QUOTED_RE = /^\s*(?:elige|selecciona|marca|escribe|pon|choose|select|pick|enter|type)\b[^"“«\n]{0,30}["“«]([^"”»\n]+)["”»]([\s\S]*)$/i;

  /** Separa el valor de las notas. `doubt` = no se sabe qué escribir: el campo queda vacío y en naranja. */
  function extractAnswer(raw) {
    const text = String(raw || "").trim();
    const level = (text.match(/\b[ABC][12]\b/i) || [""])[0].toUpperCase();
    const doubt = { value: "", doubt: true, level };
    const plain = normalize(text);
    if (UNSURE_RE.test(plain) && !(/\bno se /.test(plain) && plain.length > 80)) return doubt;
    const quoted = text.match(QUOTED_RE);
    if (quoted) {
      const rest = quoted[2];
      if (/["“«]|\bsi no\b|de lo contrario|otherwise|o bien/i.test(rest)) return doubt;
      return { value: quoted[1].trim(), doubt: false, level };
    }
    const lines = text.split("\n");
    const cut = lines.findIndex((l) => NOTE_LINE_RE.test(l));
    let value = (cut < 0 ? lines : lines.slice(0, cut)).join("\n").trim();
    // Solo se corta una nota que sigue a un valor corto de una línea: un texto largo no se recorta.
    if (cut >= 0 && (value.length > 80 || value.includes("\n"))) return doubt;
    // El banco guarda algunas respuestas en los dos idiomas: los formularios van en inglés.
    value = value.replace(/^s[ií] \((yes)\)\.?$/i, "Yes").replace(/^(\d+) semanas? \((\1 weeks?)\)\.?$/i, "$2");
    const short = value.length <= 80 && !value.includes("\n");
    // Una respuesta corta no lleva aclaraciones entre paréntesis (un prefijo telefónico no es una aclaración).
    if (short && /\s\((?![\d\s+-]+\))[^()]*\)/.test(value)) {
      value = value.replace(/\s+\((?![\d\s+-]+\))[^()]*\)/g, "").replace(/\.$/, "").trim();
    }
    if (!value || NOTE_ANY_RE.test(value) || (short && TODO_RE.test(value))) return doubt;
    return { value, doubt: false, level };
  }

  /** La carta se escribe entera o no se escribe. */
  function cleanLetter(text) {
    const t = String(text || "").trim();
    return /\[|\b(ojo|nota|pendiente):|\bTODO\b|si el (campo|formulario)/i.test(t) ? "" : t;
  }

  // Coincidencia por palabras completas: "city" no está en "Ethnicity".
  const words = (t) => normalize(String(t || "").replace(/linkedin/gi, "linkedin").replace(/github/gi, "github").replace(/([a-z])([A-Z])/g, "$1 $2")).split(/[^a-z0-9]+/).filter(Boolean);
  function keywordMatches(keyword, { label = "", attrs = [] }) {
    const kw = words(keyword).join(" ");
    if (!kw) return false;
    const has = (list) => ` ${list.join(" ")} `.includes(` ${kw} `) || list.join("") === kw.replace(/ /g, "");
    const lab = words(cleanLabel(label));
    const all = [lab.join(" "), ...attrs.map((a) => words(a).join(" "))].join(" ");
    if (kw === "address" && /\b(e ?mail|correo)\b/.test(all)) return false;
    if (/^(first name|primer nombre|nombre|given name|last name|apellidos?|surname|family name)$/.test(kw) && /\b(completo|full)\b/.test(all)) return false;
    // Datos de terceros o de otra cosa: no son los suyos.
    if (/\b(emergency|reference|referee|manager|supervisor|birth|citizenship|nationality|company|employer|street|university|school|emergencia|referencia|nacimiento|empresa)\b/.test(all)) return false;
    // Una palabra suelta solo vale en una etiqueta corta: en una pregunta larga no identifica el campo.
    // Una etiqueta larga de LinkedIn, GitHub o teléfono solo vale si pide el dato, no si lo menciona.
    const asksFor = /^(linkedin|github|phone)$/.test(kw) && /\b(profile|url|link|number|username)\b/.test(lab.join(" ")) && !/^(have|do|did|does|how|is|are) /.test(lab.join(" "));
    const limit = /^(nombres?|apellidos?)$/.test(kw) ? 2 : asksFor ? 9 : 4;
    const labelOk = lab.length && (kw.includes(" ") || lab.length <= limit);
    if (kw === "nombre" && lab.join(" ") === "nombres") return true;
    return (labelOk && has(lab)) || attrs.some((a) => words(a).length <= limit + 2 && has(words(a)));
  }

  /** Nombre y apellido. Con tres o más de cuatro palabras no se adivina dónde se parten. */
  function splitName(profile) {
    const full = String(profile?.fullName || "").trim().replace(/\s+/g, " ");
    let firstName = String(profile?.firstName || "").trim();
    let lastName = String(profile?.lastName || "").trim();
    if (!firstName && lastName && full.endsWith(" " + lastName)) firstName = full.slice(0, -lastName.length - 1);
    if (!lastName && firstName && full.startsWith(firstName + " ")) lastName = full.slice(firstName.length + 1);
    if (firstName || lastName) return { firstName, lastName };
    const p = full.split(" ").filter(Boolean);
    if (p.some((w) => /^(de|del|la|las|los|y|van|von)$/i.test(w))) return { firstName: "", lastName: "" };
    if (p.length === 2) return { firstName: p[0], lastName: p[1] };
    if (p.length === 4) return { firstName: `${p[0]} ${p[1]}`, lastName: `${p[2]} ${p[3]}` };
    return { firstName: p.length === 1 ? p[0] : "", lastName: "" };
  }

  // Materia de una pregunta de años ("data engineering or software engineering"). null = no comparable.
  // Lo único que puede acompañar a la materia tras una coma o "including" sin cambiar la pregunta.
  const TAIL_GENERIC = new Set("including with a focus on hands-on ownership of production data pipelines pipeline and operational workflows professional experience in the your relevant full time incluyendo".split(" "));
  const YEARS_GENERIC = new Set("how many much years year of experience professional do does you have has had hands-on relevant total work working worked with in on using as or and the a an your anos de experiencia cuantos cuantas tienes con en o y".split(" "));
  function yearsSubject(label) {
    const n = normalize(label);
    if (!/\b(years|anos)\b/.test(n)) return null;
    const [head, ...tail] = n.split(/(?:,| including | with a focus | incluyendo )/);
    const split = (t) => t.split(/[^a-z0-9+#/-]+/).filter(Boolean);
    if (split(tail.join(" ")).some((w) => !TAIL_GENERIC.has(w))) return null;
    const subject = split(head).flatMap((w) => (w === "pl/sql" ? [w] : w.split("/"))).filter((w) => !YEARS_GENERIC.has(w));
    return [...new Set(subject)].sort();
  }

  // Estudios: solo el pregrado, y solo en computación.
  function otherStudies(label, intent) {
    const n = normalize(label);
    if (/master|\bph\.?d|doctora|\bmba\b|\bmsc\b|\bm\.s\b|\bgraduate (gpa|school|degree|program|studies)|high school|secundaria|bachillerato|posgrado|maestria/.test(n)) return true;
    if (intent === "gpa") return /out of|scale|escala|\/ ?\d/.test(n);
    if (intent !== "bachelor") return false;
    return /institution|accredited|\bfrom\b/.test(n) || (/ in /.test(n) && !/computer|software|informatic|sistemas|computacion/.test(n));
  }

  // Lugar o fecha de otra cosa: nacimiento, ciudadanía, estudios, empleos anteriores, prefijos.
  const FOREIGN_RE = /\b(birth|citizenship|nationality|graduated|employer|employment|job|last|previous|education|university|internship|code|nacimiento|nacionalidad|anterior)\b/;
  function isForeign(label) {
    const n = normalize(label);
    return FOREIGN_RE.test(n) && /\b(city|country|location|start date|date|ciudad|pais|fecha)\b/.test(n);
  }

  function detectIntent(text) {
    const n = normalize(text);
    if (!n) return null;
    for (const intent of INTENTS) {
      if (intent.id === "start_date" && /\b(last|previous|current|education|employment|job|program|anterior)\b/.test(n)) continue;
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
        if (!header || !body || isGroupedHeader(header)) continue;
        const question = cleanLabel(header);
        items.push(makeItem(stripLimit(question), body, parseLimit(question)));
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
    const extracted = extractAnswer(answer);
    return {
      value: extracted.value,
      doubt: extracted.doubt,
      level: extracted.level,
      question,
      answer,
      limit,
      // Un dato de otra cosa (lugar de nacimiento) no ocupa la intención del suyo.
      intent: ["based", "start_date"].includes(detectIntent(question)) && isForeign(question) ? null : detectIntent(question),
      pending: PENDING_RE.test(answer),
      // "Dejar en blanco: …" es una instrucción: el campo opcional se omite sin marcarlo.
      skip: SKIP_RE.test(normalize(answer)),
      // "A tu criterio" no decide nada: la fuente siguiente (perfil) puede contestar.
      defer: /^\s*a tu criterio\b/i.test(answer),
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
  function matchQuestion(rawLabel, items) {
    const label = cleanLabel(rawLabel);
    if (isManual(label)) return null;
    let labelIntent = detectIntent(label);
    const labelTokens = tokens(label);
    let best = null;
    const plain = normalize(label);
    if (LEGAL.has(labelIntent) && (TRICKY_RE.test(plain) || (labelIntent !== "sponsorship" && JOB_COUNTRY_RE.test(plain)))) return null;
    const subject = yearsSubject(label);
    const isYears = /\b(years|anos)\b/.test(plain);
    const studies = ["gpa", "bachelor", "university"].includes(labelIntent);
    if (studies && otherStudies(label, labelIntent)) return null;
    if (!studies && isForeign(label)) return null;
    const rivals = [];

    for (const item of items) {
      // La respuesta del tracker o del banco también tiene que ser de lo mismo que se pregunta.
      // La escala que anota el banco no lo convierte en otro estudio; la del formulario sí se comprueba arriba.
      if (studies && item.intent === labelIntent && otherStudies(item.question.replace(/\(scale[^)]*\)/i, ""), labelIntent)) continue;
      if (labelIntent === "salary" && /\b(current|last|previous|actual|anterior)\b/.test(normalize(item.question))) continue;
      if (!studies && isForeign(item.question)) continue;
      let score = 0;
      let reason = "";
      if (isYears) {
        // Años: la materia tiene que ser exactamente la misma.
        const other = yearsSubject(item.question);
        if (subject && other && !LEGAL.has(labelIntent) && subject.join() === other.join()) {
          score = item.intent && item.intent === labelIntent ? 1 : 0.9;
          reason = "years";
        }
      } else if (labelIntent && item.intent === labelIntent) {
        score = 1;
        reason = `intent:${labelIntent}`;
      } else if (!item.bank && !STRICT.has(item.intent) && !STRICT.has(labelIntent) && !["based", "start_date"].includes(item.intent)) {
        const overlap = overlapScore(labelTokens, item.tokens);
        if (overlap >= 0.6) {
          score = 0.6 + overlap * 0.3;
          reason = `overlap:${overlap.toFixed(2)}`;
        }
      }
      // Del banco, sin intención conocida solo vale la misma pregunta.
      if (!score && item.bank && !isYears && normalize(item.question) === plain) {
        score = 0.95;
        reason = "banco";
      }
      if (score > 0 && normalize(item.question) === plain) score = 2;
      if (score === 1) rivals.push(item);
      if (score > 0 && (!best || score > best.score)) best = { item, score, reason };
    }
    // Misma intención con respuestas distintas y ninguna pregunta idéntica: no se adivina cuál.
    if (best?.score === 1 && new Set(rivals.map((i) => normalize(i.value))).size > 1) return null;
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

  function pickOption(optionTexts, answer, item) {
    if (item && (item.pending || item.doubt)) return -1;
    const norm0 = optionTexts.map(normalize);
    if (item?.intent === "english") {
      // Su nivel es B2: en una escala del marco europeo no vale otra, aunque diga "Advanced".
      const codes = norm0.map((o) => o.match(/\b[abc][12]\b/g) || []);
      if (codes.some((c) => c.length)) {
        const withB2 = codes.map((c, i) => (c.includes("b2") ? i : -1)).filter((i) => i >= 0);
        const onlyB2 = withB2.filter((i) => codes[i].length === 1);
        const hits = onlyB2.length ? onlyB2 : withB2;
        return hits.length === 1 ? hits[0] : -1;
      }
      const direct = pickOption(optionTexts, answer);
      return direct >= 0 || !/b2/i.test(`${item.level} ${answer}`) ? direct : norm0.findIndex((o) => /^upper[ -]intermediate\b/.test(o));
    }
    if (item?.intent === "gpa" && /^\d(\.\d+)?$/.test(String(answer).trim())) {
      const n = Number(answer);
      const hits = norm0.map((o, i) => {
        const m = o.match(/^(\d(?:\.\d+)?)\s*-\s*(\d(?:\.\d+)?)$/);
        return (m && n >= Number(m[1]) && n <= Number(m[2])) || Number(o) === n ? i : -1;
      }).filter((i) => i >= 0);
      return hits.length === 1 ? hits[0] : -1;
    }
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
    ["Are you legally authorized to work in Colombia?", "Yes"],
    // Driver license and relocation are intentionally omitted: confirm them per application.
    ["Will you require visa sponsorship?", "No. I'm applying to work remotely from Colombia, so I wouldn't need a US work visa for this role."],
    [
      "How many years of experience do you have working with Python?",
      "I don't have professional Python experience yet; I've used it in personal projects (a text-to-SQL RAG system with local LLMs, data work with Pandas/NumPy). My professional experience is 5+ years in SQL and PL/SQL/Oracle.",
    ],
    ["How many years of experience do you have with SQL?", "5+ years, professionally (SQL, PL/SQL, Oracle)."],
    ["What is the name of your current employer?", "Open Intelligence"],
    ["Are you comfortable working as an independent contractor?", "Yes. I'm open to working as an independent contractor, paid in USD."],
    ["What is your English level?", "B2"],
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

  // Une las fuentes en orden de prioridad. Una respuesta pendiente o dudosa no tapa a la de la fuente
  // siguiente; si ninguna sirve, se conserva para marcar el campo en naranja.
  function mergeTiers(tiers) {
    const covered = new Set();
    const result = [];
    const unusable = [];
    for (const tier of tiers) {
      const added = [];
      for (const item of tier) {
        if (item.defer || (!item.skip && (item.pending || item.doubt))) unusable.push(item);
        else if (!item.intent || /_years$/.test(item.intent) || !covered.has(item.intent)) added.push(item);
      }
      for (const item of added) if (item.intent) covered.add(item.intent);
      result.push(...added);
    }
    return result.concat(unusable.filter((i) => !i.intent || !covered.has(i.intent)));
  }

  function extraItems(extras) {
    return extras.filter(([, a]) => a).map(([q, a]) => makeItem(q, a, null));
  }

  /** `extras` son respuestas del código o del perfil ([pregunta, respuesta]): van detrás de `items`. */
  function withDefaults(items, extras = []) {
    return mergeTiers([items, extraItems(extras), DEFAULT_ANSWERS]);
  }

  // Filas de empleo.banco_respuestas. Una fila con una columna de alcance que no se entiende se ignora.
  const SCOPE_RE = /empresa|company|cliente|scope|alcance|ambito|vacante/i;
  function bankItems(rows, empresa) {
    const company = [];
    const general = [];
    const english = (r) => (!r.idioma || /^en/i.test(r.idioma) ? 0 : 1);
    for (const row of [...(rows || [])].sort((x, y) => english(x) - english(y))) {
      const q = row.pregunta || row.question || row.clave || row.etiqueta;
      const a = row.respuesta ?? row.answer ?? row.valor;
      if (!q || a === undefined || a === null || a === "" || [row.activo, row.activa, row.vigente].includes(false)) continue;
      if (Object.keys(row).some((k) => SCOPE_RE.test(k) && k !== "empresa" && k !== "company" && row[k])) continue;
      const owner = row.empresa || row.company;
      if (owner && slug(owner) !== slug(empresa)) continue;
      const item = makeItem(cleanLabel(q), String(a), null);
      item.bank = true;
      (owner ? company : general).push(item);
    }
    return { company, general };
  }

  // Un preaviso que es solo un plazo ("3 weeks") también dice cuándo puede empezar.
  function withStartDate(items) {
    return items.concat(items
      .filter((i) => i.intent === "notice" && !i.doubt && !i.pending && /^\d+ (weeks?|semanas?)$/i.test(i.value))
      .map((i) => ({ ...i, question: "Availability start date", intent: "start_date" })));
  }

  /** Respuestas para una vacante: banco de la empresa > tracker > banco general > código. */
  function answerItems(vacante, profile) {
    const bank = bankItems(vacante?.banco, vacante?.empresa);
    const code = extraItems([["How did you hear about us?", sourceLabel(vacante?.fuente)], ...fixedExtras(profile)]).concat(DEFAULT_ANSWERS);
    return mergeTiers([bank.company, parseAnswers(vacante?.respuestas_sugeridas || ""), bank.general, code].map(withStartDate));
  }

  // Respuestas del código que no cambian de una vacante a otra. Salario y fecha de inicio salen del banco.
  // `profile.diversity` (género, LGBTQIAP+, etnia, discapacidad) vive solo en el almacenamiento local de la
  // extensión: son datos sensibles y este repo es público, así que no hay valores por defecto aquí.
  function fixedExtras(profile = null) {
    const d = (profile && profile.diversity) || {};
    return [
      ["Do you have relatives or acquaintances working at the company?", "No"],
      ["Do you require any type of accessibility?", "I do not require any accessibility"],
      ["What are your pronouns?", d.pronouns],
      ["Would you like to tell us your gender identity?", d.gender],
      ["Are you part of the LGBTQIAP+ community?", d.lgbtq],
      ["How would you self-declare your ethnic background?", d.ethnicity],
      ["Are you a person with disabilities?", d.disability],
    ].map(([q, a]) => [q, a ? String(a).trim() : ""]);
  }

  const pad = (n) => String(n).padStart(2, "0");

  // Fecha a partir de "2027-02-15", "15/02/2027" (día primero) o "3 semanas". null si no está claro.
  function parseDate(value, now) {
    const v = normalize(value).replace(/[.]+$/, "");
    let m;
    let d = null;
    if ((m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/))) d = new Date(+m[1], +m[2] - 1, +m[3]);
    else if ((m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) d = new Date(+m[3], +m[2] - 1, +m[1]);
    else if ((m = v.match(/^(?:in )?(\d{1,2}) (weeks?|semanas?|days?|dias?)$/))) {
      d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + m[1] * (/^(week|semana)/.test(m[2]) ? 7 : 1));
    }
    // 31/02 no existe: Date lo correría a marzo.
    if (d && m[3] && !/week|semana|day|dia/.test(m[2]) && d.getDate() !== Number(/^\d{4}/.test(v) ? m[3] : m[1])) return null;
    return d && { y: d.getFullYear(), m: pad(d.getMonth() + 1), d: pad(d.getDate()) };
  }

  /** Adapta el valor al tipo de campo. null = no se puede sin inventar. */
  function formatForField(value, { type = "text", label = "", placeholder = "", intent = null, now = new Date() }) {
    const hint = `${label} ${placeholder}`.toLowerCase().match(/(mm\s*\/\s*dd)|(dd\s*\/\s*mm)|(yyyy-mm-dd|aaaa-mm-dd)/);
    if (type === "date" || (intent === "start_date" && hint)) {
      const date = parseDate(value, now);
      if (!date) return null;
      if (type === "date" || hint[3]) return `${date.y}-${date.m}-${date.d}`;
      return hint[1] ? `${date.m}/${date.d}/${date.y}` : `${date.d}/${date.m}/${date.y}`;
    }
    if (type !== "number") return value;
    if (/week|month|day|semana|mes|dia/.test(normalize(value)) && (intent === "notice" || intent === "start_date")) return null;
    // Solo un número, con moneda, unidad o periodo: nunca uno suelto dentro de una frase.
    const m = String(value).trim().match(/^(?:(?:usd|cop)\s*)?\$?\s*(\d+(?:[.,]\d+)*)\s*\+?\s*(?:usd|cop)?\s*(?:years?|años|weeks?|semanas|days?|months?)?\s*(?:\/\s*month|monthly|per month)?\.?$/i);
    if (!m) return null;
    const n = /^\d{1,3}([.,]\d{3})+$/.test(m[1]) ? m[1].replace(/[.,]/g, "") : m[1].replace(",", ".");
    return Number.isFinite(Number(n)) ? n : null;
  }

  /** Con qué se elige en una lista: el salario pasa por las mismas comprobaciones que al escribirlo. */
  function optionValue(item, label) {
    return item.intent === "salary" ? answerFor(item, label) || "" : item.value;
  }

  /** Lo que se escribe en un campo concreto, o null si no se debe escribir nada. */
  function answerFor(item, label) {
    if (item.pending || item.doubt || item.skip) return null;
    const value = item.value;
    if (item.intent === "english" && item.level === "B2" && !/b2/i.test(value)) return "B2 (Upper Intermediate)";
    if (item.intent === "salary") {
      const q = normalize(label);
      const a = normalize(value);
      const cop = /\bcop\b|peso|colombian/;
      if (/\b(current|last|previous|actual|anterior)\b|\bper (week|day)\b|weekly|daily|semanal|diario/.test(q) || /\d\s*k\b/.test(a) || /\(k\b|\bk usd\b/.test(q)) return null;
      if ((q.match(/\b(eur|euros?|gbp|mxn|brl|cad|aud|inr|clp|pen|ars|chf)\b|€|£/g) || []).some((c) => !a.includes(c))) return null;
      const annual = /annual|annum|yearly|per year|anual|\/ ?(year|yr)\b/;
      const hourly = /hourly|per hour|por hora|\/ ?hour/;
      if (cop.test(q) !== cop.test(a) && (cop.test(q) || /\busd\b/.test(q) && cop.test(a))) return null;
      if (annual.test(q) !== annual.test(a) || hourly.test(q) !== hourly.test(a)) return null;
    }
    return value;
  }

  // Casilla o desplegable que pide aceptar el tratamiento de los datos personales para esta postulación.
  // Nunca el de publicidad: ofertas futuras, redes sociales, teléfono, boletines.
  const DATA_RE = /personal data|datos personales|datos pessoais|personal information|privacy|privacidad|tratamiento de datos/;
  const AGREE_RE = /consent|consiento|concordo|autorizo|acepto|accept|agree|acknowledge|declare/;
  const PROMO_RE = /marketing|newsletter|promo|oportunidades|opportunities|redes sociales|social media|\bsms\b|whatsapp|enviar informacion|send (me )?(information|updates|emails?)|contact me|future (job|roles|positions)/;
  function isDataConsent(label) {
    const n = normalize(label);
    return DATA_RE.test(n) && AGREE_RE.test(n) && !PROMO_RE.test(n) && !isManual(n);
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

  const api = { cleanLetter, optionValue, isManual, cleanLabel, extractAnswer, keywordMatches, splitName, answerItems, formatForField, confirmationSignals, isConfirmation, acceptConfirmation, isDataConsent, fixedExtras, answerFor, matchExact, pickPlace, cityNames, matchVacante, urlKey, withDefaults, sourceLabel, DEFAULT_ANSWERS, normalize, tokens, detectIntent, parseAnswers, matchQuestion, pickOption, yesNoFromAnswer, parseLimit, stripLimit, PENDING_RE };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.JobAutoApplyMatcher = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

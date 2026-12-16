/**
 * Inyector y Asistente de Autollenado ATS — JobAutoApply Content Script
 * 
 * Capaz de autocompletar formularios en Greenhouse, Lever, Ashby, Workday y portales genéricos,
 * disparando eventos reactivos (React, Vue, Angular) y resaltando los campos completados.
 */

(() => {
  // Evitar múltiples declaraciones si se inyecta varias veces
  if (window.__jobAutoApplyInjected) {
    return;
  }
  window.__jobAutoApplyInjected = true;

  function detectAts() {
    const url = window.location.href.toLowerCase();

    if (url.includes("greenhouse.io") || document.querySelector("#application_form, #first_name, #last_name")) {
      return "greenhouse";
    }
    if (url.includes("lever.co") || document.querySelector(".application-form, input[name='urls[LinkedIn]']")) {
      return "lever";
    }
    if (url.includes("ashbyhq.com") || document.querySelector("[data-testid*='application-form'], [data-testid*='ashby']")) {
      return "ashby";
    }
    if (url.includes("myworkdayjobs.com") || url.includes("workday.com")) {
      return "workday";
    }
    if (url.includes("smartrecruiters.com")) {
      return "smartrecruiters";
    }
    if (url.includes("zohorecruit.com") || url.includes("zohorecruit.eu") || document.querySelector("lyte-input, crux-text-component, portal-manual-apply, rec-form-component, [data-field-name], .recruit-form")) {
      return "zohorecruit";
    }
    return "generic";
  }

  function setNativeValue(element, value) {
    if (!element || value === undefined || value === null) return false;

    try {
      const isTextarea = element.tagName.toLowerCase() === "textarea";
      const prototype = isTextarea ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");

      if (descriptor && descriptor.set) {
        descriptor.set.call(element, value);
      } else {
        element.value = value;
      }

      // Disparar ciclo completo de eventos reactivos (composed: true para Web Components / Shadow DOM)
      element.dispatchEvent(new Event("focus", { bubbles: true, composed: true }));
      element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      element.dispatchEvent(new Event("blur", { bubbles: true, composed: true }));

      // Si el elemento está dentro de un Web Component de Zoho (Lyte), sincronizar reactividad
      const lyteInput = element.closest("lyte-input");
      if (lyteInput && lyteInput.component && typeof lyteInput.component.setData === "function") {
        try {
          lyteInput.component.setData("ltPropValue", value);
        } catch {}
      }

      // Estilo de confirmación visual verde esmeralda
      element.style.transition = "all 0.3s ease";
      element.style.borderColor = "#10b981";
      element.style.boxShadow = "0 0 0 2px rgba(16, 185, 129, 0.25)";
      element.style.backgroundColor = "rgba(16, 185, 129, 0.05)";

      return true;
    } catch (err) {
      console.warn("JobAutoApply: Error seteando campo", element, err);
      return false;
    }
  }

  function getAllInputs() {
    const list = [];
    function scan(node) {
      if (!node) return;
      if (node.tagName) {
        const tag = node.tagName.toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select") {
          list.push(node);
        }
      }
      if (node.shadowRoot) {
        scan(node.shadowRoot);
      }
      if (node.children) {
        for (let i = 0; i < node.children.length; i++) {
          scan(node.children[i]);
        }
      }
    }
    scan(document.body || document.documentElement);
    return list;
  }

  function cleanToken(str) {
    return String(str || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  function findFieldByHeuristics(keywords, inputTypes = ["text", "email", "tel", "url"]) {
    const inputs = getAllInputs();

    for (const input of inputs) {
      if (input.tagName && input.tagName.toLowerCase() === "select") {
        continue;
      }
      // Ignorar inputs ocultos, botones, checkboxes, radios o adjuntos
      const type = (input.getAttribute("type") || "text").toLowerCase();
      if (type === "hidden" || type === "submit" || type === "button" || type === "checkbox" || type === "radio" || type === "file") {
        continue;
      }
      // Los desplegables se eligen aparte (widgets.js): escribir en ellos no elige nada
      if (isWidgetInput(input)) {
        continue;
      }
      // Ignorar inputs deshabilitados o de solo lectura
      if (input.disabled || input.readOnly) {
        continue;
      }
      // Ignorar inputs ya completados en esta ejecución para no sobreescribir con otro campo
      if (filledEls.some((f) => f.el === input)) {
        continue;
      }
      // Ignorar inputs de búsqueda internos en dropdowns (evitar falsos positivos como 'Search country with dial code')
      if (input.closest("lyte-drop-box, .lyteDropdownSearch") || (input.placeholder && /search.*dial.*code/i.test(input.placeholder))) {
        continue;
      }

      const id = (input.id || "").toLowerCase();
      const name = (input.name || "").toLowerCase();
      const placeholder = (input.placeholder || "").toLowerCase();
      const ariaLabel = (input.getAttribute("aria-label") || "").toLowerCase();
      const autocomplete = (input.getAttribute("autocomplete") || "").toLowerCase();
      const dataFieldName = (input.closest("[data-field-name]")?.getAttribute("data-field-name") || "").toLowerCase();

      // Buscar texto del label asociado
      let labelText = "";
      if (input.id) {
        try {
          const escapedId = window.CSS && CSS.escape ? CSS.escape(input.id) : input.id.replace(/["\\]/g, "\\$&");
          const label = document.querySelector(`label[for="${escapedId}"]`);
          if (label) labelText = (label.textContent || label.innerText || "").toLowerCase();
        } catch {
          // Selector no válido o caracteres no soportados, continuar silenciosamente
        }
      }
      if (!labelText && input.closest("label")) {
        labelText = (input.closest("label").textContent || input.closest("label").innerText || "").toLowerCase();
      }
      if (!labelText) {
        labelText = (questionText(input) || "").toLowerCase();
      }

      const idClean = cleanToken(id);
      const nameClean = cleanToken(name);
      const placeholderClean = cleanToken(placeholder);
      const ariaClean = cleanToken(ariaLabel);
      const autoClean = cleanToken(autocomplete);
      const dataClean = cleanToken(dataFieldName);
      const labelClean = cleanToken(labelText);

      for (const kw of keywords) {
        const kwLower = kw.toLowerCase();
        const kwClean = cleanToken(kw);
        if (
          id.includes(kwLower) ||
          name.includes(kwLower) ||
          placeholder.includes(kwLower) ||
          ariaLabel.includes(kwLower) ||
          autocomplete.includes(kwLower) ||
          labelText.includes(kwLower) ||
          (kwClean && (
            idClean.includes(kwClean) ||
            nameClean.includes(kwClean) ||
            placeholderClean.includes(kwClean) ||
            ariaClean.includes(kwClean) ||
            autoClean.includes(kwClean) ||
            dataClean.includes(kwClean) ||
            labelClean.includes(kwClean)
          ))
        ) {
          return input;
        }
      }
    }
    return null;
  }

  function isWidgetInput(el) {
    return el.getAttribute("role") === "combobox" || el.getAttribute("aria-hidden") === "true" || el.classList.contains("location-input");
  }

  // Campos rellenados en esta corrida, para comprobar después que el portal no los vació.
  let filledEls = [];

  function runAutoFill(profile, vacante) {
    if (!profile) {
      return { success: false, error: "Perfil de candidato no provisto" };
    }
    filledEls = [];
    if (vacante && vacante.carta) {
      profile = { ...profile, coverLetter: vacante.carta };
    }

    const ats = detectAts();
    let filledCount = 0;
    const filledFields = [];

    // Derivar primer y segundo nombre si no vienen separados
    const parts = (profile.fullName || "").trim().split(/\s+/);
    const firstName = profile.firstName || parts[0] || "";
    const lastName = profile.lastName || parts.slice(1).join(" ") || "";

    const fieldDefinitions = [
      {
        name: "First Name",
        value: firstName,
        selectors: [
          "#first_name",
          "#First_Name",
          "input[name='first_name']",
          "input[name='First_Name']",
          "input[name='firstName']",
          "[data-field-name='First_Name'] input",
          "[data-field-name='first_name'] input",
          "input[data-qa='first-name']",
          "input[autocomplete='given-name']",
          ".cnl-firstname-row input"
        ],
        keywords: ["first name", "firstname", "first_name", "nombre", "primer nombre", "given name"]
      },
      {
        name: "Last Name",
        value: lastName,
        selectors: [
          "#last_name",
          "#Last_Name",
          "input[name='last_name']",
          "input[name='Last_Name']",
          "input[name='lastName']",
          "[data-field-name='Last_Name'] input",
          "[data-field-name='last_name'] input",
          "input[data-qa='last-name']",
          "input[autocomplete='family-name']",
          ".cnl-lastname-row input"
        ],
        keywords: ["last name", "lastname", "last_name", "apellido", "apellidos", "family name", "surname"]
      },
      {
        name: "Full Name",
        value: profile.fullName || `${firstName} ${lastName}`.trim(),
        selectors: [
          "input[name='name']",
          "input[name='fullName']",
          "input[name='Full_Name']",
          "#name",
          "#applicant_name",
          "input[autocomplete='name']"
        ],
        keywords: ["full name", "fullname", "nombre completo", "your name", "candidate name"]
      },
      {
        name: "Email",
        value: profile.email,
        selectors: [
          "#email",
          "#Email",
          "input[name='email']",
          "input[name='Email']",
          "[data-field-name='Email'] input",
          "input[type='email']",
          "input[data-qa='email']",
          "input[autocomplete='email']"
        ],
        keywords: ["email", "correo", "e-mail"]
      },
      {
        name: "Phone",
        value: profile.phone,
        selectors: [
          "#phone",
          "#Phone",
          "#mobile",
          "#Mobile",
          "input[name='phone']",
          "input[name='Phone']",
          "input[name='mobile']",
          "input[name='Mobile']",
          "input[name='phoneNumber']",
          "[data-field-name='Phone'] input",
          "[data-field-name='Mobile'] input",
          "input[type='tel']",
          "input[data-qa='phone']",
          "input[autocomplete='tel']"
        ],
        keywords: ["phone", "mobile", "celular", "teléfono", "telephone"]
      },
      {
        name: "LinkedIn",
        value: profile.linkedin,
        selectors: [
          "input[name='urls[LinkedIn]']",
          "input[name*='linkedin' i]",
          "input[id*='linkedin' i]",
          "[data-field-name*='LinkedIn' i] input",
          "input[placeholder*='linkedin.com' i]"
        ],
        keywords: ["linkedin", "perfil linkedin"]
      },
      {
        name: "GitHub",
        value: profile.github,
        selectors: [
          "input[name='urls[GitHub]']",
          "input[name*='github' i]",
          "input[id*='github' i]",
          "[data-field-name*='GitHub' i] input",
          "input[placeholder*='github.com' i]"
        ],
        keywords: ["github", "repositorio github"]
      },
      {
        name: "Portfolio / Website",
        value: profile.portfolio,
        selectors: [
          "input[name='urls[Portfolio]']",
          "input[name='urls[Website]']",
          "input[name*='portfolio' i]",
          "input[name*='website' i]",
          "input[id*='website' i]",
          "input[id*='portfolio' i]",
          "[data-field-name*='Website' i] input"
        ],
        keywords: ["portfolio", "portafolio", "website", "sitio web", "personal site"]
      },
      {
        name: "Location",
        value: profile.location,
        selectors: [
          "#location",
          "input[name='location']",
          "input[name='City']",
          "input[name='Country']",
          "input[name*='address' i]",
          "input[id*='location' i]",
          "input[id*='city' i]",
          "[data-field-name='City'] input",
          "[data-field-name='Country'] input"
        ],
        keywords: ["location", "ubicación", "ciudad", "city", "country", "address", "residencia"]
      },
      {
        name: "Cover Letter / Comments",
        value: profile.coverLetter,
        selectors: [
          "#cover_letter_text",
          "textarea[name='comments']",
          "textarea[name='cover_letter']",
          "textarea[name*='cover']",
          "textarea[id*='cover']"
        ],
        keywords: ["cover letter", "carta de presentación", "additional information", "comments"]
      }
    ];

    for (const def of fieldDefinitions) {
      if (!def.value) continue;

      let targetEl = null;

      // 1. Probar selectores específicos
      for (const sel of def.selectors) {
        let el = document.querySelector(sel);
        if (el) {
          if (el.tagName.toLowerCase() !== "input" && el.tagName.toLowerCase() !== "textarea") {
            const inner = el.querySelector("input, textarea") || (el.shadowRoot && el.shadowRoot.querySelector("input, textarea"));
            if (inner) el = inner;
          }
          if (isVisible(el) && !isWidgetInput(el) && !filledEls.some((f) => f.el === el)) {
            targetEl = el;
            break;
          }
        }
      }

      // 2. Si no se encontró por selector específico, probar heurísticas
      if (!targetEl) {
        targetEl = findFieldByHeuristics(def.keywords);
      }

      // Lo que ya tiene texto (de la persona o del portal) no se toca.
      if (targetEl && clean(targetEl.value) === "") {
        const success = setNativeValue(targetEl, def.value);
        if (success) {
          filledCount++;
          filledFields.push(def.name);
          filledEls.push({ el: targetEl, label: def.name });
        }
      }
    }

    // Preguntas del formulario con las respuestas del tracker
    let answers = null;
    if (vacante && window.JobAutoApplyMatcher) {
      answers = fillAnswers(vacante.respuestas_sugeridas || "", profile, vacante);
      filledCount += answers.filled.length;
    }

    return {
      success: true,
      ats,
      filledCount,
      filledFields,
      answers
    };
  }

  // ---------------------------------------------------------------------------
  // Respuestas del tracker → preguntas del formulario
  // ---------------------------------------------------------------------------

  const REVIEW_STYLE = { borderColor: "#f59e0b", boxShadow: "0 0 0 2px rgba(245, 158, 11, 0.35)" };

  function clean(text) {
    return String(text || "").replace(/\s+/g, " ").replace(/\*/g, "").trim();
  }

  function isVisible(el) {
    return !!(el && (el.offsetParent !== null || el.getClientRects().length));
  }

  function questionText(el) {
    if (el.id) {
      try {
        const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (l && clean(l.textContent)) return clean(l.textContent);
      } catch {
        // id con caracteres raros: seguir con otras estrategias
      }
    }

    // Zoho Recruit y portales con id de etiqueta correlacionado con name o id
    if (el.name) {
      try {
        const zohoLbl = document.getElementById("crc-label-" + el.name) || document.querySelector(`[id*="label-${CSS.escape(el.name)}"]`);
        if (zohoLbl && clean(zohoLbl.textContent)) return clean(zohoLbl.textContent);
      } catch {}
    }
    if (el.id) {
      try {
        const zohoLbl = document.getElementById("crc-label-" + el.id);
        if (zohoLbl && clean(zohoLbl.textContent)) return clean(zohoLbl.textContent);
      } catch {}
    }

    // Contenedores Web Components de Zoho Recruit (lyte-input, crux-text-component)
    const lyteWrapper = el.closest("lyte-input, crux-text-component, crux-picklist-component");
    if (lyteWrapper) {
      const lyteName = lyteWrapper.getAttribute("lt-prop-name") || lyteWrapper.id;
      if (lyteName) {
        try {
          const zohoLbl = document.getElementById("crc-label-" + lyteName);
          if (zohoLbl && clean(zohoLbl.textContent)) return clean(zohoLbl.textContent);
        } catch {}
      }
    }

    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const t = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ");
      if (clean(t)) return clean(t);
    }
    const aria = el.getAttribute("aria-label");
    if (aria) return clean(aria);
    const wrap = el.closest("label");
    if (wrap && clean(wrap.textContent)) return clean(wrap.textContent);
    const fieldset = el.closest("fieldset");
    if (fieldset) {
      const legend = fieldset.querySelector("legend");
      if (legend && clean(legend.textContent)) return clean(legend.textContent);
    }
    const dataField = el.closest("[data-field-name]");
    if (dataField) {
      const l = dataField.querySelector("label, .field-label, [class*='Label'], [class*='label']");
      if (l && clean(l.textContent)) return clean(l.textContent);
      const attr = dataField.getAttribute("data-field-name");
      if (attr) return clean(attr.replace(/_/g, " "));
    }

    // Contenedores estándar de formulario (Zoho .crc-form-row, Bootstrap .form-group, Tailwind, etc.)
    const formRow = el.closest(".crc-form-row, [class*='form-row'], .form-group, .field, [class*='field-row'], [class*='form-field'], .cxElementWrapper");
    if (formRow) {
      const l = formRow.querySelector("label, .crm-from-label, .crc-label-text, [class*='Label'], [class*='label'], legend");
      if (l && !l.contains(el) && clean(l.textContent)) return clean(l.textContent);
    }

    let node = el.parentElement;
    for (let i = 0; i < 8 && node; i++) {
      const cand = node.querySelector("label, legend, [class*='label'], [class*='question'], [class*='title']");
      if (cand && !cand.contains(el) && clean(cand.textContent)) return clean(cand.textContent);
      node = node.parentElement;
    }
    return clean(el.placeholder || el.name || "");
  }

  function markForReview(el) {
    el.style.transition = "all 0.3s ease";
    el.style.borderColor = REVIEW_STYLE.borderColor;
    el.style.boxShadow = REVIEW_STYLE.boxShadow;
  }

  function radioGroups() {
    const groups = new Map();
    for (const r of document.querySelectorAll("input[type='radio']")) {
      if (!isVisible(r) || !r.name) continue;
      if (!groups.has(r.name)) groups.set(r.name, []);
      groups.get(r.name).push(r);
    }
    return groups;
  }

  function radioGroupQuestion(radios) {
    const fieldset = radios[0].closest("fieldset");
    if (fieldset) {
      const legend = fieldset.querySelector("legend");
      if (legend && clean(legend.textContent)) return clean(legend.textContent);
    }
    // Subir hasta el contenedor que agrupa todas las opciones y buscar su etiqueta.
    let node = radios[0].parentElement;
    for (let i = 0; i < 8 && node; i++) {
      if (radios.every((r) => node.contains(r))) {
        const cand = node.querySelector("label:not(:has(input)), legend, [class*='label'], [class*='question']");
        if (cand && !radios.some((r) => cand.contains(r)) && clean(cand.textContent)) return clean(cand.textContent);
      }
      node = node.parentElement;
    }
    return "";
  }

  // Obligatorio si algún radio lo declara o si la etiqueta del grupo termina en "*".
  function radioGroupRequired(radios) {
    if (radios.some((r) => r.required || r.getAttribute("aria-required") === "true")) return true;
    if (radios[0].closest("[aria-required='true'], [data-required='true']")) return true;
    const legend = radios[0].closest("fieldset")?.querySelector("legend");
    return !!legend && /\*\s*$/.test(legend.textContent.trim());
  }

  function markRadioGroup(radios) {
    const fieldset = radios[0].closest("fieldset");
    if (fieldset) markForReview(fieldset);
    else radios.forEach((r) => markForReview(r.closest("label") || r));
  }

  // Algunos portales (p. ej. el autocompletado de ubicación de Lever) vacían el campo si no
  // se elige una opción de su lista: lo que quedó vacío pasa de verde a naranja.
  function verifyFilled(result) {
    result.cleared = [];
    for (const { el, label } of filledEls) {
      if (clean(el.value) !== "") continue;
      markForReview(el);
      el.style.backgroundColor = "";
      result.filledCount--;
      result.filledFields = result.filledFields.filter((f) => f !== label);
      if (result.answers) result.answers.filled = result.answers.filled.filter((q) => q !== label);
      result.cleared.push(label);
    }
    return result;
  }

  function radioOptionText(radio) {
    if (radio.id) {
      const l = document.querySelector(`label[for="${CSS.escape(radio.id)}"]`);
      if (l) return clean(l.textContent);
    }
    const wrap = radio.closest("label");
    return clean(wrap ? wrap.textContent : radio.value);
  }

  function answerItems(raw, profile, vacante) {
    const M = window.JobAutoApplyMatcher;
    const extras = [
      ["How did you hear about us?", M.sourceLabel(vacante && vacante.fuente)],
      // Antes que el salario del perfil: un USD del perfil no puede ir a un campo que pide pesos.
      ...M.fixedExtras(new Date(), profile),
      ["What is your salary expectation?", profile && profile.salaryExpectation],
    ];
    return M.withDefaults(M.parseAnswers(raw), extras);
  }

  function fillAnswers(raw, profile, vacante) {
    const M = window.JobAutoApplyMatcher;
    const items = answerItems(raw, profile, vacante);
    const result = { filled: [], pending: [], review: [], unmatched: [] };

    const fields = getAllInputs().filter((el) => {
      if (!isVisible(el) || el.disabled || el.readOnly || isWidgetInput(el)) return false;
      const type = (el.getAttribute("type") || "text").toLowerCase();
      return !["hidden", "submit", "button", "checkbox", "radio", "file", "search", "password"].includes(type);
    });

    for (const el of fields) {
      const question = questionText(el);
      const isSelect = el.tagName.toLowerCase() === "select";
      const alreadyFilled = isSelect ? el.selectedIndex > 0 : clean(el.value) !== "";
      if (!question || alreadyFilled) continue;

      const match = M.matchQuestion(question, items);
      if (!match) {
        if (el.required || el.getAttribute("aria-required") === "true") {
          markForReview(el);
          result.unmatched.push(question);
        }
        continue;
      }
      const { item } = match;
      if (item.skip) {
        // Opcional y sin respuesta cierta: se deja vacío. Si es obligatorio, lo decide la persona.
        if (el.required || el.getAttribute("aria-required") === "true") {
          markForReview(el);
          result.review.push(question);
        }
        continue;
      }
      if (item.pending) {
        markForReview(el);
        result.pending.push(question);
        continue;
      }

      const answer = M.answerFor(item, question);
      if (isSelect) {
        const idx = M.pickOption(Array.from(el.options).map((o) => o.textContent), answer);
        if (idx < 0) {
          markForReview(el);
          result.review.push(question);
          continue;
        }
        el.selectedIndex = idx;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        el.style.borderColor = "#10b981";
        result.filled.push(question);
        continue;
      }

      const max = Number(el.getAttribute("maxlength")) || (item.limit && item.limit.max) || 0;
      if (max > 0 && answer.length > max) {
        // Nunca recortar: una respuesta cortada a la mitad es peor que un campo vacío.
        markForReview(el);
        result.review.push(`${question} (respuesta de ${answer.length} > ${max} caracteres)`);
        continue;
      }
      if (setNativeValue(el, answer)) {
        result.filled.push(question);
        filledEls.push({ el, label: question });
      }
    }

    for (const radios of radioGroups().values()) {
      if (radios.some((r) => r.checked)) continue;
      const question = radioGroupQuestion(radios);
      const match = question && M.matchQuestion(question, items);
      if (!match) {
        if (radioGroupRequired(radios)) {
          markRadioGroup(radios);
          result.unmatched.push(question || radios[0].name);
        }
        continue;
      }
      if (match.item.skip) {
        if (radioGroupRequired(radios)) {
          markRadioGroup(radios);
          result.review.push(question);
        }
        continue;
      }
      if (match.item.pending) {
        markRadioGroup(radios);
        result.pending.push(question);
        continue;
      }
      const idx = M.pickOption(radios.map(radioOptionText), match.item.answer);
      if (idx < 0) {
        markRadioGroup(radios);
        result.review.push(question);
        continue;
      }
      radios[idx].click();
      result.filled.push(question);
    }

    // Grupos de casillas (p. ej. pronombres en Lever): se marca la opción que corresponde a la respuesta.
    const boxGroups = new Map();
    for (const b of getAllInputs()) {
      if ((b.getAttribute("type") || "").toLowerCase() !== "checkbox" || !b.name || b.disabled || !isVisible(b)) continue;
      if (!boxGroups.has(b.name)) boxGroups.set(b.name, []);
      boxGroups.get(b.name).push(b);
    }
    for (const group of boxGroups.values()) {
      if (group.length < 2 || group.some((b) => b.checked)) continue;
      const question = radioGroupQuestion(group);
      const match = question && M.matchQuestion(question, items);
      if (!match || match.item.pending || match.item.skip) continue;
      const idx = M.pickOption(group.map(radioOptionText), match.item.answer);
      if (idx < 0) {
        markRadioGroup(group);
        result.review.push(question);
        continue;
      }
      group[idx].click();
      result.filled.push(question);
    }

    // Casillas de consentimiento de datos para postular. Las de publicidad (ofertas futuras, redes,
    // teléfono) no se marcan: M.isDataConsent las descarta.
    for (const box of getAllInputs()) {
      if ((box.getAttribute("type") || "").toLowerCase() !== "checkbox" || box.checked || box.disabled || !isVisible(box)) continue;
      if (box.name && boxGroups.get(box.name)?.length > 1) continue; // ya tratadas como grupo
      const text = radioOptionText(box) || questionText(box);
      if (!text || !M.isDataConsent(text)) continue;
      box.click();
      result.filled.push(text.slice(0, 80));
    }

    return result;
  }

  const CV_NOTES = {
    adjuntado: "CV adjuntado: comprueba que sea el correcto y lo que el portal sacó de él",
    "sin-cv": "Falta guardar tu CV en las opciones de la extensión: adjúntalo a mano",
    "sin-campo": "No encontré dónde va el CV: adjúntalo a mano"
  };

  // Una sola corrida a la vez (llenado automático y botón del popup pueden coincidir).
  let running = Promise.resolve();

  function fillAll(profile, vacante, cv) {
    const next = running.then(() => doFillAll(profile, vacante, cv));
    running = next.catch(() => {});
    return next;
  }

  async function doFillAll(profile, vacante, cv) {
    if (!profile) return { success: false, error: "Perfil de candidato no provisto" };
    const widgets = window.JobAutoApplyWidgets;
    // El CV va primero: si el portal rellena campos al leerlo, esos se respetan (la persona los revisa).
    let cvStatus = null;
    if (widgets && vacante) {
      cvStatus = widgets.attachCv(cv);
      if (cvStatus === "adjuntado") await new Promise((r) => setTimeout(r, 2500));
    }
    const result = runAutoFill(profile, vacante);
    if (!result.success) return result;
    result.cv = cvStatus;

    if (widgets && result.answers) {
      const before = result.answers.filled.length;
      const ctx = {
        M: window.JobAutoApplyMatcher,
        items: answerItems(vacante.respuestas_sugeridas || "", profile, vacante),
        profile,
        inputs: getAllInputs(),
        questionText,
        isVisible,
        markForReview
      };
      await widgets.fillComboboxes(ctx, result.answers);
      await widgets.fillLeverLocation(ctx, result.answers);
      await widgets.fillYesNo(ctx, result.answers);
      result.filledCount += result.answers.filled.length - before;
    }

    // Dar tiempo a que el portal reaccione (autocompletados que vacían el campo) antes de reportar.
    await new Promise((r) => setTimeout(r, 800));
    verifyFilled(result);
    showFloatingToast(result.filledCount, result.ats, result.answers, result.cleared, result.cv);
    return result;
  }

  // Llenado al abrir la página: solo en estos portales y solo si la vacante está en el tracker.
  function autoStart() {
    if (!/(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com)$/.test(window.location.hostname)) return;
    if (!chrome.runtime || !chrome.runtime.id || !chrome.runtime.sendMessage) return;
    const done = new WeakSet();
    let busy = false;
    const tick = async () => {
      const email = document.querySelector("input[type='email'], input[name='email'], #email, input[id*='email' i]");
      if (busy || !email || done.has(email)) return;
      busy = true;
      done.add(email);
      try {
        await new Promise((r) => setTimeout(r, 1500)); // que el portal termine de montar el formulario
        const data = await chrome.runtime.sendMessage({ action: "autofill_data" });
        if (data && data.ok) {
          const result = await fillAll(data.profile, data.vacante, data.cv);
          // Para el detector de confirmación: qué vacante se llenó en esta pestaña.
          if (result && result.success) {
            chrome.runtime.sendMessage({ action: "fill_record", vacanteId: String(data.vacante.id), url: window.location.href }).catch(() => {});
          }
        }
      } catch (err) {
        console.warn("JobAutoApply: llenado automático", err);
      } finally {
        busy = false;
      }
    };
    // Ashby cambia de pestaña sin recargar la página: se sigue mirando.
    setInterval(tick, 1000);
  }

  // Detector de «postulación enviada»: vigila la página (Lever, Greenhouse y Ashby cambian de URL o de contenido
  // al enviar) y avisa al background, que solo marca la vacante si se llenó antes en esta pestaña.
  // SIN VERIFICAR con páginas reales: cada señal se registra en la consola para ajustarlas.
  function confirmWatch() {
    if (!/(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com)$/.test(window.location.hostname)) return;
    if (!chrome.runtime || !chrome.runtime.id || !chrome.runtime.sendMessage) return;
    const matcher = window.JobAutoApplyMatcher;
    const seen = new Set();
    let sent = null;
    let formSeen = false;
    const deadline = Date.now() + 30 * 60_000;
    const timer = setInterval(async () => {
      if (Date.now() > deadline) return clearInterval(timer);
      const url = window.location.href;
      const text = (document.body && document.body.innerText || "").slice(0, 6000);
      const formPresent = [...document.querySelectorAll("input[type='email'], input[type='file'], textarea")].some(isVisible);
      if (formPresent) formSeen = true;
      const signals = matcher.confirmationSignals({ url, text, formPresent, formSeen });
      const key = url + "|" + signals.join(",");
      if (signals.some((x) => x !== "sin-formulario") && !seen.has(key)) {
        seen.add(key);
        console.log("JobAutoApply: señales de confirmación", signals, matcher.isConfirmation(signals) ? "(suficientes)" : "(insuficientes)");
      }
      if (!matcher.isConfirmation(signals) || sent === key) return;
      sent = key;
      console.log("JobAutoApply: confirmación detectada por", signals.join(" + "));
      try {
        const r = await chrome.runtime.sendMessage({ action: "confirmation_detected", url, signals });
        console.log(r && r.ok ? `JobAutoApply: postulación registrada (vacante ${r.id})` : `JobAutoApply: postulación NO registrada (${r && r.reason})`);
        if (r && r.ok) clearInterval(timer);
      } catch (err) {
        console.warn("JobAutoApply: confirmación", err);
      }
    }, 1500);
  }

  function showFloatingToast(count, ats, answers, cleared, cv) {
    const toReview =
      (answers ? answers.pending.length + answers.review.length + answers.unmatched.length : 0) +
      (cleared ? cleared.length : 0);
    const existing = document.getElementById("job-autoapply-toast");
    if (existing) existing.remove();

    if (!document.getElementById("job-autoapply-keyframes")) {
      const style = document.createElement("style");
      style.id = "job-autoapply-keyframes";
      style.textContent = `
        @keyframes jobAutoApplyFadeIn {
          from { opacity: 0; transform: translateY(-10px); }
          to { opacity: 1; transform: translateY(0); }
        }
      `;
      document.head.appendChild(style);
    }

    const toast = document.createElement("div");
    toast.id = "job-autoapply-toast";
    toast.style.cssText = `
      position: fixed;
      top: 20px;
      right: 20px;
      z-index: 9999999;
      background: #0f172a;
      color: #f8fafc;
      border: 1px solid #10b981;
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5), 0 0 15px rgba(16, 185, 129, 0.4);
      border-radius: 12px;
      padding: 14px 18px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      line-height: 1.4;
      display: flex;
      align-items: center;
      gap: 12px;
      animation: jobAutoApplyFadeIn 0.3s cubic-bezier(0.16, 1, 0.3, 1);
    `;

    toast.innerHTML = `
      <div style="background: rgba(16, 185, 129, 0.2); border-radius: 50%; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; color: #10b981; font-weight: bold; font-size: 14px;">✓</div>
      <div>
        <div style="font-weight: 600; color: #ffffff;">JobAutoApply: ${count} campos completados</div>
        <div style="font-size: 11px; color: #94a3b8;">Portal detectado: <b style="color: #6ee7b7; text-transform: uppercase;">${ats}</b></div>
        ${toReview ? `<div style="font-size: 11px; color: #fbbf24;">${toReview} campo(s) en naranja para revisar a mano</div>` : ""}
        ${CV_NOTES[cv] ? `<div style="font-size: 11px; color: #94a3b8;">${CV_NOTES[cv]}</div>` : ""}
        <div style="font-size: 11px; color: #94a3b8;">No se envió nada: revisa y pulsa Enviar tú.</div>
      </div>
    `;

    document.body.appendChild(toast);

    setTimeout(() => {
      if (toast.parentNode) {
        toast.style.transition = "opacity 0.4s ease, transform 0.4s ease";
        toast.style.opacity = "0";
        toast.style.transform = "translateY(-10px)";
        setTimeout(() => toast.remove(), 400);
      }
    }, 9000);
  }

  // Escuchar mensajes desde el popup
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "detect_ats") {
      const ats = detectAts();
      sendResponse({ ats, url: window.location.href });
      return false;
    }

    if (request.action === "auto_fill") {
      fillAll(request.profile, request.vacante || null, request.cv || null)
        .then(sendResponse)
        .catch((err) => sendResponse({ success: false, error: String(err && err.message || err) }));
      return true;
    }

    return false;
  });

  autoStart();
  confirmWatch();
})();

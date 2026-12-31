/**
 * Widgets que no son campos normales: desplegables (react-select de Greenhouse, buscador de Ashby),
 * botones Sí/No y el adjunto del CV.
 *
 * Regla: solo queda como completado lo que el widget confirma como elegido. Si hay duda, se deja
 * vacío y en naranja. Nunca se pulsa nada que envíe el formulario.
 */
(() => {
  if (window.JobAutoApplyWidgets) return;

  // Preguntas que nombran un país o ciudad pero no preguntan dónde vive.
  const NOT_HOME_RE = /relocat|office|prefer|travel|sponsor|reubic|oficina|birth|citizenship|nationality|graduat|employer|universit|education|\bcode\b|nacimiento|nacionalidad/i;
  const PLACE_RE = /\b(country|location|city|pa[ií]s|ciudad)\b/i;
  const CV_RE = /resume|(^|[^a-z])cv([^a-z]|$)|curr[ií]cul|hoja de vida/i;

  const clean = (t) => String(t || "").replace(/\s+/g, " ").replace(/\*/g, "").trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, ms) {
    const end = Date.now() + ms;
    for (;;) {
      const value = fn();
      if (value && (!Array.isArray(value) || value.length)) return value;
      if (Date.now() >= end) return value;
      await sleep(100);
    }
  }

  // Escribe en un input de React sin disparar blur (que cerraría el desplegable).
  function typeInto(input, value) {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  }

  function paintOk(el) {
    el.style.borderColor = "#10b981";
    el.style.boxShadow = "0 0 0 2px rgba(16, 185, 129, 0.25)";
  }

  // ---- Desplegables ----------------------------------------------------------

  const controlOf = (input) => input.closest(".select__control") || input;

  function isChosen(input) {
    const control = input.closest(".select__control");
    if (control) return !!control.querySelector(".select__single-value, .select__multi-value");
    return clean(input.value) !== "";
  }

  // Solo las opciones de la lista de ESTE desplegable: la página puede tener otras ocultas.
  function optionsOf(input) {
    const id = input.getAttribute("aria-controls") || input.getAttribute("aria-owns");
    const list = id && document.getElementById(id);
    if (list) return Array.from(list.querySelectorAll("[role='option']"));
    if (input.getAttribute("aria-expanded") !== "true") return [];
    return Array.from(document.querySelectorAll("[role='option']")).filter((o) => o.getClientRects().length);
  }

  function click(el) {
    for (const type of ["mousedown", "mouseup", "click"]) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
    }
  }

  function closeCombo(input) {
    if (!isChosen(input) || input.closest(".select__control")) typeInto(input, "");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
    input.blur();
  }

  async function fillCombobox(input, question, match, profile, M) {
    const place = PLACE_RE.test(question) && !NOT_HOME_RE.test(question);
    input.focus();
    click(controlOf(input));

    const pick = (options) => {
      const texts = options.map((o) => clean(o.textContent));
      let idx = match ? M.pickOption(texts, M.optionValue(match.item, question), match.item) : -1;
      if (idx < 0 && place && !match?.item.doubt) idx = M.pickPlace(texts, profile.location);
      return idx < 0 ? null : options[idx];
    };

    let option = pick(await waitFor(() => optionsOf(input), 800));
    // Buscadores: las opciones solo aparecen al escribir.
    const terms = place ? [...String(profile.location || "").split(",").map(clean).filter(Boolean), ...M.cityNames(profile.location).slice(1)] : [];
    for (const term of terms) {
      if (option) break;
      typeInto(input, term);
      option = await waitFor(() => pick(optionsOf(input)), 3000);
    }
    if (!option) {
      closeCombo(input);
      return false;
    }
    click(option);
    const done = await waitFor(() => isChosen(input), 1000);
    if (!done) closeCombo(input);
    else input.blur();
    return !!done;
  }

  async function fillComboboxes(ctx, result) {
    const { M, items, profile, inputs, questionText, isVisible, markForReview } = ctx;
    for (const input of inputs) {
      if (input.getAttribute("role") !== "combobox" || input.tagName !== "INPUT") continue;
      if (!isVisible(input) || input.disabled || isChosen(input)) continue;
      const question = questionText(input);
      if (!question) continue;
      const match = M.matchQuestion(question, items);
      const place = PLACE_RE.test(question) && !NOT_HOME_RE.test(question);
      const required = input.required || input.getAttribute("aria-required") === "true";

      if (M.isManual(question) || match?.item.skip) {
        if (M.isManual(question) || required) {
          markForReview(controlOf(input));
          result.review.push(question);
        }
        continue;
      }
      if (!place && (!match || match.item.pending || match.item.doubt)) {
        if (match) result.pending.push(question);
        else if (required) result.unmatched.push(question);
        if (match || required) markForReview(controlOf(input));
        continue;
      }
      if (await fillCombobox(input, question, match, profile, M)) {
        paintOk(controlOf(input));
        result.filled.push(question);
      } else {
        markForReview(controlOf(input));
        result.review.push(question);
      }
    }
  }

  // ---- Ubicación de Lever -----------------------------------------------------

  // Solo cuenta si se elige de su lista; lo escrito a mano el portal lo borra.
  async function fillLeverLocation(ctx, result) {
    const { M, profile, markForReview } = ctx;
    const input = document.querySelector("input.location-input");
    const results = input?.parentElement.querySelector(".dropdown-results");
    const city = clean(String(profile.location || "").split(",")[0]);
    if (!results || !city || input.value) return;
    input.focus();
    let option = null;
    // Primero «Cali»; si la lista no trae su ciudad, el nombre oficial («Santiago de Cali»).
    for (const term of [city, ...M.cityNames(profile.location).slice(1)]) {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: term.slice(-1), bubbles: true }));
      typeInto(input, term);
      input.dispatchEvent(new KeyboardEvent("keyup", { key: term.slice(-1), bubbles: true }));
      option = await waitFor(() => {
        const list = Array.from(results.querySelectorAll(".dropdown-location"));
        return list[M.pickPlace(list.map((o) => clean(o.textContent)), profile.location)];
      }, 4000);
      if (option) break;
    }
    if (option) {
      click(option);
      input.blur();
      paintOk(input);
      result.filled.push("Current location");
    } else {
      typeInto(input, "");
      input.blur();
      markForReview(input);
      result.review.push("Current location");
    }
  }

  // ---- Botones Sí / No --------------------------------------------------------

  function yesNoGroups() {
    const groups = [];
    const seen = new Set();
    for (const button of document.querySelectorAll("button")) {
      const box = button.parentElement;
      if (clean(button.textContent) !== "Yes" || !box || seen.has(box)) continue;
      seen.add(box);
      const buttons = Array.from(box.querySelectorAll(":scope > button"));
      const texts = buttons.map((b) => clean(b.textContent));
      if (buttons.length !== 2 || !texts.includes("No")) continue;
      const field = box.closest("[class*='fieldEntry'], .field, fieldset");
      if (!field) continue;
      const label = field.querySelector("label, legend, [class*='question']");
      if (label) groups.push({ box, buttons, texts, label });
    }
    return groups;
  }

  const stateOf = (b) => `${b.getAttribute("aria-pressed")}|${b.className}`;

  async function fillYesNo(ctx, result) {
    const { M, items, markForReview } = ctx;
    for (const { box, buttons, texts, label } of yesNoGroups()) {
      if (buttons.some((b) => b.getAttribute("aria-pressed") === "true")) continue;
      const question = clean(label.textContent);
      const match = M.matchQuestion(question, items);
      const required = /required/i.test(label.className) || /\*\s*$/.test(label.textContent.trim());
      if (M.isManual(question) || match?.item.skip) {
        if (M.isManual(question) || required) {
          markForReview(box);
          result.review.push(question);
        }
        continue;
      }
      if (!match || match.item.pending || match.item.doubt) {
        if (match) result.pending.push(question);
        else if (required) result.unmatched.push(question);
        if (match || required) markForReview(box);
        continue;
      }
      const idx = M.pickOption(texts, M.optionValue(match.item, question), match.item);
      if (idx < 0) {
        markForReview(box);
        result.review.push(question);
        continue;
      }
      // Son <button> sin type dentro del formulario: se anula cualquier envío mientras se pulsan.
      const block = (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      window.addEventListener("submit", block, true);
      const before = stateOf(buttons[idx]);
      buttons[idx].click();
      const done = await waitFor(() => stateOf(buttons[idx]) !== before, 1000);
      window.removeEventListener("submit", block, true);
      if (done) {
        paintOk(box);
        result.filled.push(question);
      } else {
        markForReview(box);
        result.review.push(question);
      }
    }
  }

  // ---- CV ----------------------------------------------------------------------

  function cvInput() {
    return Array.from(document.querySelectorAll("input[type='file']")).find((i) => {
      const hay = `${i.id} ${i.name} ${i.labels?.[0]?.textContent || ""}`;
      return CV_RE.test(hay) && !/cover|carta/i.test(hay);
    });
  }

  /** Devuelve "adjuntado", "sin-cv" (no hay PDF guardado), "ya-puesto" o "sin-campo". */
  function attachCv(cv) {
    const input = cvInput();
    if (!input) return "sin-campo";
    if (input.files.length) return "ya-puesto";
    if (!cv || !cv.data) return "sin-cv";
    const bytes = Uint8Array.from(atob(cv.data), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], cv.name, { type: cv.type || "application/pdf" }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return "adjuntado";
  }

  window.JobAutoApplyWidgets = { fillComboboxes, fillLeverLocation, fillYesNo, attachCv };
})();

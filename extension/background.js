/**
 * Background Service Worker — JobAutoApply Assistant (Manifest V3)
 */

importScripts("matcher.js");

// Datos para llenar la página abierta. Solo si la URL es la de una vacante 'propuesta' del tracker
// (mismo portal, empresa e identificador de la oferta): en cualquier otra no se entrega nada.
async function autofillData(url) {
  const s = await chrome.storage.local.get(["candidateProfile", "trackerConfig", "cvFiles", "autoFill"]);
  const tracker = s.trackerConfig || {};
  if (s.autoFill === false || !s.candidateProfile?.email || !tracker.url || !tracker.token) return { ok: false };
  const vacantes = await pendingVacantes();
  if (!vacantes) return { ok: false };
  const vacante = self.JobAutoApplyMatcher.matchExact(url, vacantes);
  if (!vacante) return { ok: false };
  return { ok: true, profile: s.candidateProfile, vacante, cv: s.cvFiles?.[vacante.cv_sugerido] || null };
}

// Vacantes pendientes del tracker (estado 'propuesta' o 'postular_solicitada'), o null si no responde.
async function pendingVacantes() {
  const { trackerConfig: tracker = {} } = await chrome.storage.local.get("trackerConfig");
  if (!tracker.url || !tracker.token) return null;
  const res = await fetch(tracker.url, { headers: { "x-autofill-token": tracker.token } });
  if (!res.ok) return null;
  const { vacantes = [], banco = [] } = await res.json();
  return vacantes.map((v) => ({ ...v, banco }));
}

// Qué vacante se llenó en cada pestaña (sobrevive a la navegación hacia la página de «gracias»).
// storage.session se vacía al cerrar el navegador y no llega a los content scripts.
const recordKey = (tabId) => `fill:${tabId}`;

// Marca la vacante como postulada (mismo POST que el botón «Ya la envié» del popup) si la confirmación
// detectada en la pestaña es creíble. Devuelve { ok, reason, id? }.
async function confirmApplication(tabId, url, signals) {
  const key = recordKey(tabId);
  const record = (await chrome.storage.session.get(key))[key];
  const pending = await pendingVacantes();
  if (!pending) return { ok: false, reason: "tracker-sin-respuesta" };
  const verdict = self.JobAutoApplyMatcher.acceptConfirmation({ record, url, pending, now: Date.now() });
  if (!verdict.ok) return verdict;
  const { trackerConfig: tracker } = await chrome.storage.local.get("trackerConfig");
  const res = await fetch(tracker.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-autofill-token": tracker.token },
    body: JSON.stringify({ id: Number(verdict.id) })
  });
  if (!res.ok) return { ok: false, reason: `tracker-http-${res.status}` };
  await chrome.storage.session.remove(key);
  console.log("JobAutoApply: vacante", verdict.id, "marcada como postulada; señales:", signals);
  return verdict;
}

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(recordKey(tabId)));

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "install") {
    // Inicializar almacenamiento con perfil por defecto si está vacío
    const stored = await chrome.storage.local.get("candidateProfile");
    if (!stored.candidateProfile) {
      await chrome.storage.local.set({
        candidateProfile: {
          fullName: "",
          firstName: "",
          lastName: "",
          email: "",
          phone: "",
          linkedin: "",
          github: "",
          portfolio: "",
          location: "",
          appUrl: "http://localhost:3000"
        }
      });
      console.log("JobAutoApply: Perfil inicial de candidato configurado.");
    }
  }
});

// Listener para mensajes entre popup y content scripts
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "ping") {
    sendResponse({ status: "alive" });
    return false;
  }
  if (message.action === "autofill_data") {
    const url = sender.tab?.url || sender.url || "";
    autofillData(url).then(sendResponse).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message.action === "fill_record" && sender.tab?.id != null && message.vacanteId) {
    chrome.storage.session
      .set({ [recordKey(sender.tab.id)]: { vacanteId: String(message.vacanteId), url: String(message.url || ""), ts: Date.now() } })
      .then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (message.action === "confirmation_detected" && sender.tab?.id != null) {
    confirmApplication(sender.tab.id, sender.tab.url || message.url || "", message.signals)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, reason: `error: ${String(err && err.message || err)}` }));
    return true;
  }
  return false;
});

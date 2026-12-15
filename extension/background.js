/**
 * Background Service Worker — JobAutoApply Assistant (Manifest V3)
 */

importScripts("matcher.js");

// Datos para llenar la página abierta. Solo si la URL es la de una vacante 'propuesta' del tracker
// (enlace o id de la oferta; el nombre de la empresa no basta): en cualquier otra no se entrega nada.
async function autofillData(url) {
  const s = await chrome.storage.local.get(["candidateProfile", "trackerConfig", "cvFiles", "autoFill"]);
  const tracker = s.trackerConfig || {};
  if (s.autoFill === false || !s.candidateProfile?.email || !tracker.url || !tracker.token) return { ok: false };
  const res = await fetch(tracker.url, { headers: { "x-autofill-token": tracker.token } });
  if (!res.ok) return { ok: false };
  const { vacantes = [] } = await res.json();
  const match = self.JobAutoApplyMatcher.matchVacante(url, vacantes);
  if (!match || !["url", "job-id"].includes(match.reason)) return { ok: false };
  return { ok: true, profile: s.candidateProfile, vacante: match.vacante, cv: s.cvFiles?.[match.vacante.cv_sugerido] || null };
}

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
  return false;
});

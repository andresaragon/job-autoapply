/** Opciones: CV en PDF (EN/ES) y el interruptor de llenado automático. */
document.addEventListener("DOMContentLoaded", async () => {
  const MAX_BYTES = 3 * 1024 * 1024;
  const status = document.getElementById("status");
  const autoFill = document.getElementById("auto-fill");

  const render = async () => {
    const s = await chrome.storage.local.get(["autoFill", "cvFiles"]);
    autoFill.checked = s.autoFill !== false;
    for (const lang of ["EN", "ES"]) {
      document.getElementById(`name-${lang}`).textContent = s.cvFiles?.[lang] ? `Guardado: ${s.cvFiles[lang].name}` : "Sin CV guardado.";
    }
  };

  autoFill.addEventListener("change", () => chrome.storage.local.set({ autoFill: autoFill.checked }));

  for (const lang of ["EN", "ES"]) {
    document.getElementById(`cv-${lang}`).addEventListener("change", async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      if (file.type !== "application/pdf" || file.size > MAX_BYTES) {
        status.textContent = "Elige un PDF de menos de 3 MB.";
        return;
      }
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const { cvFiles } = await chrome.storage.local.get("cvFiles");
      await chrome.storage.local.set({ cvFiles: { ...cvFiles, [lang]: { name: file.name, type: file.type, data } } });
      status.textContent = `CV ${lang} guardado.`;
      await render();
    });
  }

  await render();
});

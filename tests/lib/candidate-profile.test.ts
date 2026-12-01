import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildCandidateProfileText } from "@/lib/worker/candidate-profile";

describe("buildCandidateProfileText", () => {
  it("compone el perfil con los campos presentes y omite los vacíos", () => {
    const txt = buildCandidateProfileText(
      { nombre_completo: "Ana Pérez", telefono: "+57 300 000 0000", ubicacion: "Medellín", linkedin_url: "https://l.in/ana", github_url: null, portafolio_url: "", perfil_adicional: "Inglés B2" },
      "ana@example.com",
    );
    expect(txt).toContain("Nombre: Ana Pérez");
    expect(txt).toContain("Email: ana@example.com");
    expect(txt).toContain("Teléfono: +57 300 000 0000");
    expect(txt).toContain("Ubicación: Medellín");
    expect(txt).toContain("LinkedIn: https://l.in/ana");
    expect(txt).toContain("Inglés B2");
    expect(txt).not.toContain("GitHub");
    expect(txt).not.toContain("Portafolio");
  });

  it("devuelve cadena vacía si no hay nombre (perfil sin completar)", () => {
    expect(buildCandidateProfileText(null, "ana@example.com")).toBe("");
    expect(buildCandidateProfileText({ nombre_completo: "  " }, "ana@example.com")).toBe("");
  });
});

// Guardia: el código del worker y de la extensión no debe traer datos personales reales.
function archivos(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (n === "node_modules" || n === "test") return [];
    return statSync(p).isDirectory() ? archivos(p) : /\.(m?js|ts|json|html)$/.test(n) ? [p] : [];
  });
}

describe("sin datos personales en worker/ ni extension/", () => {
  const fuentes = [...archivos("worker"), ...archivos("extension")];
  it.each(fuentes)("%s no contiene correos reales ni teléfonos colombianos", (f) => {
    const txt = readFileSync(f, "utf-8");
    const correos = (txt.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) || []).filter(
      (c) => !/@(example\.(com|org)|ejemplo\.com|users\.noreply\.github\.com)$/.test(c),
    );
    expect(correos).toEqual([]);
    // El placeholder "+57 300 123 4567" está permitido.
    const telefonos = (txt.match(/\(?\+?57\)?[ -]?3\d{2}[ -]?\d{3}[ -]?\d{4}/g) || []).filter(
      (t) => t.replace(/\D/g, "") !== "573001234567",
    );
    expect(telefonos).toEqual([]);
  });
});

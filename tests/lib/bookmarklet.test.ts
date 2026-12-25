import { describe, expect, it } from "vitest";
import { bookmarkletName, toBookmarkletUrl } from "@/lib/worker/ats/bookmarklet";

describe("toBookmarkletUrl", () => {
  const script = `(() => {\n  const t = "100% #1 ¿Listo? 'sí' \\"ya\\"";\n  console.info("%c" + t);\n})();`;

  it("genera una URL javascript: que al decodificarse devuelve el script intacto", () => {
    const url = toBookmarkletUrl(script);
    expect(url.startsWith("javascript:")).toBe(true);
    expect(decodeURIComponent(url.slice("javascript:".length))).toBe(script);
  });

  it("no deja espacios, saltos de línea, # ni comillas dobles sin codificar", () => {
    expect(toBookmarkletUrl(script)).not.toMatch(/[\s#"]/);
  });

  it("no falla con un carácter suplente suelto en el texto", () => {
    expect(() => toBookmarkletUrl("x = '\uD800';")).not.toThrow();
  });
});

describe("bookmarkletName", () => {
  it("incluye la empresa", () => {
    expect(bookmarkletName("Acme")).toBe("⚡ Rellenar: Acme");
  });

  it.each([undefined, null, "", "   "])("usa un nombre genérico si la empresa es %j", (company) => {
    expect(bookmarkletName(company)).toBe("⚡ Rellenar postulación");
  });
});

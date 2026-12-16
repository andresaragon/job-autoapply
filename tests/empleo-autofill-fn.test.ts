import { describe, expect, it } from "vitest";
import { leer } from "./helpers/n8n";

// La Edge Function corre en Deno (sin runtime aquí): estas pruebas solo vigilan el texto de sus consultas.
// El comportamiento se comprobará al desplegarla (queda pendiente: necesita OK).
const src = leer("supabase/functions/empleo-autofill/index.ts");
const sql = [...src.matchAll(/sql`([\s\S]*?)`/g)].map((m) => m[1].replace(/\s+/g, " ").trim());

describe("empleo-autofill: estado postular_solicitada", () => {
  it("GET lista propuesta y postular_solicitada, con el estado en cada fila", () => {
    const q = sql.find((x) => x.startsWith("select"))!;
    expect(q).toMatch(/select id, estado,/);
    expect(q).toContain("where estado in ('propuesta', 'postular_solicitada')");
    // Las solicitadas van primero: el límite de 30 no puede dejar fuera una vacante antigua que se pidió con Postular.
    expect(q).toContain("order by (estado = 'postular_solicitada') desc, creado_en desc");
  });

  it("marcar postulada acepta propuesta y postular_solicitada y nada más", () => {
    const q = sql.find((x) => x.includes("set estado = 'postulada'"))!;
    expect(q).toContain("estado in ('propuesta', 'postular_solicitada')");
    expect(q).not.toMatch(/vencida|nueva/);
  });

  it("«devolver» solo mueve postular_solicitada a propuesta", () => {
    const q = sql.find((x) => x.includes("set estado = 'propuesta'"))!;
    expect(q).toContain("and estado = 'postular_solicitada'");
    expect(src).toContain('body?.accion === "devolver"');
    expect(src).toMatch(/accion !== undefined\) return json\(\{ error: "accion no permitida" \}, 400\)/);
  });

  it("no hay DELETE ni otros UPDATE", () => {
    expect(sql.filter((x) => /^update/.test(x))).toHaveLength(2);
    expect(src.toLowerCase()).not.toMatch(/delete from|drop /);
  });
});

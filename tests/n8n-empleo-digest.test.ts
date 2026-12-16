import { describe, expect, it } from "vitest";
import { correr, flujo, leer, nodo } from "./helpers/n8n";

const RUTA = "n8n/empleo-digest-telegram.json";
const f = flujo(RUTA);
const CHAT = { __TELEGRAM_CHAT_ID__: "111" };
const cb = (data: unknown, from = 111, chat = 111) => ({ callback_query: { id: "q1", data, from: { id: from }, message: { chat: { id: chat } } } });
const validar = (u: any, cambios = CHAT) => correr(f, "Code · Validar callback", [u], {}, cambios);

describe("empleo-digest-telegram: estructura y seguridad", () => {
  it("llega inactivo, con cron lun-vie 7:00 pm Bogotá y aviso de errores", () => {
    expect(f.active).toBe(false);
    expect(f.settings.timezone).toBe("America/Bogota");
    expect(f.settings.errorWorkflow).toBe("AvisoErroresN8n1");
    expect(nodo(f, "Cron lun-vie 19:00").parameters.rule.interval[0].expression).toBe("0 19 * * 1-5");
    expect(f.connections["Cron lun-vie 19:00"].main[0][0].node).toBe("Postgres · Vencer vacantes");
    expect(f.connections["Postgres · Vencer vacantes"].main[0][0].node).toBe("Postgres · Top del día");
    expect(nodo(f, "Postgres · Vencer vacantes").parameters.query).toContain("empleo.vencer_vacantes(false)");
  });

  it("el trigger solo recibe callbacks del chat y usuario configurados", () => {
    const t = nodo(f, "Telegram · Botones");
    expect(t.typeVersion).toBeGreaterThanOrEqual(1.4);
    expect(t.parameters.updates).toEqual(["callback_query"]);
    expect(t.parameters.additionalFields).toMatchObject({ chatIds: "__TELEGRAM_CHAT_ID__", userIds: "__TELEGRAM_CHAT_ID__" });
  });

  it("sin secretos, sin chat id real, sin $env, sin HTTP propio ni la app de Next", () => {
    const raw = leer(RUTA);
    expect(raw).not.toMatch(/\d{8,10}:[A-Za-z0-9_-]{30,}|eyJ[\w-]{10,}\.|\$env|localhost|supabase\.co/);
    expect(f.nodes.some((n) => /httpRequest|webhook$/i.test(n.type))).toBe(false);
  });

  it("toda consulta va parametrizada con array y sin expresiones dentro del SQL", () => {
    for (const n of f.nodes.filter((x) => x.type === "n8n-nodes-base.postgres")) {
      expect(n.parameters.query).not.toContain("{{");
      expect(n.parameters.query.startsWith("=")).toBe(false);
      expect(n.parameters.query.toLowerCase()).not.toContain("delete");
      if (n.parameters.query.includes("$1")) expect(n.parameters.options.queryReplacement).toMatch(/^=\{\{ \[.*\] \}\}$/);
    }
  });

  it("los mensajes usan HTML y no llevan la firma de n8n", () => {
    const envios = f.nodes.filter((n) => n.type === "n8n-nodes-base.telegram" && n.parameters.resource !== "callback");
    expect(envios.length).toBeGreaterThan(1);
    for (const n of envios) expect(n.parameters.additionalFields).toMatchObject({ parse_mode: "HTML", appendAttribution: false });
  });
});

describe("callback", () => {
  it.each(["resp", "post", "desc", "lanz"])("acepta %s:42", (a) => {
    expect(validar(cb(`${a}:42`))).toEqual([{ accion: a, id: "42", cqId: "q1" }]);
  });
  it.each(["post:0", "post:-1", "post:1.5", "post:1 or 1=1", "post:1;drop", "post:abc", "post:", "borrar:1", "post:1\n2", "post:12345678901234567890", undefined])("rechaza %j", (d) => {
    expect(validar(cb(d))).toEqual([]);
  });
  it("rechaza otro usuario, otro chat, update sin callback y plantilla sin configurar", () => {
    expect(validar(cb("post:1", 222, 111))).toEqual([]);
    expect(validar(cb("post:1", 111, 222))).toEqual([]);
    expect(validar({ message: { text: "post:1" } })).toEqual([]);
    expect(validar(cb("post:1"), {} as any)).toEqual([]);
  });
});

describe("mensajes del digest", () => {
  const armar = (filas: any[]) => correr(f, "Code · Armar mensajes", filas, {}, CHAT);
  const fila = { id: "7", empresa: "A<b>&Co", titulo: "Dev *_[x]", encaje: 82, cv_sugerido: "CV IA", url: "https://ej.com/oferta",
    notas: "Encaje: 82/100 · Gap: Kubernetes <script> | Formulario: https://jobs.lever.co/a/1/apply | otra" };

  it("un mensaje por vacante, escapado, con formulario y gap", () => {
    const [m, extra] = armar([fila]);
    expect(extra).toBeUndefined();
    expect(m).toMatchObject({ chat_id: "111", id: "7" });
    for (const t of ["A&lt;b&gt;&amp;Co", "Dev *_[x]", "82/100", "CV IA", "https://jobs.lever.co/a/1/apply", "Gap: Kubernetes &lt;script&gt;"]) expect(m.texto).toContain(t);
    expect(m.texto).not.toContain("<script>");
    expect(m.texto).not.toContain("https://ej.com/oferta");
  });
  it("sin Formulario usa url https; sin gap muestra las notas; sin encaje no inventa", () => {
    const [m] = armar([{ ...fila, encaje: null, notas: "Remoto LATAM" }]);
    expect(m.texto).toContain("https://ej.com/oferta");
    expect(m.texto).toContain("Notas: Remoto LATAM");
    expect(m.texto).toContain("Encaje: sin dato");
  });
  it("no ofrece enlaces que no sean https", () => {
    const [m] = armar([{ ...fila, url: "javascript:alert(1)", notas: "Formulario: http://x.com/a" }]);
    expect(m.texto).not.toMatch(/javascript:|Formulario: http:/);
    expect(m.texto).toContain("sin enlace");
  });
  it("sin propuestas manda un solo aviso sin botones", () => {
    const r = armar([{}]);
    expect(r).toHaveLength(1);
    expect(r[0].id).toBeUndefined();
    expect(r[0].texto).toMatch(/no hay propuestas/i);
  });
  it("los cuatro botones llevan solo accion:id, con «Postular» en su propia fila", () => {
    const n = nodo(f, "Telegram · Vacante");
    const filas = n.parameters.inlineKeyboard.rows.map((r: any) => r.row.buttons);
    expect(filas.map((b: any[]) => b.map((x) => x.additionalFields.callback_data))).toEqual([
      ["=lanz:{{ $json.id }}"],
      ["=resp:{{ $json.id }}", "=post:{{ $json.id }}", "=desc:{{ $json.id }}"],
    ]);
    expect(filas[0][0].text).toMatch(/Postular/);
  });
});

describe("respuestas y confirmaciones", () => {
  const otros = { "Code · Validar callback": { accion: "resp", id: "7" } };
  const partir = (v: any) => correr(f, "Code · Partir respuestas", [v], otros, CHAT);
  const des = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

  it("parte en trozos de máximo 4096 sin perder texto ni cortar emojis", () => {
    const largo = "a<&>".repeat(1500) + "x" + "😀".repeat(3000) + "\n" + "fin ".repeat(900);
    const r = partir({ empresa: "E", titulo: "T", respuestas_sugeridas: largo, carta: "Hola\nmundo" });
    expect(r.length).toBeGreaterThan(3);
    for (const m of r) {
      expect(des(m.texto).length).toBeLessThanOrEqual(4096);
      expect(m.texto.isWellFormed()).toBe(true);
      expect(m.chat_id).toBe("111");
    }
    const todo = r.map((m) => des(m.texto)).join("").replace(/\s/g, "");
    expect(todo).toContain(largo.replace(/\s/g, ""));
    expect(todo).toContain("Holamundo");
  });
  it("avisa si no hay textos o la vacante no existe", () => {
    expect(partir({ empresa: "E", titulo: "T" })[0].texto).toMatch(/no tiene respuestas/i);
    expect(partir({})[0].texto).toMatch(/no existe/i);
  });
  it("confirma el cambio y distingue cuando no cambió nada", () => {
    const c = (accion: string, r: any) => correr(f, "Code · Confirmar", [r], { "Code · Validar callback": { accion, id: "7" } }, CHAT)[0].texto;
    expect(c("post", { cambiadas: 1, empresa: "E<" })).toMatch(/Postulada.*E&lt;/);
    expect(c("desc", { cambiadas: 1, empresa: "E" })).toMatch(/Descartada/);
    expect(c("post", { cambiadas: 0, empresa: null })).toMatch(/sin cambios/i);
  });
});

describe("botón Postular (postulación remota)", () => {
  const consulta = (nombre: string) => nodo(f, nombre).parameters.query as string;
  const SOL = "Postgres · Solicitar postulación";

  it("pone la vacante en postular_solicitada solo desde propuesta, nueva o vencida, y nada más", () => {
    const q = consulta(SOL);
    expect(q).toContain("estado = 'postular_solicitada'");
    expect(q).toMatch(/where id = \$1::bigint and estado in \('propuesta', 'nueva', 'vencida'\)/);
    expect(q).not.toMatch(/'postulada'|fecha_postulacion|delete/i);
    expect(nodo(f, SOL).parameters.options.queryReplacement).toBe("={{ [$('Code · Validar callback').first().json.id] }}");
  });

  it("el Switch tiene una salida más (lanz) que va al nodo nuevo y de ahí a la confirmación", () => {
    const sw = nodo(f, "Switch · Acción").parameters.rules.values.map((v: any) => v.conditions.conditions[0].rightValue);
    expect(sw).toEqual(["resp", "post", "desc", "lanz"]);
    expect(f.connections["Switch · Acción"].main[3][0].node).toBe(SOL);
    expect(f.connections[SOL].main[0][0].node).toBe("Code · Confirmar");
  });

  it("Postulé y Descartar también valen sobre una vacante ya solicitada", () => {
    for (const n of ["Postgres · Marcar postulada", "Postgres · Descartar"]) {
      expect(consulta(n)).toContain("estado in ('propuesta', 'nueva', 'vencida', 'postular_solicitada')");
    }
  });

  it("confirma la solicitud, y distingue cuando no cambió nada", () => {
    const c = (r: any) => correr(f, "Code · Confirmar", [r], { "Code · Validar callback": { accion: "lanz", id: "7" } }, CHAT)[0].texto;
    expect(c({ cambiadas: 1, empresa: "E<" })).toMatch(/Solicitada[\s\S]*E&lt;[\s\S]*enlace/);
    expect(c({ cambiadas: 0, empresa: null })).toMatch(/sin cambios/i);
  });

  it("n8n no lanza nada por sí mismo: sin nodos de comandos, SSH ni acceso a Docker", () => {
    expect(f.nodes.some((n) => /executeCommand|\.ssh$|docker/i.test(n.type))).toBe(false);
    expect(leer(RUTA)).not.toMatch(/docker\.sock|docker run|\/var\/run/i);
  });
});

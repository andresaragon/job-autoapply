import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

const WORKFLOW_PATH = resolve(__dirname, "../n8n/job-scout-daily.json");
const README_PATH = resolve(__dirname, "../n8n/README_JOB_SCOUT.md");

describe("n8n Workflow — Job Scout Daily con Gemini Search Grounding", () => {
  const rawJson = readFileSync(WORKFLOW_PATH, "utf-8");
  const workflow = JSON.parse(rawJson);

  it("es un JSON válido con la estructura requerida de n8n", () => {
    expect(workflow).toHaveProperty("name");
    expect(workflow).toHaveProperty("nodes");
    expect(workflow).toHaveProperty("connections");
    expect(workflow).toHaveProperty("settings");
    expect(Array.isArray(workflow.nodes)).toBe(true);
    expect(typeof workflow.connections).toBe("object");
  });

  it("contiene solo los 7 nodos del flujo hacia empleo.vacantes, inactivo y sin webhook", () => {
    expect(workflow.nodes.map((n: { name: string }) => n.name).sort()).toEqual([
      "Code · Normalización y Whitelist ATS",
      "Cron Diario 19:00 COT",
      "Gemini · Búsqueda con Google Search Grounding",
      "Gemini · Extracción Estructurada JSON",
      "HTTP · Validar Enlace ATS Activo",
      "IF · ¿Enlace Activo HTTP 200?",
      "Postgres · Insertar en empleo.vacantes",
    ]);
    expect(workflow.active).toBe(false);
    expect(rawJson).not.toMatch(/job_postings|\/rest\/v1|applications|\$env/);
  });

  it("garantiza consistencia e integridad referencial en todas las conexiones", () => {
    const nodeNames = new Set(workflow.nodes.map((n: { name: string }) => n.name));

    for (const [sourceName, connGroup] of Object.entries(workflow.connections)) {
      expect(
        nodeNames.has(sourceName),
        `El nodo emisor '${sourceName}' en connections no existe en nodes`
      ).toBe(true);

      const mainOutputs = (connGroup as { main: Array<Array<{ node: string }>> }).main;
      expect(Array.isArray(mainOutputs)).toBe(true);

      for (const branch of mainOutputs) {
        if (!Array.isArray(branch)) continue;
        for (const target of branch) {
          expect(
            nodeNames.has(target.node),
            `El nodo receptor '${target.node}' referenciado por '${sourceName}' no existe en nodes`
          ).toBe(true);
        }
      }
    }
  });

  it("usa credenciales de n8n para la clave de Gemini (header) y la base, sin secretos en el JSON", () => {
    expect(rawJson).not.toMatch(/AIza[0-9A-Za-z-_]{35}|eyJ[\w-]{10,}\.|supabase\.co/);
    expect(readFileSync(README_PATH, "utf-8")).not.toMatch(/AIza[0-9A-Za-z-_]{35}|eyJ[\w-]{10,}\./);
    const gemini = workflow.nodes.filter((n: { name: string }) => n.name.startsWith("Gemini"));
    expect(gemini).toHaveLength(2);
    for (const n of gemini) {
      expect(n.parameters.url).not.toContain("key=");
      expect(n.parameters.url).not.toContain("gemini-2.5");
      expect(n.parameters.genericAuthType).toBe("httpHeaderAuth");
      expect(n.credentials.httpHeaderAuth.id).toBe("__CRED_GEMINI__");
      expect(n.parameters.jsonBody).toMatch(/^=\{\{ JSON\.stringify\(/);
    }
  });

  it("inserta en empleo.vacantes parametrizado y solo si la url no existe", () => {
    const n = workflow.nodes.find((x: { type: string }) => x.type === "n8n-nodes-base.postgres");
    const q = n.parameters.query as string;
    expect(q).toContain("insert into empleo.vacantes");
    expect(q).toContain("where not exists");
    expect(q).toContain("'nueva'");
    expect(q).toContain("'sin_confirmar'");
    expect(q).not.toContain("{{");
    expect(n.parameters.options.queryReplacement).toMatch(/^=\{\{ \[.*\] \}\}$/);
  });

  it("no sigue redirecciones con la clave que HTTP Request 4.2 sí lee (anti-SSRF)", () => {
    const http = workflow.nodes.filter((n: { type: string }) => n.type === "n8n-nodes-base.httpRequest");
    expect(http).toHaveLength(3);
    for (const n of http) expect(n.parameters.options.redirect.redirect.followRedirects).toBe(false);
    const validar = http.find((n: { name: string }) => n.name === "HTTP · Validar Enlace ATS Activo");
    expect(validar.parameters.options.response.response.fullResponse).toBe(true);
  });

  it("evalúa estrictamente statusCode 200 sin fallbacks permisivos", () => {
    const ifNode = workflow.nodes.find(
      (n: { name: string }) => n.name === "IF · ¿Enlace Activo HTTP 200?"
    );
    expect(ifNode).toBeDefined();
    const [cond, extra] = ifNode.parameters.conditions.conditions;
    expect(extra).toBeUndefined();
    expect(cond.leftValue).toBe("={{ $json.statusCode }}");
    expect(cond.rightValue).toBe(200);
    expect(cond.operator).toEqual({ type: "number", operation: "equals" });
  });

  describe("Lógica de Normalización y Whitelist ATS (Nodo Code)", () => {
    const codeNode = workflow.nodes.find(
      (n: { name: string }) => n.name === "Code · Normalización y Whitelist ATS"
    );
    expect(codeNode).toBeDefined();
    const jsCode = codeNode.parameters.jsCode as string;

    // Helper para ejecutar el código del nodo en un sandbox controlado simulando n8n
    function runCodeNode(rawCandidatesText: unknown) {
      const $input = {
        first: () => ({
          json: {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: rawCandidatesText,
                    },
                  ],
                },
              },
            ],
          },
        }),
      };

      // Ejecutar la función simulando n8n
      // El task runner de n8n 2.x no expone `URL`: se oculta para reproducirlo.
      const fn = new Function("$input", "URL", jsCode);
      return fn($input, undefined) as Array<{
        json: {
          fuente: string;
          titulo: string;
          empresa: string;
          url: string;
          tipo_ats: string | null;
          remoto: boolean;
          ubicacion: string;
          descripcion: string | null;
          fecha_publicacion: string;
        };
      }>;
    }

    it("filtra y valida URLs pertenecientes a la whitelist (Greenhouse, Lever, Ashby)", () => {
      const mockJobs = [
        {
          titulo: "Senior PL/SQL Engineer",
          empresa: "Database Corp",
          url: "https://boards.greenhouse.io/databasecorp/jobs/12345?gh_src=custom&utm_medium=email#apply",
          remoto: true,
          ubicacion: "Colombia (Remoto)",
          descripcion: "Oracle PL/SQL y migración a Postgres",
        },
        {
          titulo: "AI / RAG Engineer",
          empresa: "AI Scale",
          url: "https://jobs.lever.co/aiscale/9876-uuid?lever-origin=applied",
          remoto: true,
          ubicacion: "Worldwide",
          descripcion: "FastAPI, Text-to-SQL y LangChain",
        },
        {
          titulo: "Database Performance Engineer",
          empresa: "Ashby Client",
          url: "https://jobs.ashbyhq.com/ashbyclient/5544-abc",
          remoto: true,
          ubicacion: "LATAM",
          descripcion: "Optimizacion de queries",
        },
        {
          titulo: "Oferta en Job Board No Autorizado",
          empresa: "LinkedIn Post",
          url: "https://www.linkedin.com/jobs/view/999999",
          remoto: true,
        },
        {
          titulo: "Oferta Phishing",
          empresa: "Malicious",
          url: "https://fake-greenhouse.io.attacker.com/jobs/1",
          remoto: true,
        },
        {
          titulo: "Oferta Presencial en ATS Autorizado",
          empresa: "Office Only",
          url: "https://jobs.lever.co/office/9999",
          remoto: false,
          ubicacion: "Bogotá (Presencial)",
        },
      ];

      const results = runCodeNode(JSON.stringify(mockJobs));

      // Solo deben pasar las 3 de ATS autorizados que sean 100% remotas
      expect(results.length).toBe(3);
      expect(results.every((r) => r.json.remoto === true)).toBe(true);
      expect(results.find((r) => r.json.empresa === "Office Only")).toBeUndefined();

      // 1. Greenhouse: query params y hash eliminados, tipo_ats correcto
      const gh = results.find((r) => r.json.empresa === "Database Corp")?.json;
      expect(gh).toBeDefined();
      expect(gh?.url).toBe("https://boards.greenhouse.io/databasecorp/jobs/12345");
      expect(gh?.tipo_ats).toBe("greenhouse");
      expect(gh?.fuente).toBe("gemini-scout");
      expect(gh?.remoto).toBe(true);
      expect(gh?.fecha_publicacion).toBeDefined();

      // 2. Lever: query param eliminado, tipo_ats correcto
      const lever = results.find((r) => r.json.empresa === "AI Scale")?.json;
      expect(lever).toBeDefined();
      expect(lever?.url).toBe("https://jobs.lever.co/aiscale/9876-uuid");
      expect(lever?.tipo_ats).toBe("lever");
      expect(lever?.remoto).toBe(true);

      // 3. Ashby: tipo_ats correcto
      const ashby = results.find((r) => r.json.empresa === "Ashby Client")?.json;
      expect(ashby).toBeDefined();
      expect(ashby?.url).toBe("https://jobs.ashbyhq.com/ashbyclient/5544-abc");
      expect(ashby?.tipo_ats).toBe("ashby");
      expect(ashby?.remoto).toBe(true);
    });

    it("exige https, sin credenciales ni puerto, y no repite url", () => {
      const j = (url: string) => ({ titulo: "t", empresa: "e", url, remoto: true });
      const r = runCodeNode(JSON.stringify([
        j("http://jobs.lever.co/a/1"), j("ftp://jobs.lever.co/a/2"), j("https://u:p@jobs.lever.co/a/3"),
        j("https://jobs.lever.co:8443/a/4"), j("https://jobs.lever.co\\@evil.com/a/6"), j("https://evil.com?.lever.co/a"), j("https://evil.com#.lever.co"),
        j("https://jobs.lever.co/a/5/?x=1"), j("https://jobs.lever.co/a/5"),
        { titulo: "t", empresa: "e", url: "https://jobs.lever.co/a/sin-remoto" },
        { titulo: "t", empresa: "e", url: "https://jobs.lever.co/a/texto", remoto: "false" },
      ]));
      expect(r.map((x) => x.json.url)).toEqual(["https://jobs.lever.co/a/5"]);
    });

    it("maneja de forma segura JSON corrupto, respuestas nulas o vacías sin arrojar error", () => {
      // Cadena inválida
      expect(runCodeNode("esto no es un json")).toEqual([]);

      // Null
      expect(runCodeNode(null)).toEqual([]);

      // Array vacío
      expect(runCodeNode("[]")).toEqual([]);

      // Objeto sin campos
      expect(runCodeNode("{}")).toEqual([]);

      // Objeto con lista anidada en vacantes
      const nested = {
        vacantes: [
          {
            titulo: "Postgres Architect",
            empresa: "Cloud Inc",
            url: "https://jobs.lever.co/cloudinc/1122",
            remoto: true,
          },
        ],
      };
      const nestedResult = runCodeNode(JSON.stringify(nested));
      expect(nestedResult.length).toBe(1);
      expect(nestedResult[0].json.empresa).toBe("Cloud Inc");
    });
  });
});

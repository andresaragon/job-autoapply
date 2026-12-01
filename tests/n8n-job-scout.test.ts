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

  it("contiene los 13 nodos especificados con sus tipos correctos", () => {
    const expectedNodes = [
      { name: "Cron Diario 19:00 COT", type: "n8n-nodes-base.scheduleTrigger" },
      {
        name: "Webhook · Disparo Manual / Externo",
        type: "n8n-nodes-base.webhook",
      },
      {
        name: "IF · ¿Webhook Autenticado?",
        type: "n8n-nodes-base.if",
      },
      {
        name: "Respond to Webhook · 200 OK",
        type: "n8n-nodes-base.respondToWebhook",
      },
      {
        name: "Respond to Webhook · 401 Unauthorized",
        type: "n8n-nodes-base.respondToWebhook",
      },
      {
        name: "Gemini · Búsqueda con Google Search Grounding",
        type: "n8n-nodes-base.httpRequest",
      },
      {
        name: "Gemini · Extracción Estructurada JSON",
        type: "n8n-nodes-base.httpRequest",
      },
      {
        name: "Code · Normalización y Whitelist ATS",
        type: "n8n-nodes-base.code",
      },
      {
        name: "HTTP · Validar Enlace ATS Activo",
        type: "n8n-nodes-base.httpRequest",
      },
      { name: "IF · ¿Enlace Activo HTTP 200?", type: "n8n-nodes-base.if" },
      {
        name: "Supabase · Upsert en job_postings",
        type: "n8n-nodes-base.httpRequest",
      },
      { name: "IF · ¿Vacante Recién Insertada?", type: "n8n-nodes-base.if" },
      {
        name: "Supabase · Encolar en applications",
        type: "n8n-nodes-base.httpRequest",
      },
    ];

    expect(workflow.nodes.length).toBe(expectedNodes.length);

    for (const exp of expectedNodes) {
      const found = workflow.nodes.find(
        (n: { name: string; type: string }) => n.name === exp.name
      );
      expect(found, `Nodo no encontrado: ${exp.name}`).toBeDefined();
      expect(found.type).toBe(exp.type);
    }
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

  it("soporta doble trigger hacia Gemini Search con autenticación de webhook protegida", () => {
    // 1. Cron dispara directamente a Gemini Search
    const cronConn = workflow.connections["Cron Diario 19:00 COT"]?.main?.[0];
    expect(cronConn).toBeDefined();
    expect(cronConn[0].node).toBe("Gemini · Búsqueda con Google Search Grounding");

    // 2. Webhook debe pasar primero por el nodo IF de autenticación
    const webhookConn =
      workflow.connections["Webhook · Disparo Manual / Externo"]?.main?.[0];
    expect(webhookConn).toBeDefined();
    expect(webhookConn[0].node).toBe("IF · ¿Webhook Autenticado?");

    // 3. Nodo IF rutea a 200 en éxito y a 401 explícito en fallo
    const ifAuthTrue =
      workflow.connections["IF · ¿Webhook Autenticado?"]?.main?.[0];
    expect(ifAuthTrue).toBeDefined();
    expect(ifAuthTrue[0].node).toBe("Respond to Webhook · 200 OK");

    const ifAuthFalse =
      workflow.connections["IF · ¿Webhook Autenticado?"]?.main?.[1];
    expect(ifAuthFalse).toBeDefined();
    expect(ifAuthFalse[0].node).toBe("Respond to Webhook · 401 Unauthorized");

    // 4. Respond 200 continúa la ejecución hacia Gemini Search
    const respond200Conn =
      workflow.connections["Respond to Webhook · 200 OK"]?.main?.[0];
    expect(respond200Conn).toBeDefined();
    expect(respond200Conn[0].node).toBe(
      "Gemini · Búsqueda con Google Search Grounding"
    );

    // 5. Parámetros del webhook y de la respuesta 401
    const webhookNode = workflow.nodes.find(
      (n: { name: string }) => n.name === "Webhook · Disparo Manual / Externo"
    );
    expect(webhookNode).toBeDefined();
    expect(webhookNode.type).toBe("n8n-nodes-base.webhook");
    expect(webhookNode.parameters.httpMethod).toBe("POST");
    expect(webhookNode.parameters.path).toBe("job-scout-trigger");
    expect(webhookNode.parameters.responseMode).toBe("responseNode");

    const node401 = workflow.nodes.find(
      (n: { name: string }) => n.name === "Respond to Webhook · 401 Unauthorized"
    );
    expect(node401).toBeDefined();
    expect(node401.parameters.options?.responseCode).toBe(401);

    // 6. Configuración estricta de validación del secreto en el IF
    const ifAuthNode = workflow.nodes.find(
      (n: { name: string }) => n.name === "IF · ¿Webhook Autenticado?"
    );
    expect(ifAuthNode).toBeDefined();
    const authCond = ifAuthNode.parameters.conditions.string[0];
    expect(authCond.value1).toContain("x-scout-secret");
    expect(authCond.value2).toContain("$env.WORKER_SECRET");
  });

  it("cumple la regla de blindaje de secretos (cero credenciales o URLs reales hardcodeadas)", () => {
    // 1. Prohibido API keys de Google AI Studio (formato AIzaSy...)
    const geminiKeyRegex = /AIza[0-9A-Za-z-_]{35}/;
    expect(geminiKeyRegex.test(rawJson)).toBe(false);

    // 2. Prohibido JWTs / Supabase service role keys (formato eyJ...)
    const jwtRegex = /eyJ[a-zA-Z0-9_-]{10,}\.eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}/;
    expect(jwtRegex.test(rawJson)).toBe(false);

    // 3. Prohibido URLs reales de Supabase en producción
    const supabaseUrlRegex = /https:\/\/[a-z0-9]{15,}\.supabase\.co/;
    expect(supabaseUrlRegex.test(rawJson)).toBe(false);

    // 4. Asegurar que usa las variables $env.* exigidas
    expect(rawJson).toContain("$env.GEMINI_API_KEY");
    expect(rawJson).toContain("$env.SUPABASE_URL");
    expect(rawJson).toContain("$env.SUPABASE_SERVICE_ROLE_KEY");
    expect(rawJson).toContain("$env.SANTIAGO_USER_ID");

    // 5. Verificar que el README tampoco expone secretos reales
    const rawReadme = readFileSync(README_PATH, "utf-8");
    expect(geminiKeyRegex.test(rawReadme)).toBe(false);
    expect(jwtRegex.test(rawReadme)).toBe(false);
    expect(supabaseUrlRegex.test(rawReadme)).toBe(false);
  });

  it("envía la clave de Gemini por header x-goog-api-key y no por query param", () => {
    const geminiNodes = workflow.nodes.filter(
      (n: { name: string }) =>
        n.name.includes("Gemini · Búsqueda") || n.name.includes("Gemini · Extracción")
    );
    expect(geminiNodes.length).toBe(2);

    for (const node of geminiNodes) {
      expect(node.parameters.url).not.toContain("?key=");
      expect(node.parameters.url).not.toContain("GEMINI_API_KEY");
      const headers = node.parameters.headerParameters?.parameters || [];
      const keyHeader = headers.find(
        (h: { name: string; value: string }) => h.name === "x-goog-api-key"
      );
      expect(keyHeader).toBeDefined();
      expect(keyHeader.value).toContain("$env.GEMINI_API_KEY");
    }
  });

  it("configura validación HTTP con fullResponse activo y sin seguir redirecciones (anti-SSRF)", () => {
    const httpNode = workflow.nodes.find(
      (n: { name: string }) => n.name === "HTTP · Validar Enlace ATS Activo"
    );
    expect(httpNode).toBeDefined();
    expect(httpNode.parameters.options?.followRedirects).toBe(false);
    expect(
      httpNode.parameters.options?.response?.response?.fullResponse
    ).toBe(true);
  });

  it("evalúa estrictamente statusCode 200 sin fallbacks permisivos", () => {
    const ifNode = workflow.nodes.find(
      (n: { name: string }) => n.name === "IF · ¿Enlace Activo HTTP 200?"
    );
    expect(ifNode).toBeDefined();
    const cond = ifNode.parameters.conditions.number[0];
    expect(cond.value1).toBe("={{ $json.statusCode }}");
    expect(cond.value2).toBe(200);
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
      const fn = new Function("$input", jsCode);
      return fn($input) as Array<{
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
      expect(gh?.fuente).toBe("gemini_scout");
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

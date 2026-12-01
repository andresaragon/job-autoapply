import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  parseCliArgs,
  sanitizeAppId,
  buildGeminiPrompt,
  extractEmptyFields,
  fillRemainingFieldsWithAI,
  notifyApprovalWebhook,
  fetchNextApplication,
  processApplication,
  GeminiFieldActionSchema,
  GeminiResponseSchema,
} from "../worker/autoapply-playwright.mjs";
import * as workerModule from "../worker/autoapply-playwright.mjs";

const PERFIL_PRUEBA = "Nombre: Ana Pérez\nEmail: ana@example.com\nUbicación: Medellín, Colombia";

describe("Worker Playwright - CLI Argument Parsing", () => {
  it("parsea correctamente con --appId específico", () => {
    const args = parseCliArgs([
      "--appId",
      "550e8400-e29b-41d4-a716-446655440000",
      "--headless",
      "--secret",
      "custom-token-xyz",
    ]);

    expect(args.appId).toBe("550e8400-e29b-41d4-a716-446655440000");
    expect(args.poll).toBe(false);
    expect(args.headless).toBe(true);
    expect(args.secret).toBe("custom-token-xyz");
    expect(args.help).toBe(false);
  });

  it("parsea correctamente el modo continuo --poll con intervalo personalizado", () => {
    const args = parseCliArgs(["--poll", "--interval", "15000"]);

    expect(args.poll).toBe(true);
    expect(args.interval).toBe("15000");
    expect(args.appId).toBeUndefined();
    expect(args.headless).toBe(false);
    expect(args.secret).toBe("local-worker");
  });

  it("permite invocar --help sin necesidad de --appId ni --poll", () => {
    const args = parseCliArgs(["--help"]);

    expect(args.help).toBe(true);
  });

  it("rechaza la ejecución cuando faltan ambos --appId y --poll", () => {
    expect(() => parseCliArgs([])).toThrow(
      /Debe proporcionar --appId <uuid> o habilitar el modo continuo --poll/
    );

    expect(() => parseCliArgs(["--headless"])).toThrow(
      /Debe proporcionar --appId <uuid> o habilitar el modo continuo --poll/
    );
  });
});

describe("Worker Playwright - Sanitización de App ID para Capturas", () => {
  it("mantiene intactos UUIDs y caracteres alfanuméricos seguros", () => {
    const safeUuid = "550e8400-e29b-41d4-a716-446655440000";
    expect(sanitizeAppId(safeUuid)).toBe(safeUuid);
  });

  it("reemplaza caracteres no seguros (barras, dos puntos, espacios, signos) por guiones bajos", () => {
    const dirtyId = "app/id:with spaces*and?symbols#123";
    expect(sanitizeAppId(dirtyId)).toBe("app_id_with_spaces_and_symbols_123");
  });

  it("utiliza fallback 'unknown' si el ID es nulo, indefinido o vacío", () => {
    expect(sanitizeAppId(null)).toBe("unknown");
    expect(sanitizeAppId(undefined)).toBe("unknown");
    expect(sanitizeAppId("")).toBe("unknown");
  });
});

describe("Worker Playwright - Validación Zod de Acciones Gemini", () => {
  it("valida un listado correcto de acciones de campos", () => {
    const rawActions = [
      {
        selector: "#years_experience",
        value: "5+",
        isSelect: false,
      },
      {
        selector: "select[name='remote_pref']",
        value: "Remote",
        isSelect: true,
      },
    ];

    const parsed = GeminiResponseSchema.parse(rawActions);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].selector).toBe("#years_experience");
    expect(parsed[1].isSelect).toBe(true);
  });

  it("aplica valor por defecto `isSelect: false` si no se incluye", () => {
    const action = GeminiFieldActionSchema.parse({
      selector: "textarea[name='cover_note']",
      value: "Experto en Oracle PL/SQL y pipelines de IA.",
    });

    expect(action.isSelect).toBe(false);
  });

  it("rechaza acciones con selector vacío o tipos inválidos", () => {
    expect(() =>
      GeminiFieldActionSchema.parse({
        selector: "",
        value: "test",
      })
    ).toThrow();

    expect(() =>
      GeminiResponseSchema.parse([
        {
          selector: "#valid",
          value: 123, // no string
        },
      ])
    ).toThrow();
  });
});

describe("Worker Playwright - Construcción de Prompt para Gemini", () => {
  it("incluye el perfil del candidato (fallback o personalizado) y detalles de los campos", () => {
    const emptyFields = [
      {
        selector: "#why_us",
        tagName: "textarea",
        type: "textarea",
        name: "why_us",
        id: "why_us",
        label: "¿Por qué quieres trabajar con nosotros?",
        placeholder: "Escribe aquí...",
        isSelect: false,
      },
      {
        selector: "select[name='english_level']",
        tagName: "select",
        type: "select-one",
        name: "english_level",
        id: "",
        label: "Nivel de inglés",
        placeholder: "",
        isSelect: true,
        options: [
          { text: "B1", value: "b1" },
          { text: "B2", value: "b2" },
          { text: "C1", value: "c1" },
        ],
      },
    ];

    const prompt = buildGeminiPrompt(
      emptyFields,
      { jobTitle: "Senior Database / AI Engineer", jobCompany: "TechCorp Global" },
      PERFIL_PRUEBA
    );

    expect(prompt).toContain("Senior Database / AI Engineer en TechCorp Global");
    expect(prompt).toContain(PERFIL_PRUEBA);
    expect(prompt).toContain("#why_us");
    expect(prompt).toContain("select[name='english_level']");
    expect(prompt).toContain('"b2" (B2)');
  });
});

describe("Worker Playwright - Fallback IA y Degradación Controlada (fillRemainingFieldsWithAI)", () => {
  let mockPage: any;

  beforeEach(() => {
    mockPage = {
      fill: vi.fn().mockResolvedValue(undefined),
      selectOption: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValue([]),
    };
  });

  it("degrada controladamente y retorna 0 si no existe GEMINI_API_KEY", async () => {
    const filledCount = await fillRemainingFieldsWithAI(
      mockPage,
      {},
      { apiKey: "" }
    );

    expect(filledCount).toBe(0);
    expect(mockPage.fill).not.toHaveBeenCalled();
    expect(mockPage.selectOption).not.toHaveBeenCalled();
  });

  it("degrada controladamente si no hay campos vacíos detectados", async () => {
    const filledCount = await fillRemainingFieldsWithAI(
      mockPage,
      {},
      {
        apiKey: "fake-key",
        extractFields: vi.fn().mockResolvedValue([]),
      }
    );

    expect(filledCount).toBe(0);
  });

  it("maneja errores de la API de Gemini (cuota 429, timeout) sin abortar ni lanzar error", async () => {
    const mockClient = {
      models: {
        generateContent: vi
          .fn()
          .mockRejectedValue(new Error("429 Resource Exhausted / Rate Limit")),
      },
    };

    const emptyFields = [
      {
        selector: "#salary",
        tagName: "input",
        type: "text",
        name: "salary",
        id: "salary",
        label: "Expectativa salarial",
        isSelect: false,
      },
    ];

    const filledCount = await fillRemainingFieldsWithAI(
      mockPage,
      { candidateProfile: PERFIL_PRUEBA },
      {
        apiKey: "fake-key",
        client: mockClient,
        extractFields: vi.fn().mockResolvedValue(emptyFields),
      }
    );

    expect(filledCount).toBe(0);
    expect(mockPage.fill).not.toHaveBeenCalled();
  });

  it("maneja JSON corrupto o inválido devuelto por el modelo sin fallar", async () => {
    const mockClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: "{ invalid json here",
        }),
      },
    };

    const emptyFields = [
      {
        selector: "#note",
        tagName: "textarea",
        type: "textarea",
        label: "Nota",
        isSelect: false,
      },
    ];

    const filledCount = await fillRemainingFieldsWithAI(
      mockPage,
      { candidateProfile: PERFIL_PRUEBA },
      {
        apiKey: "fake-key",
        client: mockClient,
        extractFields: vi.fn().mockResolvedValue(emptyFields),
      }
    );

    expect(filledCount).toBe(0);
  });

  it("rellena campos de texto y select con éxito cuando Gemini responde válido", async () => {
    const mockAiResponse = JSON.stringify([
      {
        selector: "#experience_summary",
        value: "5+ años optimizando bases de datos y desarrollando RAG.",
        isSelect: false,
      },
      {
        selector: "select[name='availability']",
        value: "immediate",
        isSelect: true,
      },
    ]);

    const mockClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: mockAiResponse,
        }),
      },
    };

    const emptyFields = [
      {
        selector: "#experience_summary",
        tagName: "textarea",
        type: "textarea",
        label: "Experiencia",
        isSelect: false,
      },
      {
        selector: "select[name='availability']",
        tagName: "select",
        type: "select-one",
        label: "Disponibilidad",
        isSelect: true,
      },
    ];

    const filledCount = await fillRemainingFieldsWithAI(
      mockPage,
      { jobTitle: "Lead Engineer", candidateProfile: PERFIL_PRUEBA },
      {
        apiKey: "fake-key",
        client: mockClient,
        extractFields: vi.fn().mockResolvedValue(emptyFields),
      }
    );

    expect(filledCount).toBe(2);
    expect(mockPage.fill).toHaveBeenCalledWith(
      "#experience_summary",
      "5+ años optimizando bases de datos y desarrollando RAG."
    );
    expect(mockPage.selectOption).toHaveBeenCalledWith(
      "select[name='availability']",
      "immediate"
    );
  });

  it("continúa con los siguientes campos si uno individual falla al rellenarse en el DOM", async () => {
    mockPage.fill
      .mockRejectedValueOnce(new Error("Element not interactable"))
      .mockResolvedValueOnce(undefined);

    const mockAiResponse = JSON.stringify([
      {
        selector: "#broken_field",
        value: "Fail",
        isSelect: false,
      },
      {
        selector: "#working_field",
        value: "Success",
        isSelect: false,
      },
    ]);

    const mockClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: mockAiResponse,
        }),
      },
    };

    const filledCount = await fillRemainingFieldsWithAI(
      mockPage,
      { candidateProfile: PERFIL_PRUEBA },
      {
        apiKey: "fake-key",
        client: mockClient,
        extractFields: vi.fn().mockResolvedValue([{ selector: "#broken_field" }, { selector: "#working_field" }]),
      }
    );

    expect(filledCount).toBe(1);
    expect(mockPage.fill).toHaveBeenCalledTimes(2);
  });
});

describe("Worker Playwright - Webhook de Aprobación Human-In-The-Loop", () => {
  it("envía payload JSON al webhook cuando está configurado", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
    });
    vi.stubGlobal("fetch", mockFetch);

    await notifyApprovalWebhook(
      {
        application_id: "test-app-id",
        jobTitle: "Software Engineer",
        jobCompany: "Globex",
        targetUrl: "https://jobs.example.com/apply",
        aiFieldsCount: 2,
        screenshotPath: "tmp_review_test-app-id.png",
        status: "awaiting_human_submit",
      },
      "https://n8n.internal.net/webhook/review"
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("https://n8n.internal.net/webhook/review");
    expect(init.method).toBe("POST");
    const sentBody = JSON.parse(init.body);
    expect(sentBody.status).toBe("awaiting_human_submit");
    expect(sentBody.application_id).toBe("test-app-id");
  });

  it("no lanza error si el webhook falla o lanza excepción de red", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("Network timeout"));
    vi.stubGlobal("fetch", mockFetch);

    await expect(
      notifyApprovalWebhook({ application_id: "test" }, "https://broken-url.com")
    ).resolves.not.toThrow();
  });
});

describe("Worker Playwright - Consulta de Siguiente Oferta (fetchNextApplication)", () => {
  it("extrae application_id y locked_at cuando el endpoint responde 200 con JSON válido", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({
        application_id: "app-uuid-999",
        locked_at: "2026-11-23T20:00:00.000Z",
      }),
    });
    vi.stubGlobal("fetch", mockFetch);

    const claim = await fetchNextApplication("http://localhost:3000", "secret-token");
    expect(claim).toEqual({
      application_id: "app-uuid-999",
      locked_at: "2026-11-23T20:00:00.000Z",
    });
  });

  it("devuelve null cuando el endpoint responde 204 o 404 (sin tareas pendientes)", async () => {
    const mockFetch204 = vi.fn().mockResolvedValue({
      status: 204,
      ok: true,
    });
    vi.stubGlobal("fetch", mockFetch204);

    const nextId204 = await fetchNextApplication("http://localhost:3000", "secret-token");
    expect(nextId204).toBeNull();

    const mockFetch404 = vi.fn().mockResolvedValue({
      status: 404,
      ok: false,
    });
    vi.stubGlobal("fetch", mockFetch404);

    const nextId404 = await fetchNextApplication("http://localhost:3000", "secret-token");
    expect(nextId404).toBeNull();
  });

  it("devuelve null y maneja fallos de red sin lanzar excepción", async () => {
    const mockFetchFail = vi.fn().mockRejectedValue(new Error("Connection refused"));
    vi.stubGlobal("fetch", mockFetchFail);

    const nextId = await fetchNextApplication("http://localhost:3000", "secret-token");
    expect(nextId).toBeNull();
  });
});

describe("Worker Playwright - Perfil del candidato (sin datos fijos)", () => {
  it("no exporta un perfil por defecto con datos personales", () => {
    expect("DEFAULT_CANDIDATE_PROFILE" in workerModule).toBe(false);
  });

  it("sin perfil del dueño no consulta a Gemini ni rellena nada", async () => {
    const mockPage = { fill: vi.fn(), selectOption: vi.fn(), evaluate: vi.fn().mockResolvedValue([]) };
    const generateContent = vi.fn();
    for (const meta of [{}, { candidateProfile: "" }, { candidateProfile: "   " }]) {
      const filled = await fillRemainingFieldsWithAI(mockPage, meta, {
        apiKey: "fake-key",
        client: { models: { generateContent } },
        extractFields: vi.fn().mockResolvedValue([{ selector: "#why", tagName: "textarea", type: "textarea", label: "Why?", isSelect: false }]),
      });
      expect(filled).toBe(0);
    }
    expect(generateContent).not.toHaveBeenCalled();
    expect(mockPage.fill).not.toHaveBeenCalled();
  });

  it("usa el perfil que devuelve la API para el prompt de Gemini", async () => {
    const mockPage = { fill: vi.fn().mockResolvedValue(undefined), selectOption: vi.fn(), evaluate: vi.fn().mockResolvedValue([]) };
    const generateContent = vi.fn().mockResolvedValue({ text: "[]" });
    await fillRemainingFieldsWithAI(mockPage, { candidateProfile: PERFIL_PRUEBA }, {
      apiKey: "fake-key",
      client: { models: { generateContent } },
      extractFields: vi.fn().mockResolvedValue([{ selector: "#why", tagName: "textarea", type: "textarea", label: "Why?", isSelect: false }]),
    });
    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(generateContent.mock.calls[0][0])).toContain("Ana Pérez");
  });
});

describe("Worker Playwright - Flujo de Proceso Completo (processApplication)", () => {
  it("orquesta navegación, inyección determinista, IA, captura y webhook sin enviar formulario", async () => {
    const mockPage = {
      goto: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValue([]),
      screenshot: vi.fn().mockResolvedValue(undefined),
      fill: vi.fn().mockResolvedValue(undefined),
      selectOption: vi.fn().mockResolvedValue(undefined),
    };

    const mockContext = {
      newPage: vi.fn().mockResolvedValue(mockPage),
    };

    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/api/worker/autofill")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            applicationId: "test-app-123",
            jobTitle: "Senior PL/SQL Engineer",
            jobCompany: "Oracle Partners",
            lockedAt: "2026-11-23T20:00:00.000Z",
            payload: {
              ats: "greenhouse",
              targetUrl: "https://boards.greenhouse.io/partner/jobs/12345",
              fields: [{ field: "Nombre", selector: "#first_name", value: "Santiago" }],
              script: "(() => { console.log('autofill script'); })();",
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", mockFetch);

    const result = await processApplication("test-app-123", mockContext as any, {
      appBaseUrl: "http://localhost:3000",
      workerSecret: "token-abc",
      headless: true,
      lockedAt: "2026-11-23T20:00:00.000Z",
      aiDeps: {
        apiKey: "", // sin key para testear flujo determinista
      },
    });

    expect(result.success).toBe(true);
    expect(result.applicationId).toBe("test-app-123");
    expect(result.screenshotPath).toBe("tmp_review_test-app-123.png");
    expect(mockPage.goto).toHaveBeenCalledWith(
      "https://boards.greenhouse.io/partner/jobs/12345",
      { waitUntil: "domcontentloaded" }
    );
    expect(mockPage.evaluate).toHaveBeenCalledWith(
      "(() => { console.log('autofill script'); })();"
    );
    expect(mockPage.screenshot).toHaveBeenCalledWith({
      path: "tmp_review_test-app-123.png",
      fullPage: true,
    });

    // Validar callback de liberación en /api/worker/done con fencing token locked_at
    const doneCall = (
      mockFetch.mock.calls as Array<[string, RequestInit]>
    ).find(([url]) => String(url).includes("/api/worker/done"));
    expect(doneCall).toBeDefined();
    expect(doneCall?.[1]?.method).toBe("POST");
    expect(
      (doneCall?.[1]?.headers as Record<string, string>)?.[
        "x-worker-secret"
      ]
    ).toBe("token-abc");
    expect(JSON.parse(String(doneCall?.[1]?.body))).toEqual({
      application_id: "test-app-123",
      locked_at: "2026-11-23T20:00:00.000Z",
    });
  });
});

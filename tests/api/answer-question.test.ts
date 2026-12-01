import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeDb, installRateLimitRpc, type FakeDb } from "../helpers/fakeSupabase";

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  gemini: vi.fn(),
}));

vi.mock("@/lib/supabase/server", async () => {
  const m = await import("../helpers/fakeSupabase");
  return {
    createClient: async () => m.fakeClient(h.db),
    createServiceClient: () => m.fakeClient(h.db),
  };
});

vi.mock("@/lib/gemini", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gemini")>();
  return {
    ...actual,
    generateWithGemini: h.gemini,
  };
});

import { POST } from "@/app/api/worker/answer-question/route";

const USER = { id: "user-1", email: "user@example.com" };

const req = (body: unknown) =>
  new NextRequest("http://localhost/api/worker/answer-question", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

function seed(user: typeof USER | null = USER) {
  h.db = createFakeDb(
    {
      resumes: [{ id: "cv-1", user_id: USER.id, contenido_base: "Mi experiencia en Node y SQL" }],
    },
    user
  );
  installRateLimitRpc(h.db);
}

beforeEach(() => {
  seed();
  h.gemini.mockResolvedValue({
    text: "Tengo 5 años de experiencia en SQL.",
    inputTokens: 15,
    outputTokens: 10,
    latencyMs: 120,
  });
});

describe("POST /api/worker/answer-question — Autenticación y validación", () => {
  it("401 si no está autenticado", async () => {
    seed(null);
    const res = await POST(req({ resumeId: "cv-1", question: "¿Años de experiencia?" }));
    expect(res.status).toBe(401);
  });

  it("400 si el cuerpo no es JSON válido", async () => {
    const res = await POST(req("cuerpo-no-json"));
    expect(res.status).toBe(400);
  });

  it("400 si falta resumeId o question", async () => {
    expect((await POST(req({ resumeId: "cv-1" }))).status).toBe(400);
    expect((await POST(req({ question: "¿Años?" }))).status).toBe(400);
  });

  it("404 si el CV no existe o pertenece a otro usuario (usando contenido_base)", async () => {
    h.db.tables.resumes[0].user_id = "otro-usuario";
    const res = await POST(req({ resumeId: "cv-1", question: "¿Años de experiencia?" }));
    expect(res.status).toBe(404);
  });
});

describe("POST /api/worker/answer-question — Rate limiting y generación", () => {
  it("200 con respuesta generada si la consulta es válida", async () => {
    const res = await POST(req({ resumeId: "cv-1", question: "¿Cuántos años de SQL tienes?" }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.answer).toBe("Tengo 5 años de experiencia en SQL.");
    expect(data.tokens_entrada).toBe(15);
    expect(data.tokens_salida).toBe(10);
    expect(h.gemini).toHaveBeenCalledTimes(1);
    const prompt = h.gemini.mock.calls[0][0];
    expect(prompt).toContain("Mi experiencia en Node y SQL");
    expect(prompt).toContain("¿Cuántos años de SQL tienes?");
  });

  it("429 cuando excede el límite de peticiones de rate limit", async () => {
    for (let i = 0; i < 20; i++) {
      const okRes = await POST(req({ resumeId: "cv-1", question: `Pregunta ${i}` }));
      expect(okRes.status).toBe(200);
    }
    // La petición 21 debe ser bloqueada por rate limit
    const blockedRes = await POST(req({ resumeId: "cv-1", question: "Pregunta 21" }));
    expect(blockedRes.status).toBe(429);
  });
});

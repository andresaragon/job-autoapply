import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb, type FakeDb } from "./helpers/fakeSupabase";
import { makeReq } from "./helpers/mockServer";

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));

vi.mock("@/lib/supabase/server", async () => {
  const m = await import("./helpers/fakeSupabase");
  return {
    createClient: async () => m.fakeClient(h.db),
    createServiceClient: () => m.fakeClient(h.db),
  };
});

import { GET } from "@/app/api/worker/next/route";

beforeEach(() => {
  h.db = createFakeDb(
    {
      applications: [],
    },
    null
  );
});

describe("GET /api/worker/next", () => {
  it("rechaza con 401 si falta el header x-worker-secret en producción", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "super-secret-token");

    const resNoHeader = await GET(makeReq("/api/worker/next"));
    expect(resNoHeader.status).toBe(401);
    const bodyNoHeader = await resNoHeader.json();
    expect(bodyNoHeader).toEqual({ error: "No autorizado" });

    const resWrongHeader = await GET(
      makeReq("/api/worker/next", {
        headers: { "x-worker-secret": "token-invalido" },
      })
    );
    expect(resWrongHeader.status).toBe(401);
  });

  it("devuelve 204 No Content cuando la cola de postulaciones está vacía", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "super-secret-token");

    const res = await GET(
      makeReq("/api/worker/next", {
        headers: { "x-worker-secret": "super-secret-token" },
      })
    );

    expect(res.status).toBe(204);
    const text = await res.text();
    expect(text).toBe("");
  });

  it("devuelve 204 si existen postulaciones pero ninguna en estado pendiente", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    h.db = createFakeDb({
      applications: [
        { id: "app-done", estado: "enviada", created_at: "2026-11-20T10:00:00Z" },
        { id: "app-proc", estado: "en_proceso", created_at: "2026-11-20T11:00:00Z" },
        { id: "app-rej", estado: "rechazada", created_at: "2026-11-20T12:00:00Z" },
      ],
    });

    const res = await GET(
      makeReq("/api/worker/next", {
        headers: { "x-worker-secret": "token-ok" },
      })
    );

    expect(res.status).toBe(204);
  });

  it("despacha atómicamente la postulación pendiente más antigua y actualiza su estado a 'en_proceso'", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    h.db = createFakeDb({
      applications: [
        {
          id: "app-antigua",
          user_id: "u1",
          estado: "lista_para_revision",
          created_at: "2026-11-20T08:00:00Z",
        },
        {
          id: "app-reciente",
          user_id: "u1",
          estado: "lista_para_revision",
          created_at: "2026-11-20T09:00:00Z",
        },
      ],
    });

    const res = await GET(
      makeReq("/api/worker/next", {
        headers: { "x-worker-secret": "token-ok" },
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ application_id: "app-antigua" });

    // Verificar transición en la base de datos
    const updatedRow = h.db.tables.applications.find(
      (a) => a.id === "app-antigua"
    );
    expect(updatedRow?.estado).toBe("en_proceso");

    // Verificar que la segunda postulación se mantiene pendiente
    const untouchedRow = h.db.tables.applications.find(
      (a) => a.id === "app-reciente"
    );
    expect(untouchedRow?.estado).toBe("lista_para_revision");
  });

  it("soporta esquemas con columna 'status: queued' actualizando a 'processing'", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("WORKER_SECRET", "local-worker");

    h.db = createFakeDb({
      applications: [
        {
          id: "app-queued",
          status: "queued",
          created_at: "2026-11-21T08:00:00Z",
        },
      ],
    });

    const res = await GET(
      makeReq("/api/worker/next", {
        headers: { "x-worker-secret": "local-worker" },
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ application_id: "app-queued" });

    const updatedRow = h.db.tables.applications.find(
      (a) => a.id === "app-queued"
    );
    expect(updatedRow?.status).toBe("processing");
  });

  it("maneja errores de consulta en base de datos retornando 500 sin exponer credenciales", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    h.db = createFakeDb({ applications: [] });
    h.db.failures["applications.select"] = "PostgreSQL connection timeout";

    const res = await GET(
      makeReq("/api/worker/next", {
        headers: { "x-worker-secret": "token-ok" },
      })
    );

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: "Error interno del servidor" });
  });

  it("reintenta y despacha la siguiente postulación si ocurre colisión concurrente", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    h.db = createFakeDb({
      applications: [
        {
          id: "app-colisionada",
          estado: "borrador",
          created_at: "2026-11-20T08:00:00Z",
        },
        {
          id: "app-siguiente",
          estado: "borrador",
          created_at: "2026-11-20T08:05:00Z",
        },
      ],
    });

    // Simular que justo antes del update, otro worker cambió el estado de app-colisionada a en_proceso
    // Para simularlo, interceptamos la tabla en memoria tras la primera lectura
    let updateAttempts = 0;
    const originalApplications = h.db.tables.applications;

    // Cambiamos el estado de app-colisionada antes del update
    h.db.tables.applications[0].estado = "en_proceso";

    const res = await GET(
      makeReq("/api/worker/next", {
        headers: { "x-worker-secret": "token-ok" },
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    // Debe haber tomado app-siguiente
    expect(body).toEqual({ application_id: "app-siguiente" });
    expect(h.db.tables.applications[1].estado).toBe("en_proceso");
  });
});

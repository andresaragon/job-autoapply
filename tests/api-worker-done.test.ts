import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb, type FakeDb } from "./helpers/fakeSupabase";
import { makeReq } from "./helpers/mockServer";

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
}));

vi.mock("@/lib/supabase/server", async () => {
  const m = await import("./helpers/fakeSupabase");
  return {
    createClient: async () => m.fakeClient(h.db),
    createServiceClient: () => m.fakeClient(h.db),
  };
});

import { POST } from "@/app/api/worker/done/route";

beforeEach(() => {
  h.db = createFakeDb({
    applications: [],
  });
});

describe("POST /api/worker/done", () => {
  const validUuid = "11111111-2222-3333-4444-555555555555";

  it("rechaza con 401 si falta el header x-worker-secret en producción", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "super-secret-token");

    const res = await POST(
      makeReq("/api/worker/done", {
        method: "POST",
        body: { application_id: validUuid, locked_at: "2026-11-23T20:00:00.000Z" },
      })
    );

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body).toEqual({ error: "No autorizado" });
  });

  it("rechaza con 400 si el body es inválido, el UUID es malformado o falta locked_at", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    const resMalformed = await POST(
      makeReq("/api/worker/done", {
        method: "POST",
        headers: { "x-worker-secret": "token-ok" },
        body: { application_id: "no-es-un-uuid", locked_at: "2026-11-23T20:00:00.000Z" },
      })
    );
    expect(resMalformed.status).toBe(400);

    const resMissingLockedAt = await POST(
      makeReq("/api/worker/done", {
        method: "POST",
        headers: { "x-worker-secret": "token-ok" },
        body: { application_id: validUuid },
      })
    );
    expect(resMissingLockedAt.status).toBe(400);

    const resEmptyLockedAt = await POST(
      makeReq("/api/worker/done", {
        method: "POST",
        headers: { "x-worker-secret": "token-ok" },
        body: { application_id: validUuid, locked_at: "" },
      })
    );
    expect(resEmptyLockedAt.status).toBe(400);

    const resNoBody = await POST(
      makeReq("/api/worker/done", {
        method: "POST",
        headers: { "x-worker-secret": "token-ok" },
        body: {},
      })
    );
    expect(resNoBody.status).toBe(400);
  });

  it("devuelve 404 si la postulación no existe o no está en 'en_proceso'", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    h.db = createFakeDb({
      applications: [
        {
          id: validUuid,
          estado: "lista_para_revision",
          locked_at: null,
        },
      ],
    });

    const res = await POST(
      makeReq("/api/worker/done", {
        method: "POST",
        headers: { "x-worker-secret": "token-ok" },
        body: { application_id: validUuid, locked_at: "2026-11-23T20:00:00.000Z" },
      })
    );

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toContain("Postulación no encontrada");
  });

  it("libera locked_at a null manteniendo estado = 'en_proceso' ante ejecución exitosa (200 OK)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    const currentLease = new Date().toISOString();

    h.db = createFakeDb({
      applications: [
        {
          id: validUuid,
          estado: "en_proceso",
          locked_at: currentLease,
        },
      ],
    });

    const res = await POST(
      makeReq("/api/worker/done", {
        method: "POST",
        headers: { "x-worker-secret": "token-ok" },
        body: { application_id: validUuid, locked_at: currentLease },
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, application_id: validUuid });

    const updatedRow = h.db.tables.applications.find((a) => a.id === validUuid);
    expect(updatedRow?.estado).toBe("en_proceso");
    expect(updatedRow?.locked_at).toBeNull();
  });

  it("protege contra carreras si el lease expiró: no libera si locked_at no coincide (fencing token)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    const oldLeaseTimestamp = "2026-11-23T18:00:00.000Z";
    const newerWorkerLease = "2026-11-23T18:16:00.000Z";

    h.db = createFakeDb({
      applications: [
        {
          id: validUuid,
          estado: "en_proceso",
          locked_at: newerWorkerLease, // Reclamado por otro worker
        },
      ],
    });

    // Worker previo intenta liberar con su timestamp viejo
    const res = await POST(
      makeReq("/api/worker/done", {
        method: "POST",
        headers: { "x-worker-secret": "token-ok" },
        body: {
          application_id: validUuid,
          locked_at: oldLeaseTimestamp,
        },
      })
    );

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toContain("Postulación no encontrada");

    // El lock del nuevo worker se mantiene intacto
    const row = h.db.tables.applications.find((a) => a.id === validUuid);
    expect(row?.locked_at).toBe(newerWorkerLease);
    expect(row?.estado).toBe("en_proceso");
  });

  it("libera exitosamente cuando el fencing token locked_at coincide exactamente", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    const currentLease = "2026-11-23T20:00:00.000Z";

    h.db = createFakeDb({
      applications: [
        {
          id: validUuid,
          estado: "en_proceso",
          locked_at: currentLease,
        },
      ],
    });

    const res = await POST(
      makeReq("/api/worker/done", {
        method: "POST",
        headers: { "x-worker-secret": "token-ok" },
        body: {
          application_id: validUuid,
          locked_at: currentLease,
        },
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, application_id: validUuid });

    const row = h.db.tables.applications.find((a) => a.id === validUuid);
    expect(row?.locked_at).toBeNull();
  });

  it("devuelve 500 ante fallos inesperados de base de datos", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    h.db = createFakeDb({ applications: [] });
    h.db.failures["applications.update"] = "Database connection severed";

    const res = await POST(
      makeReq("/api/worker/done", {
        method: "POST",
        headers: { "x-worker-secret": "token-ok" },
        body: { application_id: validUuid, locked_at: "2026-11-23T20:00:00.000Z" },
      })
    );

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: "Error interno del servidor" });
  });
});

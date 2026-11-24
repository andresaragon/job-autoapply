import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb, type FakeDb } from "./helpers/fakeSupabase";
import { makeReq } from "./helpers/mockServer";

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  onBeforeUpdate: null as ((table: string, payload: unknown) => void) | null,
}));

function wrapClient(client: any) {
  const origFrom = client.from.bind(client);
  client.from = (table: string) => {
    const q = origFrom(table);
    const origUpdate = q.update.bind(q);
    q.update = (payload: any) => {
      if (h.onBeforeUpdate) {
        h.onBeforeUpdate(table, payload);
      }
      return origUpdate(payload);
    };
    return q;
  };
  return client;
}

vi.mock("@/lib/supabase/server", async () => {
  const m = await import("./helpers/fakeSupabase");
  return {
    createClient: async () => wrapClient(m.fakeClient(h.db)),
    createServiceClient: () => wrapClient(m.fakeClient(h.db)),
  };
});

import { GET } from "@/app/api/worker/next/route";

beforeEach(() => {
  h.onBeforeUpdate = null;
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
        { id: "app-proc", estado: "en_proceso", created_at: new Date().toISOString() },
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
    expect(body.application_id).toBe("app-antigua");
    expect(typeof body.locked_at).toBe("string");
    expect(Number.isNaN(Date.parse(body.locked_at))).toBe(false);

    // Verificar transición en la base de datos y estampilla locked_at
    const updatedRow = h.db.tables.applications.find(
      (a) => a.id === "app-antigua"
    );
    expect(updatedRow?.estado).toBe("en_proceso");
    expect(typeof updatedRow?.locked_at).toBe("string");
    expect(Number.isNaN(Date.parse(updatedRow?.locked_at as string))).toBe(false);

    // Verificar que la segunda postulación se mantiene pendiente
    const untouchedRow = h.db.tables.applications.find(
      (a) => a.id === "app-reciente"
    );
    expect(untouchedRow?.estado).toBe("lista_para_revision");
    expect(untouchedRow?.locked_at).toBeUndefined();
  });

  it("soporta despacho de postulaciones en estado 'borrador' hacia 'en_proceso'", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("WORKER_SECRET", "local-worker");

    h.db = createFakeDb({
      applications: [
        {
          id: "app-borrador",
          estado: "borrador",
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
    expect(body.application_id).toBe("app-borrador");
    expect(typeof body.locked_at).toBe("string");

    const updatedRow = h.db.tables.applications.find(
      (a) => a.id === "app-borrador"
    );
    expect(updatedRow?.estado).toBe("en_proceso");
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

  it("reintenta y despacha la siguiente postulación si ocurre colisión concurrente real", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    h.db = createFakeDb({
      applications: [
        {
          id: "app-colisionada",
          estado: "lista_para_revision",
          created_at: "2026-11-20T08:00:00Z",
        },
        {
          id: "app-siguiente",
          estado: "lista_para_revision",
          created_at: "2026-11-20T08:05:00Z",
        },
      ],
    });

    let updateAttempts = 0;
    // Interceptar el UPDATE para simular una carrera concurrente auténtica:
    // En el intento 1, después del SELECT (que seleccionó app-colisionada) pero antes
    // de aplicar el UPDATE condicional de bloqueo, otro worker gana el lock y cambia el estado a 'en_proceso'.
    h.onBeforeUpdate = (table, payload) => {
      if (
        table === "applications" &&
        (payload as { estado?: string })?.estado === "en_proceso"
      ) {
        updateAttempts++;
        if (updateAttempts === 1) {
          h.db.tables.applications[0].estado = "en_proceso";
        }
      }
    };

    const res = await GET(
      makeReq("/api/worker/next", {
        headers: { "x-worker-secret": "token-ok" },
      })
    );

    // Debe haber ejecutado exactamente 2 intentos de actualización (intento 1 colisionó, intento 2 ganó)
    expect(updateAttempts).toBe(2);
    expect(res.status).toBe(200);
    const body = await res.json();
    // Debe haber tomado app-siguiente
    expect(body.application_id).toBe("app-siguiente");
    expect(typeof body.locked_at).toBe("string");
    expect(h.db.tables.applications[0].estado).toBe("en_proceso");
    expect(h.db.tables.applications[1].estado).toBe("en_proceso");
  });

  it("recupera postulaciones huérfanas en 'en_proceso' con antigüedad de locked_at > 15 minutos y las despacha", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    // Registro huérfano: creado hace 3 días, pero con locked_at de hace 20 minutos
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    const twentyMinsAgo = new Date(Date.now() - 20 * 60 * 1000).toISOString();

    // Registro activo reciente: creado hace 3 días, pero recién reclamado hace 3 minutos (locked_at reciente)
    const threeMinsAgo = new Date(Date.now() - 3 * 60 * 1000).toISOString();

    h.db = createFakeDb({
      applications: [
        {
          id: "app-huerfana",
          estado: "en_proceso",
          created_at: threeDaysAgo,
          locked_at: twentyMinsAgo,
        },
        {
          id: "app-activa-reciente",
          estado: "en_proceso",
          created_at: threeDaysAgo,
          locked_at: threeMinsAgo,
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
    expect(body.application_id).toBe("app-huerfana");
    expect(typeof body.locked_at).toBe("string");

    // La postulación huérfana volvió a circular, fue reclamada y recibió un nuevo locked_at reciente
    const huerfanaRow = h.db.tables.applications.find(
      (a) => a.id === "app-huerfana"
    );
    expect(huerfanaRow?.estado).toBe("en_proceso");
    expect(typeof huerfanaRow?.locked_at).toBe("string");
    expect(huerfanaRow?.locked_at).not.toBe(twentyMinsAgo);

    // La postulación activa reciente (creada hace días pero reclamada hace 3 min) NO fue afectada
    const activaRow = h.db.tables.applications.find(
      (a) => a.id === "app-activa-reciente"
    );
    expect(activaRow?.estado).toBe("en_proceso");
    expect(activaRow?.locked_at).toBe(threeMinsAgo);
  });

  it("mantiene en 'en_proceso' postulaciones con created_at antiguo pero locked_at reciente (< 15 min) y devuelve 204", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SECRET", "token-ok");

    // Demuestra que created_at antiguo NO rompe la exclusión mutua:
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    const fiveMinsAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();

    h.db = createFakeDb({
      applications: [
        {
          id: "app-en-curso",
          estado: "en_proceso",
          created_at: fiveDaysAgo,
          locked_at: fiveMinsAgo,
        },
      ],
    });

    const res = await GET(
      makeReq("/api/worker/next", {
        headers: { "x-worker-secret": "token-ok" },
      })
    );

    expect(res.status).toBe(204);
    const text = await res.text();
    expect(text).toBe("");

    const row = h.db.tables.applications.find((a) => a.id === "app-en-curso");
    expect(row?.estado).toBe("en_proceso");
    expect(row?.locked_at).toBe(fiveMinsAgo);
  });
});

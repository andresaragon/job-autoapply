import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";

// Estados válidos para despacho según el esquema canónico (supabase/schema.sql)
const PENDING_ESTADOS = ["lista_para_revision", "borrador"] as const;

// Antigüedad máxima para considerar una postulación huérfana en 'en_proceso' (15 minutos)
const STALE_LOCK_TIMEOUT_MS = 15 * 60 * 1000;

export async function GET(req: NextRequest) {
  try {
    const configuredSecret =
      process.env.WORKER_SECRET || process.env.N8N_WEBHOOK_SECRET;
    const workerSecret =
      req.headers.get("x-worker-secret") ||
      req.nextUrl?.searchParams?.get("secret");

    const isWorkerAuth = Boolean(
      (configuredSecret && workerSecret === configuredSecret) ||
      (process.env.NODE_ENV !== "production" &&
        (workerSecret === "local-worker" || !configuredSecret))
    );

    if (!isWorkerAuth) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const supabase = createServiceClient();

    // 0. Recuperación matemáticamente segura de postulaciones huérfanas en 'en_proceso' (> 15 min de locked_at)
    const staleThreshold = new Date(
      Date.now() - STALE_LOCK_TIMEOUT_MS
    ).toISOString();

    const { error: recoveryError } = await supabase
      .from("applications")
      .update({ estado: "lista_para_revision", locked_at: null })
      .eq("estado", "en_proceso")
      .lt("locked_at", staleThreshold);

    if (recoveryError) {
      console.warn(
        "[GET /api/worker/next] Advertencia al recuperar registros huérfanos:",
        recoveryError.message
      );
    }

    // Reintento atómico ante colisión concurrente (máximo 2 intentos)
    for (let attempt = 0; attempt < 2; attempt++) {
      // 1. Buscar el registro más antiguo en estado pendiente
      const { data: rows, error: selectError } = await supabase
        .from("applications")
        .select("id, estado, created_at")
        .in("estado", [...PENDING_ESTADOS])
        .order("created_at", { ascending: true })
        .limit(1);

      if (selectError) {
        console.error(
          "[GET /api/worker/next] Error de base de datos al consultar postulaciones:",
          selectError.message
        );
        return NextResponse.json(
          { error: "Error interno del servidor" },
          { status: 500 }
        );
      }

      if (!rows || rows.length === 0) {
        return new NextResponse(null, { status: 204 });
      }

      const candidate = rows[0] as { id: string; estado: string };

      // 2. Bloqueo optimista atómico con condición sobre el estado previo y fijación de locked_at
      const currentStatus = candidate.estado;
      const nowIso = new Date().toISOString();

      const { data: updated, error: updateError } = await supabase
        .from("applications")
        .update({ estado: "en_proceso", locked_at: nowIso })
        .eq("id", candidate.id)
        .eq("estado", currentStatus)
        .select("id, locked_at")
        .single();

      if (!updateError && updated && updated.id) {
        return NextResponse.json({
          application_id: String(updated.id),
          locked_at: String(updated.locked_at || nowIso),
        });
      }

      // Si el error no es de colisión concurrente (cero filas coincidentes / PGRST116), abortar con 500
      if (
        updateError &&
        updateError.code !== "PGRST116" &&
        !updateError.message?.includes("PGRST116")
      ) {
        console.error(
          "[GET /api/worker/next] Error de base de datos al actualizar postulación:",
          updateError.message
        );
        return NextResponse.json(
          { error: "Error interno del servidor" },
          { status: 500 }
        );
      }

      console.warn(
        `[GET /api/worker/next] Colisión concurrente detectada en intento ${attempt + 1} para postulación ${candidate.id}. Reintentando...`
      );
    }

    // Si ambos intentos colisionaron con otros workers
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Error interno del servidor";
    console.error("[GET /api/worker/next] Excepción no controlada:", message);
    return NextResponse.json(
      { error: "Error interno del servidor" },
      { status: 500 }
    );
  }
}

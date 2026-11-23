import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";

const PENDING_ESTADOS = ["lista_para_revision", "queued", "pending", "borrador"];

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

    // Reintento atómico ante colisión concurrente (máximo 2 intentos)
    for (let attempt = 0; attempt < 2; attempt++) {
      let candidate: Record<string, unknown> | null = null;
      let statusCol = "estado";

      // 1. Buscar el registro más antiguo en estado pendiente
      const { data: estadoRows, error: estadoError } = await supabase
        .from("applications")
        .select("id, estado, created_at")
        .in("estado", PENDING_ESTADOS)
        .order("created_at", { ascending: true })
        .limit(1);

      if (estadoError) {
        console.error(
          "[GET /api/worker/next] Error de base de datos al consultar postulaciones:",
          estadoError.message
        );
        return NextResponse.json(
          { error: "Error interno del servidor" },
          { status: 500 }
        );
      }

      if (estadoRows && estadoRows.length > 0) {
        candidate = estadoRows[0] as Record<string, unknown>;
        statusCol = "estado";
      } else {
        // Fallback a columna 'status' en esquemas alternos
        const { data: statusRows, error: statusError } = await supabase
          .from("applications")
          .select("id, status, created_at")
          .in("status", ["queued", "pending", "lista_para_revision"])
          .order("created_at", { ascending: true })
          .limit(1);

        if (statusError) {
          console.error(
            "[GET /api/worker/next] Error de base de datos al consultar postulaciones:",
            statusError.message
          );
          return NextResponse.json(
            { error: "Error interno del servidor" },
            { status: 500 }
          );
        }

        if (statusRows && statusRows.length > 0) {
          candidate = statusRows[0] as Record<string, unknown>;
          statusCol = "status";
        }
      }

      // Si no hay candidatos pendientes en la cola
      if (!candidate || !candidate.id) {
        return new NextResponse(null, { status: 204 });
      }

      // 2. Bloqueo optimista atómico con condición sobre el estado previo
      const currentStatus = candidate[statusCol] as string;
      const nextStatus = statusCol === "estado" ? "en_proceso" : "processing";

      const { data: updated, error: updateError } = await supabase
        .from("applications")
        .update({ [statusCol]: nextStatus })
        .eq("id", candidate.id)
        .eq(statusCol, currentStatus)
        .select("id")
        .single();

      if (!updateError && updated && updated.id) {
        return NextResponse.json({ application_id: String(updated.id) });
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

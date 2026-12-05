import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/server";

const doneSchema = z.object({
  // z.guid() conserva la validación laxa de zod 3 (z.uuid() de zod 4 exige versión y variante RFC 9562).
  application_id: z.guid({ message: "application_id debe ser un UUID válido" }),
  locked_at: z
    .string({
      error: (iss) =>
        iss.input === undefined
          ? "locked_at es requerido como fencing token"
          : undefined,
    })
    .min(1, { message: "locked_at no puede estar vacío" }),
});

export async function POST(req: NextRequest) {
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

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { error: "Cuerpo JSON inválido o ausente" },
        { status: 400 }
      );
    }

    const parseResult = doneSchema.safeParse(body);
    if (!parseResult.success) {
      return NextResponse.json(
        {
          error: "Payload inválido",
          details: parseResult.error.issues.map((i) => i.message),
        },
        { status: 400 }
      );
    }

    const { application_id, locked_at } = parseResult.data;
    const supabase = createServiceClient();

    // Liberar lock de ejecución activa: locked_at = null manteniendo estado = 'en_proceso' (espera de revisión humana)
    // El fencing token locked_at es obligatorio y debe coincidir exactamente con el lease adquirido por este worker
    const { data: updated, error: updateError } = await supabase
      .from("applications")
      .update({ locked_at: null })
      .eq("id", application_id)
      .eq("estado", "en_proceso")
      .eq("locked_at", locked_at)
      .select("id")
      .single();

    if (
      updateError &&
      (updateError.code === "PGRST116" ||
        updateError.message?.includes("PGRST116"))
    ) {
      return NextResponse.json(
        {
          error:
            "Postulación no encontrada en estado 'en_proceso' o el lease de ejecución expiró/fue reclamado por otro worker",
        },
        { status: 404 }
      );
    }

    if (updateError) {
      console.error(
        "[POST /api/worker/done] Error de base de datos:",
        updateError.message
      );
      return NextResponse.json(
        { error: "Error interno del servidor" },
        { status: 500 }
      );
    }

    if (!updated) {
      return NextResponse.json(
        {
          error:
            "Postulación no encontrada en estado 'en_proceso' o el lease de ejecución expiró/fue reclamado por otro worker",
        },
        { status: 404 }
      );
    }

    return NextResponse.json({
      ok: true,
      application_id: updated.id,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Error interno del servidor";
    console.error("[POST /api/worker/done] Excepción no controlada:", message);
    return NextResponse.json(
      { error: "Error interno del servidor" },
      { status: 500 }
    );
  }
}

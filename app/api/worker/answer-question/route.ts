import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { generateWithGemini, GEMINI_MODELS } from "@/lib/gemini";

// POST /api/worker/answer-question
// Genera respuestas a preguntas de formularios ATS utilizando el CV base del candidato y Gemini Fast.
export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (!user || authError) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    let body: { resumeId?: string; question?: string };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { error: "Cuerpo de solicitud inválido o no es JSON válido" },
        { status: 400 }
      );
    }

    if (!body || !body.question || !body.resumeId) {
      return NextResponse.json(
        { error: "Faltan parámetros requeridos: resumeId y question" },
        { status: 400 }
      );
    }

    // 1. Rate limiting distribuido a nivel de base de datos vía RPC (§2.D, O-02)
    const { data: allowed, error: rateLimitError } = await supabase.rpc("check_rate_limit", {
      p_user_id: user.id,
      p_action: "ats_answer",
      p_max_requests: 20,
      p_window_seconds: 60,
    });

    if (rateLimitError) {
      console.error("[Rate Limit] Error verificando rate limit:", rateLimitError.message);
      return NextResponse.json(
        { error: "Error de verificación de tasa de peticiones" },
        { status: 500 }
      );
    }

    if (allowed === false) {
      return NextResponse.json(
        { error: "Límite de peticiones excedido (máximo 20 por minuto)" },
        { status: 429 }
      );
    }

    // 2. Consulta con columna real (contenido_base) y validación de propiedad (§2.D)
    const { data: resume, error: resumeError } = await supabase
      .from("resumes")
      .select("contenido_base")
      .eq("id", body.resumeId)
      .eq("user_id", user.id)
      .single();

    if (resumeError || !resume) {
      return NextResponse.json(
        { error: "CV no encontrado o sin autorización" },
        { status: 404 }
      );
    }

    // 3. Estructuración con prefijo invariante primero (para caching implícito en Gemini)
    const invariantPrefix = `Eres un asistente que responde preguntas de formularios de postulación laboral en nombre del candidato.
Responde de forma concisa, verídica y profesional, basándote exclusivamente en el CV del candidato. No inventes experiencia no presente en el CV. Si la información no está en el CV, responde indicándolo honestamente.`;

    const dynamicContext = `CV del candidato:
"""
${resume.contenido_base}
"""

Pregunta del formulario ATS:
"${body.question}"

Respuesta sugerida:`;

    const prompt = `${invariantPrefix}\n\n${dynamicContext}`;

    const geminiResult = await generateWithGemini(prompt, GEMINI_MODELS.FAST, {
      timeoutMs: 15000,
    });

    return NextResponse.json({
      answer: geminiResult.text.trim(),
      tokens_entrada: geminiResult.inputTokens,
      tokens_salida: geminiResult.outputTokens,
    });
  } catch (error: any) {
    const message = error instanceof Error ? error.message : "Error interno del servidor";
    console.error("[API Answer-Question Error]:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

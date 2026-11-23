import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { anthropic, DEFAULT_ANTHROPIC_MODEL } from "@/lib/anthropic";
import {
  DEFAULT_GEMINI_MODEL,
  generateWithGemini,
  parseGeneratedContent,
} from "@/lib/gemini";
import { generateWithOllama, isOllamaAvailable } from "@/lib/ollama";
import type { GenerateContentRequest, GenerateContentResponse } from "@/lib/types";

// POST /api/generate
// Genera CV adaptado y carta de presentación con IA Híbrida:
// Ollama Local (RTX 4060) | Claude Sonnet 5.5 | Google Gemini.
// Cascada unificada y validación estructurada con Zod conforme a la SPEC v3.
export async function POST(req: NextRequest) {
  const overallStart = Date.now();
  const CASCADE_TIMEOUT_MS = 120000; // Presupuesto global de 120 segundos

  try {
    let body: GenerateContentRequest;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { error: "Cuerpo de solicitud inválido o no es JSON válido" },
        { status: 400 }
      );
    }

    if (!body.resumeId || (!body.jobPostingId && !body.jobDescriptionText)) {
      return NextResponse.json(
        { error: "Falta resumeId y (jobPostingId o jobDescriptionText)" },
        { status: 400 }
      );
    }

    const supabase = await createClient();
    const serviceClient = createServiceClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();

    let effectiveUserId: string;

    if (user) {
      effectiveUserId = user.id;
    } else if (process.env.NODE_ENV !== "production") {
      // Modo desarrollo: permite probar desde el dashboard buscando el owner del CV
      const { data: devResume, error: devError } = await serviceClient
        .from("resumes")
        .select("user_id")
        .eq("id", body.resumeId)
        .single();

      if (devError || !devResume) {
        return NextResponse.json(
          {
            error:
              "No autenticado y el resumeId proporcionado no fue encontrado en la base de datos.",
          },
          { status: 401 }
        );
      }
      effectiveUserId = devResume.user_id;
    } else {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    // Obtener CV base (columna contenido_base)
    const { data: resume, error: resumeError } = await serviceClient
      .from("resumes")
      .select("contenido_base")
      .eq("id", body.resumeId)
      .eq("user_id", effectiveUserId)
      .single();

    if (resumeError || !resume) {
      return NextResponse.json(
        { error: "CV base no encontrado para el usuario actual" },
        { status: 404 }
      );
    }

    // Reserva atómica de 1 crédito ANTES de invocar la IA (RPC `reserve_credit`)
    const { data: remaining, error: reserveError } = await serviceClient.rpc("reserve_credit", {
      p_user_id: effectiveUserId,
    });

    if (reserveError) {
      console.error("[API Generate] Error al reservar crédito:", reserveError);
      return NextResponse.json({ error: "No se pudo reservar el crédito" }, { status: 500 });
    }

    if (remaining === null || remaining === undefined) {
      const { data: subscription } = await serviceClient
        .from("subscriptions")
        .select("user_id")
        .eq("user_id", effectiveUserId)
        .maybeSingle();

      return subscription
        ? NextResponse.json(
            { error: "Sin créditos disponibles para generar documentos" },
            { status: 402 }
          )
        : NextResponse.json({ error: "No se encontró la suscripción del usuario" }, { status: 403 });
    }

    // A partir de aquí hay un crédito reservado: cualquier salida sin éxito debe reembolsarlo.
    let creditReserved = true;
    const refundCredit = async () => {
      if (!creditReserved) return;
      creditReserved = false;
      const { error: refundError } = await serviceClient.rpc("refund_credit", {
        p_user_id: effectiveUserId,
      });
      if (refundError) {
        console.error("[API Generate] No se pudo reembolsar el crédito:", refundError);
      }
    };

    try {
      let jobDescription = body.jobDescriptionText ?? "";
      let empresa = "";
      let titulo = "";

      if (body.jobPostingId) {
        const { data: job, error: jobError } = await serviceClient
          .from("job_postings")
          .select("titulo, empresa, descripcion")
          .eq("id", body.jobPostingId)
          .single();

        if (jobError || !job) {
          await refundCredit();
          return NextResponse.json(
            { error: "Vacante especificada no encontrada" },
            { status: 404 }
          );
        }

        jobDescription = job.descripcion ?? "";
        empresa = job.empresa;
        titulo = job.titulo;
      }

      // Prefijo invariante primero (para optimizar caching implícito en modelos compatibles)
      const invariantPrefix = `Eres un asistente experto en redacción de currículums y cartas de presentación profesionales.

Genera:
1. Una versión adaptada del CV que reordene y reescriba los puntos de experiencia ya existentes para resaltar lo más relevante para esta oferta específica. No agregues logros, tecnologías ni responsabilidades que no estén en el CV base.
2. Una carta de presentación corta (máximo 200 palabras), específica para esta empresa y este puesto, evitando frases genéricas de relleno.

Responde exactamente en este formato, sin texto adicional antes o después:

### CV_ADAPTADO
<cv adaptado aquí>

### CARTA_PRESENTACION
<carta aquí>`;

      const dynamicContext = `CV base del candidato (no inventes experiencia, títulos ni habilidades que no estén aquí):
"""
${resume.contenido_base}
"""

Oferta de empleo${titulo ? ` (${titulo} en ${empresa})` : ""}:
"""
${jobDescription}
"""`;

      const prompt = `${invariantPrefix}\n\n${dynamicContext}`;

      let generatedText = "";
      let providerUsed: "ollama" | "anthropic" | "gemini" = "ollama";
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;

      const preferredProvider = body.preferredProvider || process.env.DEFAULT_AI_PROVIDER || "auto";
      const providerErrors: Record<string, string> = {};

      // 1. Intento con Ollama Local si está solicitado o en modo auto
      const tryOllama = preferredProvider === "ollama" || preferredProvider === "auto";
      if (tryOllama) {
        try {
          const ollamaUp = await isOllamaAvailable();
          if (ollamaUp) {
            console.info("[API Generate] Invocando modelo local Ollama (RTX 4060)...");
            const ollamaRes = await generateWithOllama(prompt);
            const parsed = parseGeneratedContent(ollamaRes.text);
            if (parsed) {
              generatedText = ollamaRes.text;
              inputTokens = ollamaRes.inputTokens;
              outputTokens = ollamaRes.outputTokens;
              providerUsed = "ollama";
            } else {
              providerErrors.ollama = "Ollama devolvió un formato inválido que no supera el esquema";
            }
          } else {
            providerErrors.ollama = "Servidor Ollama no disponible o modelo no descargado";
          }
        } catch (ollamaErr) {
          providerErrors.ollama = ollamaErr instanceof Error ? ollamaErr.message : String(ollamaErr);
          console.warn("[API Generate] Falló Ollama local:", providerErrors.ollama);
        }
      }

      // 2. Intento con Anthropic Claude si Ollama no generó salida válida y está en modo auto o anthropic
      if (!generatedText && (preferredProvider === "anthropic" || preferredProvider === "auto" || preferredProvider === "ollama")) {
        const hasAnthropicKey = Boolean(process.env.ANTHROPIC_API_KEY);
        if (hasAnthropicKey) {
          try {
            console.info("[API Generate] Invocando Claude Sonnet...");
            const message = await anthropic.messages.create({
              model: DEFAULT_ANTHROPIC_MODEL,
              max_tokens: 2500,
              temperature: 0.3,
              messages: [{ role: "user", content: prompt }],
            });

            const textBlock = message.content.find((block) => block.type === "text");
            const rawText = textBlock && "text" in textBlock ? textBlock.text : "";
            const parsed = parseGeneratedContent(rawText);

            if (parsed) {
              generatedText = rawText;
              inputTokens = message.usage?.input_tokens ?? null;
              outputTokens = message.usage?.output_tokens ?? null;
              providerUsed = "anthropic";
            } else {
              providerErrors.anthropic = "Claude devolvió un formato inválido que no supera el esquema";
            }
          } catch (anthropicErr) {
            providerErrors.anthropic = anthropicErr instanceof Error ? anthropicErr.message : String(anthropicErr);
            console.warn("[API Generate] Falló Anthropic:", providerErrors.anthropic);
          }
        } else {
          providerErrors.anthropic = "ANTHROPIC_API_KEY no configurada";
        }
      }

      // 3. Intento con Google Gemini (Respaldo en la nube y fallback)
      if (!generatedText) {
        try {
          console.info("[API Generate] Invocando Google Gemini...");
          const remainingBudget = Math.max(10000, CASCADE_TIMEOUT_MS - (Date.now() - overallStart));
          const geminiResult = await generateWithGemini(prompt, DEFAULT_GEMINI_MODEL, {
            timeoutMs: Math.min(35000, remainingBudget),
          });

          const parsed = parseGeneratedContent(geminiResult.text);
          if (parsed) {
            generatedText = geminiResult.text;
            inputTokens = geminiResult.inputTokens;
            outputTokens = geminiResult.outputTokens;
            providerUsed = "gemini";
          } else {
            providerErrors.gemini = "Gemini devolvió un formato inválido que no supera el esquema";
          }
        } catch (geminiErr) {
          providerErrors.gemini = geminiErr instanceof Error ? geminiErr.message : String(geminiErr);
          console.error("[API Generate] Falló Google Gemini:", providerErrors.gemini);
        }
      }

      // Si ningún proveedor pudo generar la respuesta válida, reembolsar y retornar error 502
      if (!generatedText) {
        await refundCredit();

        return NextResponse.json(
          {
            error: "Error al generar con IA. Ningún proveedor disponible pudo completar la solicitud.",
            details: providerErrors,
          },
          { status: 502 }
        );
      }

      // Parsear y verificar estructura
      const parsed = parseGeneratedContent(generatedText);
      if (!parsed || !parsed.cv) {
        await refundCredit();

        return NextResponse.json(
          { error: "El modelo no devolvió la respuesta en el formato estructurado esperado" },
          { status: 502 }
        );
      }

      // Registro en tabla de auditoría ai_generations con telemetría de latencia
      const latencyMs = Date.now() - overallStart;
      try {
        const { error: auditError } = await serviceClient.from("ai_generations").insert({
          user_id: effectiveUserId,
          tipo: "cv",
          proveedor: providerUsed,
          tokens_entrada: inputTokens,
          tokens_salida: outputTokens,
          latencia_ms: latencyMs,
        });
        if (auditError) {
          console.error("[API Generate] Error al registrar auditoría:", auditError.message);
        }
      } catch (auditError) {
        console.error("[API Generate] Error no bloqueante al registrar auditoría:", auditError);
      }

      const result: GenerateContentResponse = {
        cv_generado: parsed.cv,
        carta_generada: parsed.carta,
        provider: providerUsed,
      };

      return NextResponse.json(result);
    } catch (generationError) {
      // Fallo inesperado tras reservar: no cobrar al usuario por un error nuestro.
      await refundCredit();
      throw generationError;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error interno del servidor";
    console.error("[API Generate POST Error]:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

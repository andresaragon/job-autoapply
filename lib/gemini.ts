import { GoogleGenAI } from "@google/genai";
import { z } from "zod";

let cachedClient: GoogleGenAI | null = null;

export const GEMINI_MODELS = {
  FAST: process.env.GEMINI_MODEL_FAST || "gemini-2.5-flash",
  QUALITY: process.env.GEMINI_MODEL_QUALITY || "gemini-2.5-pro",
  FALLBACK: process.env.GEMINI_MODEL_FALLBACK || "gemini-2.5-flash",
} as const;

export const DEFAULT_GEMINI_MODEL =
  process.env.GEMINI_MODEL || GEMINI_MODELS.FAST;

export const GenerationOutputSchema = z.object({
  cv_adaptado_markdown: z.string().min(1, "CV vacío"),
  carta_presentacion_markdown: z.string().min(1, "Carta vacía"),
  resumen_cambios: z.array(z.string().max(300)).max(10).default([]),
  palabras_clave_incorporadas: z.array(z.string().max(100)).max(30).default([]),
});

export type GenerationOutput = z.infer<typeof GenerationOutputSchema>;

export interface GeminiGenerateResult {
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens?: number | null;
  latencyMs?: number;
}

/**
 * Parsea el contenido generado soportando tanto el formato estructurado JSON (GenerationOutputSchema)
 * como el formato delimitado por encabezados Markdown (### CV_ADAPTADO y ### CARTA_PRESENTACION).
 */
export function parseGeneratedContent(rawText: string): {
  cv: string;
  carta: string;
  resumen_cambios?: string[];
  palabras_clave?: string[];
} | null {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;

  // 1. Intentar parsear como bloque JSON si viene formateado
  let jsonCandidate = trimmed;
  const jsonBlock = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (jsonBlock) {
    jsonCandidate = jsonBlock[1].trim();
  }

  if (jsonCandidate.startsWith("{") && jsonCandidate.endsWith("}")) {
    try {
      const parsed = JSON.parse(jsonCandidate);
      const res = GenerationOutputSchema.safeParse(parsed);
      if (res.success) {
        return {
          cv: res.data.cv_adaptado_markdown,
          carta: res.data.carta_presentacion_markdown,
          resumen_cambios: res.data.resumen_cambios,
          palabras_clave: res.data.palabras_clave_incorporadas,
        };
      }
      if (
        typeof parsed.cv_adaptado_markdown === "string" &&
        typeof parsed.carta_presentacion_markdown === "string"
      ) {
        const cv = parsed.cv_adaptado_markdown.trim();
        const carta = parsed.carta_presentacion_markdown.trim();
        if (cv && carta) {
          return { cv, carta };
        }
      }
    } catch {
      // Ignorar error JSON y probar formato markdown
    }
  }

  // 2. Formato clásico delimitado por encabezados markdown
  const cvMatch = trimmed.match(
    /###\s*CV_ADAPTADO\s*\n*([\s\S]*?)(?=###\s*CARTA_PRESENTACION|$)/i
  );
  const cartaMatch = trimmed.match(/###\s*CARTA_PRESENTACION\s*\n*([\s\S]*?)$/i);

  const cv = cvMatch ? cvMatch[1].trim() : "";
  const carta = cartaMatch ? cartaMatch[1].trim() : "";

  if (!cv || !carta) {
    return null;
  }

  return { cv, carta };
}

/**
 * Obtiene o inicializa perezosamente el cliente de Google GenAI.
 */
export function getGeminiClient(): GoogleGenAI {
  const currentApiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!currentApiKey) {
    throw new Error(
      "GEMINI_API_KEY o GOOGLE_API_KEY no está configurada en las variables de entorno"
    );
  }

  if (!cachedClient) {
    cachedClient = new GoogleGenAI({ apiKey: currentApiKey });
  }
  return cachedClient;
}

/**
 * Genera contenido utilizando Google Gemini como modelo alterno o de respaldo (fallback).
 * Incluye medición de latencia, lectura de cache implícito y reintento con backoff exponencial
 * para códigos de error transitorios (429, 5xx).
 */
export async function generateWithGemini(
  prompt: string,
  modelName: string = DEFAULT_GEMINI_MODEL,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<GeminiGenerateResult> {
  const client = getGeminiClient();
  const maxRetries = 2;
  const timeoutMs = options?.timeoutMs || 30000;
  const startTime = Date.now();

  let lastError: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options?.signal?.aborted) {
      throw new Error("Generación cancelada por AbortSignal");
    }

    try {
      let timeoutId: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error(`Timeout de inferencia Gemini (${timeoutMs}ms)`));
        }, timeoutMs);
      });

      const callPromise = client.models.generateContent({
        model: modelName,
        contents: prompt,
        config: {
          maxOutputTokens: 2500,
          temperature: 0.3,
        },
      });

      const response = await Promise.race([callPromise, timeoutPromise]).finally(() => {
        if (timeoutId) clearTimeout(timeoutId);
      });

      const text = response.text || "";
      const usage = response.usageMetadata;
      const latencyMs = Date.now() - startTime;

      return {
        text,
        inputTokens: usage?.promptTokenCount ?? null,
        outputTokens: usage?.candidatesTokenCount ?? null,
        cachedTokens: usage?.cachedContentTokenCount ?? null,
        latencyMs,
      };
    } catch (err: any) {
      lastError = err;
      const isRetryable =
        err?.status === 429 ||
        err?.status >= 500 ||
        err?.message?.includes("429") ||
        err?.message?.includes("RESOURCE_EXHAUSTED") ||
        err?.message?.includes("503") ||
        err?.message?.includes("overloaded");

      if (isRetryable && attempt < maxRetries) {
        const delayMs = Math.pow(2, attempt) * 1000 + Math.random() * 200;
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      break;
    }
  }

  throw lastError;
}

#!/usr/bin/env node

/**
 * Worker Autónomo de Auto-Aplicación para ATS (Greenhouse, Lever, Ashby, Workday).
 *
 * Mejoras:
 * 1. Contexto persistente de Chromium (.pw-profile/) para evitar re-logins y reducir fricción anti-bot.
 * 2. Llenado híbrido: Capa 1 determinista -> Capa 2 Fallback IA con @google/genai y validación Zod.
 * 3. Modo continuo --poll con pausa human-in-the-loop y notificación webhook opcional (n8n).
 * 4. Guardrail estricto: Prohibido hacer clic en botones de envío final.
 *
 * Uso:
 *   node worker/autoapply-playwright.mjs --appId <uuid> [--headless] [--secret <token>]
 *   node worker/autoapply-playwright.mjs --poll [--interval <ms>] [--headless] [--secret <token>]
 */

import { parseArgs } from "node:util";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";

export const DEFAULT_CANDIDATE_PROFILE =
  `Nombre: Santiago Andrés Aragón Guzmán
Email: santiagoaragon.sistemas@gmail.com
Teléfono: (+57) 317 594 2917
Ubicación: Cali, Colombia (UTC-5)
LinkedIn: https://linkedin.com/in/santiagoaragonguzman
GitHub: https://github.com/andresaragon
Portafolio: https://andresaragon.github.io
Perfil: Senior AI & Data Platform Engineer, 5+ años de experiencia profesional en SQL, PL/SQL, Oracle y bases de datos relacionales. Python, FastAPI, dbt, RAG con LLMs locales y frameworks de agentes (LangChain, LangGraph). Inglés profesional (B2).
Autorización legal EE.UU.: No. Residente en Colombia, disponible para trabajar remotamente como contratista independiente facturado en USD sin requerir visa ni patrocinio.
Autorización legal Canadá / Ubicación GTA: No. Residente en Colombia, disponible para trabajar remotamente en USD sin requerir patrocinio.
Autorización legal Colombia: Sí. Legalmente autorizado para trabajar en Colombia.`;

export const GeminiFieldActionSchema = z.object({
  selector: z.string().min(1, "El selector no puede estar vacío"),
  value: z.string(),
  isSelect: z.boolean().default(false),
});

export const GeminiResponseSchema = z.array(GeminiFieldActionSchema);

/**
 * Parsea y valida los argumentos pasados por línea de comandos.
 * Lanza CliValidationError si faltan tanto --appId como --poll (salvo que se pida --help).
 */
export function parseCliArgs(argv = process.argv.slice(2)) {
  const options = {
    appId: { type: "string" },
    headless: { type: "boolean", default: false },
    secret: { type: "string", default: "local-worker" },
    help: { type: "boolean", default: false },
    poll: { type: "boolean", default: false },
    interval: { type: "string", default: "30000" },
  };

  const { values } = parseArgs({ args: argv, options, allowPositionals: true });

  const result = {
    appId: values.appId,
    headless: Boolean(values.headless),
    secret: values.secret || "local-worker",
    help: Boolean(values.help),
    poll: Boolean(values.poll),
    interval: values.interval || "30000",
  };

  if (!result.help && !result.appId && !result.poll) {
    const error = new Error(
      "Debe proporcionar --appId <uuid> o habilitar el modo continuo --poll"
    );
    error.name = "CliValidationError";
    throw error;
  }

  return result;
}

/**
 * Sanitiza un identificador de postulación para generar nombres de archivo seguros.
 */
export function sanitizeAppId(appId) {
  return String(appId || "unknown").replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * Extrae del DOM los campos de formulario visibles, habilitados y actualmente vacíos.
 */
export async function extractEmptyFields(page) {
  return await page.evaluate(() => {
    const isVisibleAndEnabled = (el) => {
      if (el.disabled || el.readOnly) return false;
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.opacity === "0"
      ) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const getFieldLabel = (el) => {
      if (el.id) {
        const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (label && label.textContent) return label.textContent.trim();
      }
      const parentLabel = el.closest("label");
      if (parentLabel && parentLabel.textContent) return parentLabel.textContent.trim();
      const ariaLabel = el.getAttribute("aria-label");
      if (ariaLabel) return ariaLabel.trim();
      const ariaLabelledBy = el.getAttribute("aria-labelledby");
      if (ariaLabelledBy) {
        const ref = document.getElementById(ariaLabelledBy);
        if (ref && ref.textContent) return ref.textContent.trim();
      }
      return el.getAttribute("placeholder") || el.name || el.id || "";
    };

    const getSelector = (el, idx) => {
      if (el.id) return `#${CSS.escape(el.id)}`;
      if (el.name) {
        const tagName = el.tagName.toLowerCase();
        const matches = document.querySelectorAll(
          `${tagName}[name="${CSS.escape(el.name)}"]`
        );
        if (matches.length === 1) return `${tagName}[name="${CSS.escape(el.name)}"]`;
      }
      const workerAttr = `data-worker-field="${idx}"`;
      el.setAttribute("data-worker-field", String(idx));
      return `[data-worker-field="${idx}"]`;
    };

    const elements = Array.from(document.querySelectorAll("input, textarea, select"));
    const emptyFields = [];

    elements.forEach((el, index) => {
      if (!isVisibleAndEnabled(el)) return;

      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute("type") || "text").toLowerCase();

      // Excluir tipos de input no aplicables a texto/selección
      if (["hidden", "submit", "button", "file", "reset", "image"].includes(type)) {
        return;
      }

      // Checkbox y radio: omitir si ya están marcados
      if ((type === "checkbox" || type === "radio") && el.checked) {
        return;
      }

      let isEmpty = false;
      let isSelect = false;
      let options = [];

      if (tag === "select") {
        isSelect = true;
        isEmpty = el.selectedIndex <= 0 || !el.value || el.value.trim() === "";
        options = Array.from(el.options || []).map((o) => ({
          text: (o.text || "").trim(),
          value: o.value || "",
        }));
      } else if (type === "checkbox" || type === "radio") {
        isEmpty = !el.checked;
      } else {
        isEmpty = !el.value || el.value.trim() === "";
      }

      if (isEmpty) {
        emptyFields.push({
          selector: getSelector(el, index),
          tagName: tag,
          type,
          name: el.name || "",
          id: el.id || "",
          label: getFieldLabel(el),
          placeholder: el.getAttribute("placeholder") || "",
          isSelect,
          options: isSelect ? options : undefined,
        });
      }
    });

    return emptyFields;
  });
}

/**
 * Construye el prompt estructurado para Gemini con el perfil del candidato y los campos vacíos.
 */
export function buildGeminiPrompt(
  emptyFields,
  meta = {},
  candidateProfile = DEFAULT_CANDIDATE_PROFILE
) {
  const profileText = meta.candidateProfile || candidateProfile;
  const jobInfo =
    meta.jobTitle && meta.jobCompany
      ? `Oferta: ${meta.jobTitle} en ${meta.jobCompany}`
      : "Oferta de empleo";

  const fieldsDescription = emptyFields
    .map((f, i) => {
      let desc = `${i + 1}. Selector: "${f.selector}" | Tag: ${f.tagName}[type=${f.type}] | Etiqueta/Contexto: "${f.label || f.name || f.placeholder || "Sin etiqueta"}"`;
      if (f.isSelect && f.options && f.options.length > 0) {
        const opts = f.options
          .map((o) => `"${o.value}" (${o.text})`)
          .slice(0, 15)
          .join(", ");
        desc += ` | Opciones: [${opts}]`;
      }
      return desc;
    })
    .join("\n");

  return `Eres un asistente automatizado de postulación laboral.
Tu tarea es completar con precisión y profesionalismo los campos del formulario ATS que han quedado vacíos.

${jobInfo}

Perfil profesional verificado del candidato:
"""
${profileText}
"""

Campos del formulario que requieren completado:
${fieldsDescription}

Instrucciones:
1. Responde de forma verídica y profesional según la experiencia del perfil del candidato.
2. Si el campo es un select (isSelect: true), el 'value' DEBE coincidir con una de las opciones válidas proporcionadas.
3. Para campos de texto libre o preguntas de experiencia, genera respuestas concisas y pertinentes al rol.
4. Genera una lista JSON válida con objetos que contengan 'selector', 'value' y 'isSelect'.`;
}

/**
 * Rellena campos restantes no cubiertos usando Gemini y validación con Zod.
 * Degrada controladamente (loguea advertencia y retorna 0) ante falta de API key o errores del modelo.
 */
export async function fillRemainingFieldsWithAI(page, meta = {}, deps = {}) {
  const apiKey =
    deps.apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

  if (!apiKey) {
    console.warn(
      "[Worker AI] GEMINI_API_KEY no configurada. Omitiendo completado asistido por IA."
    );
    return 0;
  }

  let emptyFields;
  try {
    emptyFields = deps.extractFields
      ? await deps.extractFields(page)
      : await extractEmptyFields(page);
  } catch (err) {
    console.warn("[Worker AI] No se pudieron inspeccionar campos vacíos:", err.message);
    return 0;
  }

  if (!emptyFields || emptyFields.length === 0) {
    console.log("[Worker AI] No se detectaron campos vacíos pendientes de llenado.");
    return 0;
  }

  console.log(
    `[Worker AI] ${emptyFields.length} campos vacíos detectados. Consultando Gemini...`
  );

  const model = deps.model || process.env.GEMINI_MODEL || "gemini-2.5-flash";
  const prompt = buildGeminiPrompt(
    emptyFields,
    meta,
    meta.candidateProfile || DEFAULT_CANDIDATE_PROFILE
  );

  let rawJson = "";
  try {
    const client = deps.client || new GoogleGenAI({ apiKey });

    const response = await client.models.generateContent({
      model,
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              selector: { type: Type.STRING },
              value: { type: Type.STRING },
              isSelect: { type: Type.BOOLEAN },
            },
            required: ["selector", "value", "isSelect"],
          },
        },
        temperature: 0.2,
      },
    });

    rawJson = response?.text || "[]";
  } catch (aiErr) {
    console.warn(
      `[Worker AI] Error en llamada a Gemini (${aiErr.message}). Continuando sin abortar.`
    );
    return 0;
  }

  let actions = [];
  try {
    const parsed = JSON.parse(rawJson);
    actions = GeminiResponseSchema.parse(parsed);
  } catch (parseErr) {
    console.warn(
      `[Worker AI] Error validando esquema Zod de respuesta de Gemini: ${parseErr.message}`
    );
    return 0;
  }

  let appliedCount = 0;
  for (const action of actions) {
    try {
      if (action.isSelect) {
        await page.selectOption(action.selector, action.value);
      } else {
        await page.fill(action.selector, action.value);
      }
      appliedCount++;
    } catch (fieldErr) {
      console.warn(
        `[Worker AI] No se pudo rellenar campo '${action.selector}':`,
        fieldErr.message
      );
    }
  }

  console.log(`[Worker AI] Completados exitosamente ${appliedCount} campos con Gemini.`);
  return appliedCount;
}

/**
 * Notifica al webhook de aprobación en n8n (no bloqueante, timeout de 5s).
 */
export async function notifyApprovalWebhook(
  payload,
  webhookUrl = process.env.N8N_APPROVAL_WEBHOOK
) {
  if (!webhookUrl) return;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) {
      console.warn(
        `[Worker Webhook] n8n respondió con estado HTTP ${res.status}`
      );
    } else {
      console.log(`[Worker Webhook] Notificación enviada con éxito a n8n.`);
    }
  } catch (err) {
    console.warn(
      `[Worker Webhook] Error no bloqueante al notificar n8n:`,
      err.message
    );
  }
}

/**
 * Consulta la siguiente postulación pendiente si existe el endpoint /api/worker/next.
 */
export async function fetchNextApplication(appBaseUrl, workerSecret) {
  try {
    const res = await fetch(`${appBaseUrl}/api/worker/next`, {
      headers: { "x-worker-secret": workerSecret },
    });

    if (res.status === 204 || res.status === 404) {
      return null;
    }

    if (!res.ok) {
      console.warn(`[Worker Poll] /api/worker/next respondió HTTP ${res.status}`);
      return null;
    }

    const data = await res.json().catch(() => null);
    const appId = data?.application_id || data?.applicationId || null;
    if (!appId) return null;
    return {
      application_id: appId,
      locked_at: data?.locked_at || null,
    };
  } catch (err) {
    console.warn(
      `[Worker Poll] Error consultando /api/worker/next:`,
      err.message
    );
    return null;
  }
}

/**
 * Procesa una postulación individual:
 * 1. Obtiene datos de /api/worker/autofill
 * 2. Navega con Playwright
 * 3. Ejecuta script determinista (Capa 1)
 * 4. Rellena campos faltantes con Gemini AI (Capa 2)
 * 5. Toma screenshot de revisión humana
 * 6. Dispara webhook de aprobación n8n
 * 7. Respeta el guardrail: Prohibido hacer submit automático.
 */
export async function processApplication(appId, context, config = {}) {
  const appBaseUrl = config.appBaseUrl || process.env.APP_URL || "http://localhost:3000";
  const workerSecret =
    config.workerSecret || process.env.WORKER_SECRET || "local-worker";

  console.log(`[Worker] Consultando datos de la postulación ${appId} en ${appBaseUrl}...`);

  const res = await fetch(
    `${appBaseUrl}/api/worker/autofill?application_id=${encodeURIComponent(appId)}`,
    {
      headers: { "x-worker-secret": workerSecret },
    }
  );

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }

  const autofillData = await res.json();
  const { payload, jobTitle, jobCompany, candidateProfile } = autofillData;

  console.log(`[Worker] Oferta: ${jobTitle} en ${jobCompany}`);
  console.log(`[Worker] ATS detectado: ${payload?.ats || "desconocido"}`);
  console.log(
    `[Worker] Campos mapeados inicialmente: ${payload?.fields?.length || 0}`
  );

  const page = await context.newPage();

  console.log(`[Worker] Navegando a ${payload.targetUrl}...`);
  await page.goto(payload.targetUrl, { waitUntil: "domcontentloaded" });

  // Esperar a que el formulario termine de renderizarse en SPAs (Ashby, Greenhouse, etc.)
  try {
    await page.waitForSelector('input:not([type="hidden"]), select, textarea', {
      timeout: 15000,
    });
  } catch {
    // Continuar si no se detectan inputs en el timeout
  }

  // Capa 1: Script determinista (Costo $0)
  if (payload.script) {
    console.log(`[Worker] Inyectando script de auto-llenado determinista...`);
    await page.evaluate(payload.script);
  }

  // Capa 2: Fallback IA con Gemini Free Tier
  const aiFieldsCount = await fillRemainingFieldsWithAI(
    page,
    {
      jobTitle,
      jobCompany,
      candidateProfile,
    },
    config.aiDeps || {}
  );

  // Evidencia y sanitización del archivo de revisión
  const safeId = sanitizeAppId(appId);
  const screenshotPath = `tmp_review_${safeId}.png`;
  await page.screenshot({ path: screenshotPath, fullPage: true });
  console.log(`[Worker] Captura de revisión guardada en: ${screenshotPath}`);

  // Callback de cierre de ejecución: liberar locked_at en /api/worker/done
  try {
    const leaseToken =
      config.lockedAt || autofillData.lockedAt || new Date().toISOString();
    const doneBody = {
      application_id: appId,
      locked_at: leaseToken,
    };
    const doneRes = await fetch(`${appBaseUrl}/api/worker/done`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-worker-secret": workerSecret,
      },
      body: JSON.stringify(doneBody),
    });
    if (!doneRes.ok) {
      console.warn(
        `[Worker] Advertencia al notificar finalización a /api/worker/done: HTTP ${doneRes.status}`
      );
    } else {
      console.log(`[Worker] Lock de ejecución liberado con éxito en /api/worker/done.`);
    }
  } catch (doneErr) {
    console.warn(
      `[Worker] Error de red al notificar a /api/worker/done:`,
      doneErr.message
    );
  }

  // Notificación opcional a n8n
  await notifyApprovalWebhook({
    application_id: appId,
    jobTitle: jobTitle || "",
    jobCompany: jobCompany || "",
    targetUrl: payload.targetUrl,
    aiFieldsCount,
    screenshotPath,
    status: "awaiting_human_submit",
  });

  console.log(
    `[Worker] Guardrail verificado: Envío final omitido. Esperando aprobación humana.`
  );

  return {
    success: true,
    applicationId: appId,
    screenshotPath,
    aiFieldsCount,
  };
}

let activeContext = null;
let isShuttingDown = false;

async function cleanShutdown(exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log("\n[Worker] Cerrando contexto persistente de Playwright...");
  if (activeContext) {
    try {
      await activeContext.close();
    } catch {
      // Ignorar errores al cerrar contexto ya liberado
    }
  }
  process.exit(exitCode);
}

export async function main() {
  let args;
  try {
    args = parseCliArgs();
  } catch (err) {
    console.error(`\n❌ Error de argumentos: ${err.message}\n`);
    console.log(`
Uso:
  node worker/autoapply-playwright.mjs --appId <uuid> [--headless] [--secret <token>]
  node worker/autoapply-playwright.mjs --poll [--interval <ms>] [--headless] [--secret <token>]
  node worker/autoapply-playwright.mjs --help
`);
    process.exit(1);
  }

  if (args.help) {
    console.log(`
🤖 JobAutoApply - Playwright ATS Worker (Persistent Context + Gemini + Poll)

Uso:
  node worker/autoapply-playwright.mjs --appId <uuid> [--headless] [--secret <token>]
  node worker/autoapply-playwright.mjs --poll [--interval <ms>] [--headless] [--secret <token>]

Parámetros:
  --appId     Identificador UUID de la postulación en Supabase.
  --poll      Modo continuo: consulta /api/worker/next periódicamente.
  --interval  Intervalo en ms entre consultas en modo --poll (default: 30000).
  --headless  Ejecutar sin interfaz gráfica (default: false).
  --secret    Token secreto para cabecera x-worker-secret (default: local-worker).
  --help      Muestra esta ayuda.
`);
    process.exit(0);
  }

  let chromium;
  try {
    const pw = await import("playwright");
    chromium = pw.chromium;
  } catch {
    console.error(`
❌ Playwright no está instalado o no se puede cargar.
Ejecuta:
  npm install -D playwright
  npx playwright install chromium
`);
    process.exit(1);
  }

  process.on("SIGINT", () => cleanShutdown(0));
  process.on("SIGTERM", () => cleanShutdown(0));

  const profileDir = path.resolve(process.cwd(), ".pw-profile");
  const userAgent =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

  console.log(`[Worker] Inicializando contexto persistente en ${profileDir}...`);
  activeContext = await chromium.launchPersistentContext(profileDir, {
    headless: Boolean(args.headless),
    slowMo: 80,
    viewport: { width: 1366, height: 860 },
    userAgent,
  });

  const appBaseUrl = process.env.APP_URL || "http://localhost:3000";
  const workerSecret = args.secret || process.env.WORKER_SECRET || "local-worker";

  if (args.poll) {
    const intervalMs = Math.max(1000, parseInt(args.interval, 10) || 30000);
    console.log(
      `[Worker] Modo --poll activado. Consultando ${appBaseUrl}/api/worker/next cada ${intervalMs}ms...`
    );

    while (!isShuttingDown) {
      const nextClaim = await fetchNextApplication(appBaseUrl, workerSecret);
      if (nextClaim) {
        const nextId =
          typeof nextClaim === "string" ? nextClaim : nextClaim.application_id;
        const lockedAt =
          typeof nextClaim === "object" ? nextClaim.locked_at : null;
        console.log(`[Worker Poll] Postulación encontrada: ${nextId}`);
        try {
          await processApplication(nextId, activeContext, {
            appBaseUrl,
            workerSecret,
            headless: args.headless,
            lockedAt,
          });
        } catch (procErr) {
          console.error(
            `[Worker Poll] Error procesando postulación ${nextId}:`,
            procErr.message
          );
        }
      } else {
        console.log(
          `[Worker Poll] No hay postulaciones listas. Esperando ${intervalMs}ms...`
        );
      }

      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  } else if (args.appId) {
    try {
      await processApplication(args.appId, activeContext, {
        appBaseUrl,
        workerSecret,
        headless: args.headless,
      });

      if (!args.headless) {
        console.log(`
✅ Formulario pre-llenado con éxito.
Ventana abierta: Revisa los campos y pulsa enviar manualmente cuando estés listo.
Presiona Ctrl+C para cerrar el navegador.`);
        await new Promise(() => {});
      } else {
        await cleanShutdown(0);
      }
    } catch (err) {
      console.error("[Worker] Error en procesamiento:", err.message);
      await cleanShutdown(1);
    }
  }
}

const isEntrypoint = () => {
  try {
    return (
      process.argv[1] &&
      import.meta.url === pathToFileURL(process.argv[1]).href
    );
  } catch {
    return false;
  }
};

if (isEntrypoint()) {
  main().catch((err) => {
    console.error("[Worker] Fallo fatal inesperado:", err);
    process.exit(1);
  });
}

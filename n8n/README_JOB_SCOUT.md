# 🔍 JobAutoApply — Radar Diario con Gemini Search Grounding (`job-scout-daily.json`)

Workflow automatizado para n8n que ejecuta diariamente a las **19:00 COT** la búsqueda de vacantes remotas orientadas a los dos perfiles objetivos de Santiago:
1. **Track Datos:** Senior Oracle PL/SQL Developer, Senior PostgreSQL Database Engineer, Performance Tuning.
2. **Track IA:** AI Engineer, RAG Engineer, Text-to-SQL, LLM Python/FastAPI Engineer.

---

## 🏗️ Arquitectura del Pipeline

```mermaid
flowchart TD
    A1["⏰ Cron Diario 19:00 COT<br/>(Schedule Trigger)"] --> B["🌐 Gemini 2.5 Flash<br/>(Google Search Grounding)"]
    A2["⚡ Webhook POST<br/>/webhook/job-scout-trigger"] --> A3{"¿Header x-scout-secret<br/>válido?"}
    A3 -- No --> A4["🛑 401 / Rechazar sin procesar"]
    A3 -- Sí --> B
    B --> C["📋 Gemini 2.5 Flash<br/>(Structured JSON Extraction)"]
    C --> D["🛡️ Code: Normalización & Whitelist<br/>(Greenhouse, Lever, Ashby)"]
    D --> E["🔗 HTTP: Verificación Enlace Activo<br/>(GET con followRedirects: false)"]
    E --> F{"¿Status 200 OK?"}
    F -- No --> G["❌ Descartar enlace caído"]
    F -- Sí --> H["💾 Supabase: Upsert job_postings<br/>(on_conflict: fuente,url)"]
    H --> I{"¿Vacante recién insertada?<br/>(id no vacío)"}
    I -- No (Duplicada) --> J["⏭️ Ignorar (ya postulada/existente)"]
    I -- Sí (Nueva) --> K["📥 Supabase: Encolar en applications<br/>(estado: lista_para_revision)"]
```

---

## 🛡️ Guardrails y Blindaje Operativo

1. **Protección de API Key en Headers:**
   - La clave de Gemini no se envía como parámetro de URL (`?key=...`), sino en el header `x-goog-api-key: {{ $env.GEMINI_API_KEY }}`. Esto evita que la credencial quede expuesta en registros de ejecución o URLs guardadas en n8n.
2. **Autenticación Estricta de Webhook con `x-scout-secret`:**
   - El endpoint manual `POST /webhook/job-scout-trigger` pasa por un nodo de verificación IF que exige la cabecera `x-scout-secret: {{ $env.WORKER_SECRET }}`. Solicitudes no autenticadas se descartan sin ejecutar llamadas a modelos ni tocar Supabase.
3. **Mitigación de SSRF (Sin Redirecciones Arbitrarias):**
   - El nodo de validación HTTP tiene `followRedirects: false`. Solo valida respuestas directas de los endpoints canónicos de los ATS autorizados (`greenhouse.io`, `lever.co`, `ashbyhq.com`), previniendo ataques de Server-Side Request Forgery.
4. **Filtro Estricto de Código HTTP 200:**
   - El nodo HTTP utiliza `fullResponse: true` y la compuerta IF evalúa directamente `$json.statusCode === 200` sin fallbacks permisivos. Cualquier código 404, 410 o error de red descarta la vacante inmediatamente.
5. **Filtro Exclusivo 100% Remoto:**
   - El nodo de código descarta proactivamente cualquier vacante donde `remoto === false`, asegurando que solo se postule a vacantes remotas conformes con la estrategia de búsqueda de Santiago.


El workflow está 100% parametrizado mediante variables de entorno del sistema (`$env.*`). **Ningún secreto o URL sensible está hardcodeado en el JSON.**

Agrega las siguientes variables en el archivo `.env` de tu instancia de n8n (o en las variables de entorno de tu contenedor Docker en `~/torre-control`):

| Variable | Descripción | Ejemplo / Formato |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Clave API de Google AI Studio (Free Tier) | `AIzaSy...` |
| `SUPABASE_URL` | URL base de tu proyecto Supabase | `https://<PROJECT-REF>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Clave `service_role` (para bypass seguro de RLS en PostgREST) | `eyJhbGciOi...` |
| `SANTIAGO_USER_ID` | UUID del usuario en `auth.users` propietario de las postulaciones | `00000000-0000-0000-0000-000000000000` |
| `WORKER_SECRET` | Secreto compartido para autenticar disparos vía webhook (`x-scout-secret`) | `un-token-secreto-seguro` |

---

## 🚀 Cómo Importar el Workflow en n8n

### Opción A: Desde la Interfaz Web de n8n
1. Ingresa a tu panel de n8n (`http://<TU_IP_O_DOMINIO>:5678`).
2. Ve al menú superior derecho de **Workflows** y selecciona **Import from File...**.
3. Selecciona el archivo `n8n/job-scout-daily.json`.
4. Revisa los nodos, verifica que las variables de entorno estén presentes y activa el switch a **Active**.

### Opción B: Vía CLI en tu Servidor / Docker VPS
1. Copia el archivo al servidor:
   ```bash
   scp n8n/job-scout-daily.json ubuntu@<IP_DEL_VPS>:~/torre-control/workflows/
   ```
2. Importa el workflow dentro del contenedor Docker:
   ```bash
   cd ~/torre-control
   docker compose exec -u node n8n n8n import:workflow --input=/workflows/job-scout-daily.json
   ```

---

## 🧪 Verificación y Prueba Manual

1. **Test Paso a Paso (UI de n8n):**
   - Abre el nodo `Gemini · Búsqueda con Google Search Grounding` y pulsa **Test step**. Debe responder con un bloque de texto que contenga fuentes `groundingChunks`.
   - Ejecuta el nodo `Gemini · Extracción Estructurada JSON`. Debe retornar un arreglo JSON con los campos `titulo`, `empresa`, `url`, `tipo_ats`, `remoto`.
   - Ejecuta `Code · Normalización y Whitelist ATS`. Debe filtrar URLs que no pertenezcan a `greenhouse.io`, `lever.co` o `ashbyhq.com`, y limpiarles los query parameters.
2. **Consumo por el Worker de Playwright:**
   - Una vez insertadas las vacantes en `applications` con `estado: 'lista_para_revision'`, el worker local las detectará de forma automática:
     ```bash
     cd /mnt/d/Proyectos/activos/job-autoapply-app
     node worker/autoapply-playwright.mjs --poll
     ```
   - El worker tomará la postulación, cambiará el estado a `en_proceso`, completará el formulario y generará la captura para aprobación humana.

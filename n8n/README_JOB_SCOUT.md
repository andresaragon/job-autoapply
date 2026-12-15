# Scout diario de Gemini → `empleo.vacantes` (`job-scout-daily.json`)

Cron 19:00 (Bogotá): busca con Google Search (`gemini-3.8-flash`), extrae JSON, filtra y guarda
en `empleo.vacantes` con `estado='nueva'`, `fuente='gemini-scout'`, `elegibilidad='sin_confirmar'`.
Llega **inactivo**. Ya no escribe en `public.job_postings` ni `applications`, y ya no tiene webhook
manual (para probar: «Execute workflow» en la interfaz).

## Protecciones
- Clave de Gemini en el header `x-goog-api-key` (credencial *Header Auth* de n8n), nunca en la URL.
- Sin redirecciones (`options.redirect.redirect.followRedirects=false`, la clave que sí lee HTTP Request 4.2).
- Solo `https://` de greenhouse.io, lever.co y ashbyhq.com, sin usuario ni puerto.
- Solo `statusCode === 200`; se descarta `remoto === false`.
- Inserta solo si la `url` (sin query ni `/` final) no existe.

Las vacantes entran como `nueva`: el digest de Telegram solo muestra `propuesta`, y las `nueva`
vencen a los 14 días.

## No activar sin resolver antes (2026-12-14)
La rutina diaria de Claude que busca vacantes salta toda vacante que ya esté en `empleo.vacantes`.
Lo que este scout inserte primero queda como `nueva`/`sin_confirmar`: la rutina no lo evalúa,
el digest no lo muestra y vence a los 14 días. Antes de activarlo, la deduplicación de la rutina
debe ignorar las filas con `fuente='gemini-scout'` (o el scout debe escribir en otro sitio).

## Importar
1. En n8n, crear la credencial *Header Auth* con nombre de header `x-goog-api-key` y la clave de Gemini.
2. `CRED_GEMINI=<id> CRED_PG=<id> python3 n8n/preparar_importacion.py n8n/job-scout-daily.json > /tmp/scout.json`
3. Copiar al contenedor e importar con `n8n import:workflow --input=...`. Queda inactivo.

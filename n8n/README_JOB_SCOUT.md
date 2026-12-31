# Scout de Gemini → `empleo.vacantes` (`job-scout-daily.json`)

Lun–vie 17:30 (Bogotá): busca con Google Search (`gemini-3.8-flash`), extrae JSON, filtra y guarda
en `empleo.vacantes` con `estado='nueva'`, `fuente='gemini-scout'`, `elegibilidad='sin_confirmar'`.
La rutina de Claude de las 18:22 evalúa esas filas y las actualiza en su misma fila.
El JSON llega **inactivo**.

## Qué inserta
- Máximo **10 vacantes nuevas** por corrida.
- `fuente_job_id` sale de la URL: el número en Greenhouse (`/<empresa>/jobs/<n>`) y el UUID en Lever y Ashby.
  Se descartan los listados y cualquier URL sin ese identificador.
- No inserta si ya existe la `url`, el job id (en `fuente_job_id` o dentro de otra `url`) o la misma
  empresa + título (sin distinguir mayúsculas, tildes, espacios ni puntuación).
- De la ubicación y la descripción se quitan los enlaces, los «:» y «Evaluada por Claude», para que una
  oferta no pueda imitar las marcas que leen la rutina y el digest (`Formulario:`, `Encaje:`, `Gap:`).
- `boards.greenhouse.io` se guarda como `job-boards.greenhouse.io`: el primero responde 301.
- Si Gemini responde pero ninguna oferta pasa los filtros, no hay aviso: se ve como «sin novedades».

## Protecciones
- Clave de Gemini en el header `x-goog-api-key` (credencial *Header Auth* de n8n), nunca en la URL.
- Sin redirecciones (`options.redirect.redirect.followRedirects=false`, la clave que sí lee HTTP Request 4.2).
- Solo `https://` de greenhouse.io, lever.co y ashbyhq.com, sin usuario ni puerto.
- Solo `statusCode === 200`; se descarta `remoto === false`.
- Consultas con parámetros.

## Avisos
Si falla Gemini (error HTTP, respuesta sin texto o sin JSON) o la base, llega un mensaje al Telegram del
digest (misma credencial y `chat_id`). Sin vacantes nuevas no manda nada. El workflow es su propio
*error workflow*, así que ya no usa el aviso por correo. n8n **no** dispara el aviso en las ejecuciones
manuales: ahí el error se ve en pantalla.

## Importar y activar
1. En n8n, crear la credencial *Header Auth* con nombre de header `x-goog-api-key` y la clave de Gemini.
   La clave debe ser de un proyecto **con facturación**: la capa gratuita no incluye la búsqueda de Google
   en `gemini-3.8-flash` ([precios](https://ai.google.dev/gemini-api/docs/pricing), leídos el 2026-12-31).
2. `CRED_GEMINI=<id> CRED_PG=<id> CRED_TELEGRAM=<id> TELEGRAM_CHAT_ID=<n> python3 n8n/preparar_importacion.py n8n/job-scout-daily.json > /tmp/scout.json`
3. Copiar al contenedor e importar con `n8n import:workflow --input=...`. Queda inactivo.
4. Ejecutarlo una vez a mano, revisar las filas, repetir y comprobar que no duplica.
5. Publicar (`n8n publish:workflow --id=JobScoutGemini01`) y reiniciar n8n **solo si no hay ejecuciones
   en curso**, o activarlo desde la interfaz.

El archivo generado lleva el `chat_id`: no se commitea.

## Pruebas
- `npx vitest run tests/n8n-job-scout.test.ts`
- `python3 tests/n8n-e2e/run.py` (n8n 2.43.4 local, Postgres desechable y dobles de Telegram, Gemini y ATS)

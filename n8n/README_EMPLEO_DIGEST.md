# `empleo-digest-telegram`

Lun–vie 19:00 (Bogotá): vence vacantes viejas (`empleo.vencer_vacantes(false)`) y manda hasta 5
propuestas de `empleo.top_del_dia` por Telegram, con botones **Postular**, **Respuestas**, **Postulé** y **Descartar**.
Los botones solo se aceptan del `chat_id` configurado (filtro del trigger y del nodo de validación) y
con el secreto de webhook que Telegram envía y n8n verifica. Llega **inactivo**.

## Activar
1. Aplicar antes `supabase/migrations/20261214_empleo_digest.sql` (y antes de eso, correr
   `supabase/checks/20261214_simulacion_vencer.sql`).
2. Crear un bot **dedicado** con @BotFather (un bot admite un solo webhook), escribirle `/start` y
   guardar su token en una credencial *Telegram API* de n8n. Obtener tu `chat_id` (p. ej. con @userinfobot).
3. `TELEGRAM_CHAT_ID=<n> CRED_TELEGRAM=<id> CRED_PG=<id> python3 n8n/preparar_importacion.py n8n/empleo-digest-telegram.json > /tmp/digest.json`
4. Importar (`n8n import:workflow`), publicar (`n8n publish:workflow --id=EmpleoDigest0001`) y reiniciar n8n
   **solo si no hay ejecuciones en curso**, o activarlo desde la interfaz.

El archivo generado lleva tu `chat_id`: no se commitea.

## Pruebas
- `npx vitest run tests/n8n-empleo-digest.test.ts tests/n8n-job-scout.test.ts`
- `bash supabase/tests/run.sh` (migración en un Postgres desechable)
- `python3 tests/n8n-e2e/run.py` (los dos workflows en n8n 2.43.4 local, con dobles de Telegram y Gemini)

## Botón «Postular» (postulación desde el celular)
Callback `lanz:<id>`: pone la vacante en `postular_solicitada` (solo desde `propuesta`, `nueva` o `vencida`) y
responde «Solicitada: …». **n8n no lanza nada**: sin nodo de comandos, sin SSH y sin acceso al socket de Docker
(una prueba lo vigila). Quien actúa es un script del anfitrión.

```
Telegram ─lanz:id→ n8n ─UPDATE→ empleo.vacantes (postular_solicitada)
                                          ↑ GET (token)
VPS (anfitrión): remote-apply/host/poller.py ─→ remote-apply/run.sh ─→ contenedor efímero (Chromium + extensión + noVNC)
        │                                                                   │ la persona resuelve el CAPTCHA y pulsa Submit
        └─ Telegram sendMessage (enlace noVNC por Tailscale)                └─ la extensión marca «postulada» al ver la página de gracias
```

- **Por qué el anfitrión consulta y n8n no empuja:** el script solo necesita lectura del tracker (la función
  `empleo-autofill`, con su `AUTOFILL_TOKEN`) y Docker; no hay credencial de base de datos en el anfitrión ni Docker
  dentro de n8n. Si el anfitrión está caído, la fila espera como `postular_solicitada`.
- **Ciclo de vida de la fila:** `propuesta` → (toque) `postular_solicitada` → `postulada` (la extensión, al detectar la página
  de confirmación) **o** de vuelta a `propuesta` (el script llama a `POST {id, accion:"devolver"}` si el contenedor
  terminó sin confirmación, y manda por Telegram los botones Postular / Postulé / Descartar para que decidas).
  `vencer_vacantes` y `top_del_dia` no tocan `postular_solicitada`; **Postulé** y **Descartar** también valen sobre ella.
- **Requiere** (nada de esto está aplicado en producción): la migración `20261215_postular_solicitada.sql`
  (antes, `supabase/checks/20261215_simulacion_postular_solicitada.sql`), la función `empleo-autofill` actualizada
  y desplegada (`supabase functions deploy empleo-autofill --no-verify-jwt`; ahora lista también `postular_solicitada`
  y acepta `devolver`), y reimportar este workflow. Si se reimporta el workflow **antes** de la migración, el botón responderá
  «Sin cambios» o dará error de restricción: aplicar primero la migración.
- Cómo se instala el script del anfitrión y el contenedor: `remote-apply/README.md`.

## Pruebas del botón
`npx vitest run tests/n8n-empleo-digest.test.ts tests/empleo-autofill-fn.test.ts` y `python3 tests/n8n-e2e/run.py`
(este aplica también la migración nueva y toca el botón con el n8n desechable).

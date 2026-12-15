# `empleo-digest-telegram`

Lun–vie 19:00 (Bogotá): vence vacantes viejas (`empleo.vencer_vacantes(false)`) y manda hasta 5
propuestas de `empleo.top_del_dia` por Telegram, con botones **Respuestas**, **Postulé** y **Descartar**.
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

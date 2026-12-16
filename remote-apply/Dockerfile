# Navegador remoto para postular desde el celular: Xvfb + x11vnc + noVNC + Chromium con cabeza + la extensión.
# Multiarquitectura (amd64 y arm64: el VPS es aarch64). Se construye con ./build.sh (arma el contexto con extension/).
FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NODE_ENV=production

RUN apt-get update \
 && apt-get install -y --no-install-recommends xvfb x11vnc novnc websockify ca-certificates procps \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
# Chromium de Playwright (tiene build para linux/arm64) y las bibliotecas del sistema que necesita.
RUN npm ci --omit=dev \
 && npx playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm \
 && chmod -R a+rX /ms-playwright

COPY launcher.mjs entrypoint.sh ./
COPY extension ./extension
RUN chmod +x entrypoint.sh

# Usuario sin privilegios (uid 1000 del propio node). Los secretos llegan montados en /run/secrets (solo lectura).
USER node
EXPOSE 6080
ENTRYPOINT ["/app/entrypoint.sh"]

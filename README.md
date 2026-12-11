# humanizer

Aplicación web minimalista estilo OpenCode para humanizar textos manteniendo intactos datos, cifras, fechas, nombres y citas, conectada a [`jialinyyzz/humanizer`](https://huggingface.co/jialinyyzz/humanizer) sobre **Modal** (vLLM) y lista para desplegar en **Netlify** (Edge Functions) o **BotKeep Cloud** (Node.js / Express).

## Estructura

- `public/` — Interfaz web minimalista (`index.html`, `styles.css`, `app.js`, `diff.js`) con tema oscuro/claro, streaming SSE y vista de cambios palabra por palabra.
- `modal_app/humanizer_modal.py` — Servidor vLLM en Modal (`scale-to-zero`, GPU `L40S`, caché persistente en volúmenes).
- `netlify/edge-functions/` — Endpoints Edge (`/health`, `/api/status`, `/api/humanize`) para desplegar directamente en Netlify sin servidor Node persistente.
- `server.js` — Servidor Node.js / Express para ejecución local o despliegue en BotKeep Cloud / VPS.
- `scripts/` — Empaquetado para BotKeep (`pack-botkeep.mjs`) y despliegue vía API (`deploy-botkeep.mjs`).

## Desarrollo local

```bash
npm install
cp .env.example .env
# Configura MODAL_ENDPOINT_URL (o DEMO_MODE=true para probar sin GPU)
npm start
```

## Pruebas

```bash
npm test
```

## Despliegue

Consulta [DEPLOY.md](DEPLOY.md) para las instrucciones paso a paso en **Modal**, **BotKeep Cloud** y **Netlify**.

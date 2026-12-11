# Guía de despliegue: Modal + BotKeep Cloud (Founder Plan)

Esta aplicación separa la interfaz web ligera en **BotKeep Cloud** (~30 MB RAM en Node.js + Express) de la inferencia GPU de **`jialinyyzz/humanizer`** (Gemma 4 12B) en **Modal** (scale-to-zero en GPU `L40S`).

---

## Parte 1 — Desplegar el modelo en Modal

> En Windows, si `modal.exe` está bloqueado por Application Control, usa `python -m modal`.

1. Verifica tu perfil de Modal:
   ```bash
   python -m modal profile current
   ```
2. Pre-descarga los pesos (~24 GB) en un volumen persistente usando solo CPU:
   ```bash
   python -m modal run modal_app/humanizer_modal.py::download_model
   ```
3. Despliega el servidor vLLM (opcionalmente protegiéndolo con `MODAL_API_KEY`):
   ```powershell
   $env:MODAL_API_KEY = "cambia-esta-clave-si-quieres-proteger-modal"
   python -m modal deploy modal_app/humanizer_modal.py
   ```
4. Guarda la URL generada por Modal, por ejemplo:
   `https://<tu-workspace>--humanizer-vllm-serve.modal.run`

---

## Parte 2 — Desplegar la web en BotKeep Cloud (Founder Plan)

El **Founder Plan** de BotKeep Cloud ofrece 5 slots Always-On con **2 GB de RAM compartida**, **1.5 vCore** y **2 GB de almacenamiento**. Este proyecto consume muy pocos recursos (solo `express` como dependencia), por lo que encaja sin problemas.

### Opción A: Subida directa con `botkeep-deploy.zip`

1. Genera el paquete limpio (sin `node_modules`, `.env` ni `modal_app`):
   ```bash
   npm run pack:botkeep
   ```
2. Entra a [botkeep.cloud](https://botkeep.cloud/) y crea un nuevo servidor **Node.js** (Node 20+).
3. Sube `botkeep-deploy.zip` y descomprímelo en la raíz del servidor.
4. Asegúrate de que el comando de arranque sea:
   ```bash
   npm start
   ```

### Opción B: Importar desde GitHub

1. Sube este repositorio a tu cuenta de GitHub.
2. En BotKeep Cloud, importa el repositorio en un slot Node.js (Node 20+).
3. El proyecto instala solo `express` (`npm install --omit=dev`) y arranca con `npm start` (`node server.js`).

### Variables de entorno en BotKeep Cloud

En la pestaña **Environment** del panel de BotKeep Cloud configura:

| Variable | Valor recomendado | Descripción |
| :--- | :--- | :--- |
| `MODAL_ENDPOINT_URL` | `https://<tu-workspace>--humanizer-vllm-serve.modal.run` | URL del servicio `serve` en Modal (obligatoria) |
| `MODAL_API_KEY` | *(la misma que usaste en Modal)* | Opcional; si activaste `--api-key` en Modal |
| `MODAL_MODEL_NAME` | `humanizer` | Debe coincidir con `--served-model-name` |
| `APP_ACCESS_KEY` | *(opcional)* | Si quieres pedir clave en la web antes de permitir humanizar |
| `MAX_INPUT_CHARS` | `12000` | Límite máximo de caracteres por petición |
| `RATE_LIMIT_MAX` | `20` | Peticiones por IP dentro de la ventana |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Ventana del rate limit en ms |

> **Puerto en BotKeep Cloud:** No necesitas fijar `PORT` manualmente; `server.js` lee `SERVER_PORT` (inyectado por BotKeep) o `PORT` y escucha en `0.0.0.0`.

### Verificación

1. Abre `https://<tu-subdominio-botkeep>/health` — debe responder `{"status":"ok",...}`.
2. Abre la URL principal: la barra superior mostrará `auto-wake` sin despertar la GPU de Modal hasta que pulses **Humanizar**.
3. Al enviar el primer texto tras un periodo de inactividad, la interfaz mostrará el temporizador de cold start (`~2-4 minutos`) mientras envía keepalives SSE cada 4s para evitar timeouts del proxy.

---

## Parte 3 — Desplegar la web en Netlify (Recomendado mientras BotKeep no tiene capacidad)

El proyecto incluye soporte nativo para **Netlify** (`netlify.toml` + **Netlify Edge Functions** en `netlify/edge-functions/`). Las Edge Functions envían `: keepalive` SSE cada 4 segundos mientras despierta la GPU en Modal, evitando timeouts de respuesta inicial.

### Opción A: Conectar repositorio GitHub en Netlify

1. Sube este proyecto a GitHub (`.env` y `node_modules/` ya están excluidos por `.gitignore`).
2. En Netlify, elige **Add new site -> Import an existing project**.
3. Netlify leerá automáticamente `netlify.toml`:
   - **Build command:** *(vacío — no necesita compilación)*
   - **Publish directory:** `public`
4. En **Site configuration -> Environment variables**, añade:
   - `MODAL_ENDPOINT_URL` = `https://<tu-workspace>--humanizer-vllm-serve.modal.run`
   - `MODAL_MODEL_NAME` = `humanizer`
   - *(Opcional)* `APP_ACCESS_KEY` = `tu-clave-privada` (recomendado si la URL será pública para proteger tus créditos de GPU en Modal)
   - *(Opcional)* `MODAL_API_KEY` = *(si protegiste Modal con Bearer token)*
5. **Importante (Scope en Netlify):** Al crear cada variable de entorno en Netlify, asegúrate de que tenga marcado el scope **Functions** (o *All scopes*). Las variables definidas dentro de `netlify.toml` no se exponen a las Edge Functions.
6. Haz clic en **Deploy site** (o **Trigger deploy -> Clear cache and deploy site** tras añadir las variables).

### Opción B: Despliegue directo desde la terminal con Netlify CLI

```bash
npx netlify-cli login
npx netlify-cli init
npx netlify-cli env:set MODAL_ENDPOINT_URL "https://<tu-workspace>--humanizer-vllm-serve.modal.run"
npx netlify-cli env:set MODAL_MODEL_NAME "humanizer"
# Opcional para proteger la web:
npx netlify-cli env:set APP_ACCESS_KEY "tu-clave-privada"
npx netlify-cli deploy --prod
```

### Verificación en Netlify

1. Abre `https://<tu-sitio>.netlify.app/health` — debe responder `{"status":"ok","runtime":"netlify-edge","modalConfigured":true,"demoMode":false}`.
2. Abre `https://<tu-sitio>.netlify.app/` — el pie mostrará `web: Netlify Edge` y la barra superior indicará `auto-wake` sin despertar la GPU hasta que pulses **Humanizar**.


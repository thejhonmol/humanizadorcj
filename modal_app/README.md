# Modal Inference Backend (`jialinyyzz/humanizer`)

Despliega el modelo `jialinyyzz/humanizer` (Gemma 4 12B) en una GPU `L40S` de Modal usando vLLM con `scale-to-zero` (`scaledown_window=300` s).

> **Nota en Windows:** Si `modal.exe` está bloqueado por Application Control, usa siempre `python -m modal ...`.

## 1. Pre-descargar pesos en CPU (recomendado)

Evita pagar tiempo de GPU descargando ~24 GB en el primer arranque:

```bash
python -m modal run modal_app/humanizer_modal.py::download_model
```

## 2. Desplegar el servidor web vLLM

Sin autenticación Bearer:

```bash
python -m modal deploy modal_app/humanizer_modal.py
```

O con clave Bearer opcional (`MODAL_API_KEY`):

```powershell
$env:MODAL_API_KEY = "tu-clave-secreta"
python -m modal deploy modal_app/humanizer_modal.py
```

Al terminar, copia la URL `https://<tu-workspace>--humanizer-vllm-serve.modal.run` y úsala como `MODAL_ENDPOINT_URL` en BotKeep Cloud.

## 3. Reglas importantes del modelo

- Usa siempre `/v1/completions` (nunca `/v1/chat/completions`).
- `--generation-config vllm` evita que `generation_config.json` fuerce `top_k=64`.
- `--limit-mm-per-prompt '{"image": 0, "audio": 0, "video": 0}'` desactiva el perfilado multimodal de `gemma4_unified`.

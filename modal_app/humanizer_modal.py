"""Modal vLLM deployment for jialinyyzz/humanizer (Gemma 4 12B)."""

import os
import subprocess
import modal

MODEL_ID = "jialinyyzz/humanizer"
SERVED_MODEL_NAME = "humanizer"
VLLM_PORT = 8000
MINUTES = 60

app = modal.App("humanizer-vllm")

vllm_image = (
    modal.Image.debian_slim(python_version="3.12")
    .uv_pip_install(
        "vllm",
        "transformers>=5.14.1",
        "huggingface_hub[hf_transfer]",
        "hf_transfer",
    )
    .env(
        {
            "HF_HUB_ENABLE_HF_TRANSFER": "1",
            "VLLM_USE_V1": "1",
        }
    )
)

hf_cache_vol = modal.Volume.from_name("humanizer-hf-cache", create_if_missing=True)
vllm_cache_vol = modal.Volume.from_name("humanizer-vllm-cache", create_if_missing=True)

secrets = []
if os.environ.get("MODAL_API_KEY"):
    secrets.append(
        modal.Secret.from_dict({"VLLM_API_KEY": os.environ["MODAL_API_KEY"]})
    )


@app.function(
    image=vllm_image,
    volumes={"/root/.cache/huggingface": hf_cache_vol},
    timeout=20 * MINUTES,
)
def download_model():
    """Pre-download jialinyyzz/humanizer weights into the persistent HF volume on CPU."""
    from huggingface_hub import snapshot_download

    path = snapshot_download(MODEL_ID)
    hf_cache_vol.commit()
    print(f"Downloaded {MODEL_ID} to {path}")
    return path


@app.function(
    image=vllm_image,
    gpu="L40S",
    min_containers=0,
    max_containers=2,
    scaledown_window=5 * MINUTES,
    timeout=15 * MINUTES,
    secrets=secrets,
    volumes={
        "/root/.cache/huggingface": hf_cache_vol,
        "/root/.cache/vllm": vllm_cache_vol,
    },
)
@modal.concurrent(max_inputs=8)
@modal.web_server(port=VLLM_PORT, startup_timeout=15 * MINUTES)
def serve():
    """Serve jialinyyzz/humanizer via vLLM OpenAI-compatible /v1/completions."""
    cmd = [
        "vllm",
        "serve",
        MODEL_ID,
        "--served-model-name",
        SERVED_MODEL_NAME,
        "--host",
        "0.0.0.0",
        "--port",
        str(VLLM_PORT),
        "--dtype",
        "bfloat16",
        "--max-model-len",
        "8192",
        "--gpu-memory-utilization",
        "0.90",
        "--generation-config",
        "vllm",
        "--limit-mm-per-prompt",
        '{"image": 0, "audio": 0, "video": 0}',
    ]

    api_key = os.environ.get("VLLM_API_KEY")
    if api_key:
        cmd.extend(["--api-key", api_key])

    subprocess.Popen(cmd)

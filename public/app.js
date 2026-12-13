import { computeWordDiff } from "/diff.js";

const SAMPLE_TEXT = `En el panorama tecnológico actual, en constante evolución, las organizaciones deben aprovechar soluciones innovadoras para optimizar la eficiencia operativa. Además, es importante señalar que nuestra auditoría del tercer trimestre de 2025 registró una reducción del 14.2% en la latencia en 42 nodos regionales, según informó la Dra. Elena Vance el 12 de octubre de 2025. En conclusión, la adopción de estas metodologías permitirá sin duda a los equipos alcanzar un crecimiento sostenible.`;

const STORAGE_KEYS = {
  theme: "humanizer_theme",
  accessKey: "humanizer_access_key",
};

const els = {
  statusPill: document.getElementById("statusPill"),
  statusText: document.getElementById("statusText"),
  themeToggle: document.getElementById("themeToggle"),
  accessKeyBtn: document.getElementById("accessKeyBtn"),
  draftInput: document.getElementById("draftInput"),
  inputStats: document.getElementById("inputStats"),
  outputViewport: document.getElementById("outputViewport"),
  outputBanner: document.getElementById("outputBanner"),
  outputStats: document.getElementById("outputStats"),
  telemetry: document.getElementById("telemetry"),
  sampleBtn: document.getElementById("sampleBtn"),
  pasteBtn: document.getElementById("pasteBtn"),
  clearBtn: document.getElementById("clearBtn"),
  viewTextBtn: document.getElementById("viewTextBtn"),
  viewDiffBtn: document.getElementById("viewDiffBtn"),
  rerunBtn: document.getElementById("rerunBtn"),
  copyBtn: document.getElementById("copyBtn"),
  humanizeBtn: document.getElementById("humanizeBtn"),
  stopBtn: document.getElementById("stopBtn"),
  accessModal: document.getElementById("accessModal"),
  accessForm: document.getElementById("accessForm"),
  accessKeyInput: document.getElementById("accessKeyInput"),
  closeModalBtn: document.getElementById("closeModalBtn"),
};

const state = {
  maxInputChars: 12000,
  requiresAccessKey: false,
  accessKey: "",
  viewMode: "text",
  lastDraft: "",
  outputText: "",
  isStreaming: false,
  abortController: null,
  timerHandle: null,
  startedAt: 0,
  tokenCount: 0,
};

function formatNumber(n) {
  return Number(n).toLocaleString("en-US");
}

function countWords(text) {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  const cjk = (trimmed.match(/[\u4e00-\u9fff]/g) || []).length;
  const nonCjkWords = (trimmed.replace(/[\u4e00-\u9fff]/g, " ").match(/\S+/g) || []).length;
  return cjk + nonCjkWords;
}

function setStatusPill(pillState, label) {
  els.statusPill.dataset.state = pillState;
  els.statusText.textContent = label;
}

function setBanner(kind, message) {
  if (!message) {
    els.outputBanner.hidden = true;
    els.outputBanner.textContent = "";
    els.outputBanner.className = "banner";
    return;
  }
  els.outputBanner.hidden = false;
  els.outputBanner.textContent = message;
  els.outputBanner.className = `banner ${kind ? `is-${kind}` : ""}`.trim();
}

function updateThemeUI(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  els.themeToggle.textContent =
    theme === "light" ? "Modo oscuro" : "Modo claro";
}

function toggleTheme() {
  const current =
    document.documentElement.getAttribute("data-theme") === "light"
      ? "light"
      : "dark";
  const next = current === "light" ? "dark" : "light";
  updateThemeUI(next);
  try {
    localStorage.setItem(STORAGE_KEYS.theme, next);
  } catch {}
}

function loadSavedState() {
  const theme =
    document.documentElement.getAttribute("data-theme") === "light"
      ? "light"
      : "dark";
  updateThemeUI(theme);

  try {
    const savedKey = localStorage.getItem(STORAGE_KEYS.accessKey);
    if (savedKey) {
      state.accessKey = savedKey;
      els.accessKeyInput.value = savedKey;
    }
  } catch {}
}

function updateInputStats() {
  const text = els.draftInput.value;
  const words = countWords(text);
  const chars = text.length;
  els.inputStats.textContent = `${formatNumber(words)} palabras · ${formatNumber(chars)} / ${formatNumber(state.maxInputChars)} caracteres`;
  els.inputStats.style.color =
    chars > state.maxInputChars ? "var(--danger)" : "";
}

function updateOutputStats() {
  const text = state.outputText;
  const words = countWords(text);
  const chars = text.length;
  els.outputStats.textContent = `${formatNumber(words)} palabras · ${formatNumber(chars)} caracteres`;
  const hasOutput = text.length > 0;
  els.copyBtn.disabled = !hasOutput;
  els.rerunBtn.disabled = state.isStreaming || !state.lastDraft;
}

function renderOutput() {
  const viewport = els.outputViewport;
  viewport.innerHTML = "";

  if (!state.outputText && !state.isStreaming) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML =
      "<span>Tu texto aparecerá aquí cuando pulses <strong>Humanizar</strong>.</span>";
    viewport.appendChild(empty);
    updateOutputStats();
    return;
  }

  if (state.viewMode === "diff" && state.lastDraft && state.outputText) {
    const segments = computeWordDiff(state.lastDraft, state.outputText);
    const frag = document.createDocumentFragment();
    for (const seg of segments) {
      if (seg.type === "equal") {
        frag.appendChild(document.createTextNode(seg.value));
      } else {
        const span = document.createElement("span");
        span.className = seg.type === "insert" ? "diff-ins" : "diff-del";
        span.textContent = seg.value;
        frag.appendChild(span);
      }
    }
    viewport.appendChild(frag);
  } else {
    viewport.appendChild(document.createTextNode(state.outputText));
  }

  if (state.isStreaming) {
    const cursor = document.createElement("span");
    cursor.className = "cursor-block";
    cursor.setAttribute("aria-hidden", "true");
    viewport.appendChild(cursor);
  }

  viewport.scrollTop = viewport.scrollHeight;
  updateOutputStats();
}

function setViewMode(mode) {
  state.viewMode = mode;
  els.viewTextBtn.classList.toggle("is-active", mode === "text");
  els.viewDiffBtn.classList.toggle("is-active", mode === "diff");
  els.viewTextBtn.setAttribute("aria-pressed", String(mode === "text"));
  els.viewDiffBtn.setAttribute("aria-pressed", String(mode === "diff"));
  renderOutput();
}

async function fetchStatus() {
  try {
    const res = await fetch("/api/status", { cache: "no-store" });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    state.maxInputChars = Number(data.maxInputChars) || 12000;
    state.requiresAccessKey = Boolean(data.requiresAccessKey);
    els.accessKeyBtn.hidden = !state.requiresAccessKey;
    updateInputStats();

    if (data.demoMode) {
      setStatusPill("demo", "Vista previa");
    } else if (!data.configured) {
      setStatusPill("unconfigured", "No disponible");
      setBanner(
        "warning",
        "El servicio está en mantenimiento temporal. Intenta de nuevo en unos minutos."
      );
    } else if (data.warm) {
      setStatusPill("warm", "Disponible");
    } else {
      setStatusPill("ready", "Disponible");
    }
  } catch {
    setStatusPill("error", "Sin conexión");
  }
}

function startElapsedTimer() {
  stopElapsedTimer();
  state.startedAt = performance.now();
  state.timerHandle = setInterval(() => {
    const sec = ((performance.now() - state.startedAt) / 1000).toFixed(1);
    els.telemetry.textContent = `Procesando · ${sec}s`;
  }, 100);
}

function stopElapsedTimer(finalSummary) {
  if (state.timerHandle) {
    clearInterval(state.timerHandle);
    state.timerHandle = null;
  }
  if (finalSummary) {
    els.telemetry.textContent = finalSummary;
  }
}

function setStreamingUI(active) {
  state.isStreaming = active;
  els.humanizeBtn.disabled = active;
  els.stopBtn.hidden = !active;
  els.rerunBtn.disabled = active || !state.lastDraft;
}

function openAccessModal() {
  els.accessModal.hidden = false;
  els.accessKeyInput.focus();
}

function closeAccessModal() {
  els.accessModal.hidden = true;
}

async function runHumanize(overrideDraft) {
  if (state.isStreaming) {
    return;
  }

  const draft = typeof overrideDraft === "string" ? overrideDraft : els.draftInput.value;
  const trimmed = draft.trim();
  if (!trimmed) {
    setBanner("warning", "Escribe o pega un borrador antes de continuar.");
    els.draftInput.focus();
    return;
  }

  if (trimmed.length > state.maxInputChars) {
    setBanner(
      "error",
      `El borrador supera el límite de ${formatNumber(state.maxInputChars)} caracteres.`
    );
    return;
  }

  if (state.requiresAccessKey && !state.accessKey) {
    openAccessModal();
    return;
  }

  state.lastDraft = trimmed;
  state.outputText = "";
  state.tokenCount = 0;
  setBanner(null, "");
  setStreamingUI(true);
  renderOutput();
  startElapsedTimer();

  const controller = new AbortController();
  state.abortController = controller;

  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (state.accessKey) {
    headers["X-Access-Key"] = state.accessKey;
  }

  const bodyJson = JSON.stringify({ text: trimmed });

  try {
    const maxAttempts = 5;
    const waitReconnect = () =>
      new Promise((resolve) => {
        const t = setTimeout(resolve, 1500);
        controller.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            resolve();
          },
          { once: true }
        );
      });

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let responseOk = false;
      try {
        const response = await fetch("/api/humanize", {
          method: "POST",
          headers,
          signal: controller.signal,
          body: bodyJson,
        });

        if (!response.ok) {
          const errData = await response.json().catch(() => ({}));
          if (response.status === 401) {
            state.requiresAccessKey = true;
            els.accessKeyBtn.hidden = false;
            openAccessModal();
          }
          throw new Error(errData.error || "No se pudo completar la solicitud.");
        }

        responseOk = true;

        if (!response.body) {
          throw new Error("No se recibió respuesta del servicio.");
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let currentEvent = "message";
        let completedNormally = false;

        const processEventBlock = (block) => {
          const lines = block.split(/\r?\n/);
          let eventName = "message";
          const dataLines = [];

          for (const line of lines) {
            if (!line || line.startsWith(":")) {
              continue;
            }
            if (line.startsWith("event:")) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trim());
            }
          }

          if (dataLines.length === 0) {
            return;
          }

          let payload;
          try {
            payload = JSON.parse(dataLines.join("\n"));
          } catch {
            return;
          }

          currentEvent = eventName;
          if (currentEvent === "status") {
            if (payload.phase === "waking") {
              setStatusPill("waking", "Iniciando...");
              setBanner("warning", payload.message);
            } else if (payload.phase === "streaming") {
              setBanner(null, "");
              setStatusPill("warm", "Disponible");
            }
          } else if (currentEvent === "token") {
            if (typeof payload.text === "string") {
              state.outputText += payload.text;
              state.tokenCount += 1;
              renderOutput();
            }
          } else if (currentEvent === "done") {
            completedNormally = true;
            if (typeof payload.finalText === "string") {
              state.outputText = payload.finalText;
              renderOutput();
            }
            const sec = ((payload.elapsedMs || performance.now() - state.startedAt) / 1000).toFixed(1);
            stopElapsedTimer(`Completado en ${sec}s`);
            if (payload.demo) {
              setStatusPill("demo", "Vista previa");
            } else {
              setStatusPill("warm", "Disponible");
            }
          } else if (currentEvent === "error") {
            throw new Error(payload.message || "Ocurrió un problema al procesar el texto.");
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            processEventBlock(block);
          }
        }

        if (buffer.trim()) {
          processEventBlock(buffer);
        }

        if (!completedNormally && state.tokenCount === 0 && attempt < maxAttempts && !controller.signal.aborted) {
          setStatusPill("waking", "Iniciando...");
          setBanner("warning", "El motor sigue iniciándose. Mantén esta ventana abierta, reconectando automáticamente...");
          await waitReconnect();
          if (controller.signal.aborted) {
            throw new DOMException("Aborted", "AbortError");
          }
          continue;
        }
        break;
      } catch (innerErr) {
        const elapsedMs = performance.now() - state.startedAt;
        const canRetryColdStart =
          responseOk &&
          innerErr?.name !== "AbortError" &&
          !controller.signal.aborted &&
          state.tokenCount === 0 &&
          attempt < maxAttempts &&
          elapsedMs > 15_000;

        if (canRetryColdStart) {
          setStatusPill("waking", "Iniciando...");
          setBanner("warning", "El motor sigue iniciándose. Mantén esta ventana abierta, reconectando automáticamente...");
          await waitReconnect();
          if (controller.signal.aborted) {
            throw new DOMException("Aborted", "AbortError");
          }
          continue;
        }
        throw innerErr;
      }
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      setBanner("warning", "Proceso detenido.");
      stopElapsedTimer("Detenido");
    } else {
      setBanner("error", err?.message || "No se pudo completar la solicitud.");
      stopElapsedTimer("Error");
      fetchStatus();
    }
  } finally {
    state.abortController = null;
    setStreamingUI(false);
    renderOutput();
  }
}

/* Event listeners */
els.themeToggle.addEventListener("click", toggleTheme);

els.draftInput.addEventListener("input", updateInputStats);
els.draftInput.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    runHumanize();
  }
});

els.sampleBtn.addEventListener("click", () => {
  els.draftInput.value = SAMPLE_TEXT;
  updateInputStats();
  els.draftInput.focus();
});

els.pasteBtn.addEventListener("click", async () => {
  try {
    const clip = await navigator.clipboard.readText();
    if (clip) {
      els.draftInput.value = clip;
      updateInputStats();
    }
  } catch {
    setBanner("warning", "El navegador bloqueó el portapapeles; pega con Ctrl+V.");
  }
});

els.clearBtn.addEventListener("click", () => {
  els.draftInput.value = "";
  updateInputStats();
  setBanner(null, "");
  els.draftInput.focus();
});

els.viewTextBtn.addEventListener("click", () => setViewMode("text"));
els.viewDiffBtn.addEventListener("click", () => setViewMode("diff"));

els.copyBtn.addEventListener("click", async () => {
  if (!state.outputText) {
    return;
  }
  try {
    await navigator.clipboard.writeText(state.outputText);
    const prev = els.copyBtn.textContent;
    els.copyBtn.textContent = "Copiado";
    setTimeout(() => {
      els.copyBtn.textContent = prev;
    }, 1500);
  } catch {
    setBanner("warning", "No se pudo copiar al portapapeles.");
  }
});

els.rerunBtn.addEventListener("click", () => {
  if (state.lastDraft) {
    runHumanize(state.lastDraft);
  }
});

els.humanizeBtn.addEventListener("click", () => runHumanize());
els.stopBtn.addEventListener("click", () => {
  state.abortController?.abort();
});

els.accessKeyBtn.addEventListener("click", openAccessModal);
els.closeModalBtn.addEventListener("click", closeAccessModal);
els.accessForm.addEventListener("submit", (e) => {
  e.preventDefault();
  state.accessKey = els.accessKeyInput.value.trim();
  try {
    localStorage.setItem(STORAGE_KEYS.accessKey, state.accessKey);
  } catch {}
  closeAccessModal();
  setBanner(null, "");
});

loadSavedState();
updateInputStats();
renderOutput();
fetchStatus();

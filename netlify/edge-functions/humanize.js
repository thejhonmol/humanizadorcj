import {
  buildCompletionPrompt,
  clampNumber,
  cleanTruncatedEnding,
  computeDynamicMaxTokens,
  computeMaxOutputWords,
  countWords,
  generateDemoRewrite,
  jsonResponse,
  loadPromptFormat,
  readEdgeConfig,
  shouldPassthroughShortText,
  timingSafeMatch,
  trimToWordLimit,
} from "./lib/shared.js";

const KEEPALIVE_INTERVAL_MS = 4_000;
const WAKING_NOTICE_MS = 3_500;
const UPSTREAM_TIMEOUT_MS = 10 * 60_000;

export default async function handler(request) {
  if (request.method !== "POST") {
    return jsonResponse(
      { error: "Método no permitido. Usa POST." },
      405,
      { Allow: "POST" }
    );
  }

  const cfg = readEdgeConfig();

  if (cfg.appAccessKey) {
    const providedKey = request.headers.get("X-Access-Key") || "";
    if (!timingSafeMatch(providedKey, cfg.appAccessKey)) {
      return jsonResponse(
        {
          error: "Código de acceso inválido o faltante.",
          requiresAccessKey: true,
        },
        401
      );
    }
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Solicitud inválida." }, 400);
  }

  const rawText = body?.text;
  if (typeof rawText !== "string" || rawText.trim().length === 0) {
    return jsonResponse({ error: "Ingresa un texto para humanizar." }, 400);
  }

  const trimmedText = rawText.trim();
  if (trimmedText.length > cfg.maxInputChars) {
    return jsonResponse(
      { error: `El texto supera el límite de ${cfg.maxInputChars} caracteres.` },
      400
    );
  }

  if (!cfg.demoMode && !cfg.modalEndpointUrl) {
    return jsonResponse(
      {
        error:
          "El servicio no está disponible en este momento. Intenta de nuevo más tarde.",
      },
      503
    );
  }

  const temperature = clampNumber(body?.temperature, 0.0, 2.0, 1.0);
  const topP = clampNumber(body?.top_p, 0.05, 1.0, 0.95);
  const requestedMaxTokens =
    body?.max_tokens !== undefined
      ? clampNumber(body.max_tokens, 64, 4096, 2048)
      : undefined;
  const maxTokens = computeDynamicMaxTokens(trimmedText, requestedMaxTokens);
  const inputWords = countWords(trimmedText);
  const maxOutputWords = computeMaxOutputWords(trimmedText);
  const isShortPassthrough = shouldPassthroughShortText(trimmedText);

  const promptState = isShortPassthrough ? null : await loadPromptFormat();
  const prompt = isShortPassthrough
    ? ""
    : buildCompletionPrompt(trimmedText, promptState.format);

  const encoder = new TextEncoder();
  const abortController = new AbortController();
  let closed = false;
  let keepaliveTimer = null;
  let wakingTimer = null;
  let timeoutTimer = null;

  const cleanupTimers = () => {
    if (keepaliveTimer !== null) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
    if (wakingTimer !== null) {
      clearTimeout(wakingTimer);
      wakingTimer = null;
    }
    if (timeoutTimer !== null) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
  };

  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (event, data) => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          closed = true;
        }
      };

      const closeStream = () => {
        cleanupTimers();
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {}
        }
      };

      const startedMs = Date.now();

      keepaliveTimer = setInterval(() => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        } catch {
          closed = true;
        }
      }, KEEPALIVE_INTERVAL_MS);

      timeoutTimer = setTimeout(() => {
        abortController.abort(new Error("Upstream timeout"));
      }, UPSTREAM_TIMEOUT_MS);

      if (isShortPassthrough) {
        sendEvent("status", {
          phase: "streaming",
          message: "Escribiendo resultado...",
        });
        sendEvent("token", { text: trimmedText });
        sendEvent("done", {
          tokens: 1,
          elapsedMs: Date.now() - startedMs,
          model: "jialinyyzz/humanizer",
          passthrough: true,
        });
        closeStream();
        return;
      }

      if (cfg.demoMode) {
        sendEvent("status", {
          phase: "connecting",
          message: "Preparando tu texto...",
        });
        sendEvent("status", {
          phase: "streaming",
          message: "Escribiendo resultado...",
        });

        const demoText = generateDemoRewrite(trimmedText);
        const chunks = demoText.match(/\S+\s*/g) || [demoText];
        let emitted = 0;

        for (const chunk of chunks) {
          if (closed) {
            break;
          }
          sendEvent("token", { text: chunk });
          emitted += 1;
          await new Promise((resolve) => setTimeout(resolve, 12));
        }

        if (!closed) {
          sendEvent("done", {
            tokens: emitted,
            elapsedMs: Date.now() - startedMs,
            model: "jialinyyzz/humanizer",
            demo: true,
          });
        }
        closeStream();
        return;
      }

      sendEvent("status", {
        phase: "connecting",
        message: "Preparando tu texto...",
      });

      wakingTimer = setTimeout(() => {
        if (!closed) {
          sendEvent("status", {
            phase: "waking",
            message:
              "Iniciando el motor de escritura... La primera solicitud puede tardar entre 2 y 4 minutos.",
          });
        }
      }, WAKING_NOTICE_MS);

      const upstreamUrl = `${cfg.modalEndpointUrl.replace(/\/+$/, "")}/v1/completions`;
      const headers = {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      };

      if (cfg.modalApiKey) {
        headers.Authorization = `Bearer ${cfg.modalApiKey}`;
      }
      if (cfg.modalProxyKey && cfg.modalProxySecret) {
        headers["Modal-Key"] = cfg.modalProxyKey;
        headers["Modal-Secret"] = cfg.modalProxySecret;
      }

      const payload = {
        model: cfg.modalModelName,
        prompt,
        temperature,
        top_p: topP,
        top_k: -1,
        min_p: 0.0,
        repetition_penalty: 1.0,
        max_tokens: maxTokens,
        stream: true,
      };

      try {
        const upstreamResponse = await fetch(upstreamUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal: abortController.signal,
        });

        if (!upstreamResponse.ok) {
          const errBody = await upstreamResponse.text().catch(() => "");
          console.error(
            `[humanize] Upstream HTTP ${upstreamResponse.status}: ${errBody.slice(0, 200)}`
          );
          throw new Error(
            "Ocurrió un problema temporal al procesar tu texto. Intenta de nuevo."
          );
        }

        if (!upstreamResponse.body) {
          throw new Error(
            "Ocurrió un problema temporal al procesar tu texto. Intenta de nuevo."
          );
        }

        const reader = upstreamResponse.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let firstTokenSeen = false;
        let tokenCount = 0;
        let emittedText = "";
        let stoppedByLengthGuard = false;
        let finalText = null;

        while (!closed && !stoppedByLengthGuard) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith(":") || !line.startsWith("data:")) {
              continue;
            }

            const dataStr = line.slice(5).trim();
            if (dataStr === "[DONE]") {
              continue;
            }

            let parsed;
            try {
              parsed = JSON.parse(dataStr);
            } catch {
              continue;
            }

            if (parsed?.error) {
              console.error("[humanize] Upstream error payload:", parsed.error);
              throw new Error(
                "Ocurrió un problema temporal al procesar tu texto. Intenta de nuevo."
              );
            }

            const deltaText = parsed?.choices?.[0]?.text;
            if (typeof deltaText === "string" && deltaText.length > 0) {
              if (!firstTokenSeen) {
                firstTokenSeen = true;
                if (wakingTimer !== null) {
                  clearTimeout(wakingTimer);
                  wakingTimer = null;
                }
                sendEvent("status", {
                  phase: "streaming",
                  message: "Escribiendo resultado...",
                });
              }

              const candidate = emittedText + deltaText;
              if (countWords(candidate) > maxOutputWords) {
                const bounded = trimToWordLimit(candidate, maxOutputWords);
                const remainder = bounded.slice(emittedText.length);
                if (remainder.length > 0) {
                  tokenCount += 1;
                  sendEvent("token", { text: remainder });
                }
                emittedText = bounded;
                stoppedByLengthGuard = true;
                finalText = cleanTruncatedEnding(
                  bounded,
                  Math.floor(inputWords * 0.7)
                );
                abortController.abort(new Error("Word limit reached"));
                break;
              }

              emittedText = candidate;
              tokenCount += 1;
              sendEvent("token", { text: deltaText });
            }
          }
        }

        decoder.decode();

        if (!closed) {
          const donePayload = {
            tokens: tokenCount,
            elapsedMs: Date.now() - startedMs,
            model: "jialinyyzz/humanizer",
          };
          if (stoppedByLengthGuard) {
            donePayload.truncated = true;
            donePayload.maxWords = maxOutputWords;
            donePayload.finalText = finalText;
          }
          sendEvent("done", donePayload);
        }
      } catch (err) {
        if (!closed && !stoppedByLengthGuard) {
          const message =
            err?.name === "AbortError"
              ? "La solicitud tardó demasiado. Intenta de nuevo."
              : err?.message || "Ocurrió un problema inesperado. Intenta de nuevo.";
          sendEvent("error", { message });
        } else if (!closed && stoppedByLengthGuard) {
          sendEvent("done", {
            tokens: tokenCount,
            elapsedMs: Date.now() - startedMs,
            model: "jialinyyzz/humanizer",
            truncated: true,
            maxWords: maxOutputWords,
            finalText,
          });
        }
      } finally {
        closeStream();
      }
    },

    cancel() {
      closed = true;
      cleanupTimers();
      abortController.abort(new Error("Client disconnected"));
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export const config = {
  path: "/api/humanize",
};

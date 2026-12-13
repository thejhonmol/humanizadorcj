import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { loadEnvFile } from "./lib/env.js";
import {
  cleanTruncatedEnding,
  computeDynamicMaxTokens,
  computeMaxOutputWords,
  countWords,
  shouldPassthroughShortText,
  trimToWordLimit,
} from "./lib/lengthGuard.js";
import { buildCompletionPrompt, loadPromptFormat } from "./lib/promptFormat.js";
import { createRateLimiter } from "./lib/rateLimit.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const WARM_WINDOW_MS = 300_000;
const KEEPALIVE_INTERVAL_MS = 4_000;
const WAKING_NOTICE_MS = 3_500;
const UPSTREAM_TIMEOUT_MS = 10 * 60_000;

function timingSafeMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") {
    return false;
  }
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function clampNumber(value, min, max, fallback) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, num));
}

function parseBoolean(value, fallback = false) {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1" || normalized === "yes") {
      return true;
    }
    if (normalized === "false" || normalized === "0" || normalized === "no") {
      return false;
    }
  }
  return fallback;
}

function writeSseEvent(res, event, data) {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function generateDemoRewrite(draft) {
  const trimmed = draft.trim();
  const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
  if (hasCjk) {
    return (
      "（演示模式输出）这段文字已经按更自然的中文语序重写。原来的数字、日期、人名和核心事实都原封不动保留：\n\n" +
      trimmed
    );
  }
  return (
    "[Demo mode] Here is a tighter, more direct rewrite while keeping every number, date, name, and quote intact:\n\n" +
    trimmed
      .replace(/\bIn conclusion,\s*/gi, "")
      .replace(/\bFurthermore,\s*/gi, "On top of that, ")
      .replace(/\bAdditionally,\s*/gi, "Also, ")
      .replace(/\bIt is important to note that\s*/gi, "")
      .replace(/\butilize\b/gi, "use")
      .replace(/\bleverage\b/gi, "use")
  );
}

export function createApp(options = {}) {
  const config = {
    modalEndpointUrl: (options.modalEndpointUrl ?? process.env.MODAL_ENDPOINT_URL ?? "").trim(),
    modalApiKey: (options.modalApiKey ?? process.env.MODAL_API_KEY ?? "").trim(),
    modalModelName: (options.modalModelName ?? process.env.MODAL_MODEL_NAME ?? "humanizer").trim() || "humanizer",
    modalProxyKey: (options.modalProxyKey ?? process.env.MODAL_PROXY_KEY ?? "").trim(),
    modalProxySecret: (options.modalProxySecret ?? process.env.MODAL_PROXY_SECRET ?? "").trim(),
    appAccessKey: (options.appAccessKey ?? process.env.APP_ACCESS_KEY ?? "").trim(),
    maxInputChars: clampNumber(options.maxInputChars ?? process.env.MAX_INPUT_CHARS, 200, 50_000, 12_000),
    rateLimitMax: clampNumber(options.rateLimitMax ?? process.env.RATE_LIMIT_MAX, 0, 1_000, 20),
    rateLimitWindowMs: clampNumber(
      options.rateLimitWindowMs ?? process.env.RATE_LIMIT_WINDOW_MS,
      1_000,
      3_600_000,
      60_000
    ),
    demoMode: parseBoolean(options.demoMode ?? process.env.DEMO_MODE, false),
    demoDelayMs: clampNumber(options.demoDelayMs, 0, 200, 18),
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    promptFormat: options.promptFormat ?? null,
    publicDir: options.publicDir ?? path.join(__dirname, "public"),
  };

  const startedAt = Date.now();
  let lastWarmAt = 0;
  let promptState = config.promptFormat
    ? { format: config.promptFormat, source: "custom" }
    : null;

  if (!promptState) {
    loadPromptFormat({ fetchImpl: config.fetchImpl })
      .then((res) => {
        promptState = res;
      })
      .catch(() => {
        // Fallback already handled inside loadPromptFormat
      });
  }

  const rateLimiter = createRateLimiter({
    windowMs: config.rateLimitWindowMs,
    max: config.rateLimitMax,
  });

  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    next();
  });

  app.use(express.json({ limit: "256kb" }));
  app.use(express.static(config.publicDir));

  app.get("/health", (_req, res) => {
    res.status(200).json({
      status: "ok",
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      modalConfigured: Boolean(config.modalEndpointUrl),
      demoMode: config.demoMode,
    });
  });

  app.get("/api/status", async (_req, res) => {
    if (!promptState) {
      promptState = await loadPromptFormat({ fetchImpl: config.fetchImpl });
    }
    const now = Date.now();
    const warmElapsed = now - lastWarmAt;
    const warm = lastWarmAt > 0 && warmElapsed < WARM_WINDOW_MS;
    const warmSecondsRemaining = warm
      ? Math.ceil((WARM_WINDOW_MS - warmElapsed) / 1000)
      : 0;

    res.status(200).json({
      configured: Boolean(config.modalEndpointUrl),
      demoMode: config.demoMode,
      requiresAccessKey: Boolean(config.appAccessKey),
      model: "jialinyyzz/humanizer",
      maxInputChars: config.maxInputChars,
      warm,
      warmSecondsRemaining,
      promptSource: promptState.source,
      runtime: "node",
    });
  });

  app.post("/api/humanize", async (req, res) => {
    if (config.appAccessKey) {
      const providedKey = req.get("X-Access-Key") || "";
      if (!timingSafeMatch(providedKey, config.appAccessKey)) {
        res.status(401).json({
          error: "Código de acceso inválido o faltante.",
          requiresAccessKey: true,
        });
        return;
      }
    }

    const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
    const rate = rateLimiter.check(clientIp);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSec));
      res.status(429).json({
        error: `Demasiadas peticiones. Intenta de nuevo en ${rate.retryAfterSec}s.`,
      });
      return;
    }

    const rawText = req.body?.text;
    if (typeof rawText !== "string" || rawText.trim().length === 0) {
      res.status(400).json({ error: "Ingresa un texto para humanizar." });
      return;
    }

    const trimmedText = rawText.trim();
    if (trimmedText.length > config.maxInputChars) {
      res.status(400).json({
        error: `El texto supera el límite de ${config.maxInputChars} caracteres.`,
      });
      return;
    }

    if (!config.demoMode && !config.modalEndpointUrl) {
      res.status(503).json({
        error:
          "El servicio no está disponible en este momento. Intenta de nuevo más tarde.",
      });
      return;
    }

    const temperature = clampNumber(req.body?.temperature, 0.0, 2.0, 1.0);
    const topP = clampNumber(req.body?.top_p, 0.05, 1.0, 0.95);
    const requestedMaxTokens =
      req.body?.max_tokens !== undefined
        ? clampNumber(req.body.max_tokens, 64, 4096, 2048)
        : undefined;
    const maxTokens = computeDynamicMaxTokens(trimmedText, requestedMaxTokens);
    const inputWords = countWords(trimmedText);
    const maxOutputWords = computeMaxOutputWords(trimmedText);
    const isShortPassthrough = shouldPassthroughShortText(trimmedText);

    let prompt = "";
    if (!isShortPassthrough) {
      if (!promptState) {
        promptState = await loadPromptFormat({ fetchImpl: config.fetchImpl });
      }
      prompt = buildCompletionPrompt(trimmedText, promptState.format);
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const startedMs = Date.now();
    const abortController = new AbortController();
    let clientClosed = false;

    const keepaliveTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(": keepalive\n\n");
      }
    }, KEEPALIVE_INTERVAL_MS);

    let wakingTimer = null;
    const timeoutTimer = setTimeout(() => {
      abortController.abort(new Error("Upstream timeout"));
    }, UPSTREAM_TIMEOUT_MS);

    const cleanupTimers = () => {
      clearInterval(keepaliveTimer);
      if (wakingTimer) {
        clearTimeout(wakingTimer);
        wakingTimer = null;
      }
      clearTimeout(timeoutTimer);
    };

    res.on("close", () => {
      if (!res.writableEnded) {
        clientClosed = true;
        cleanupTimers();
        abortController.abort(new Error("Client disconnected"));
      }
    });

    if (isShortPassthrough) {
      cleanupTimers();
      writeSseEvent(res, "status", {
        phase: "streaming",
        message: "Escribiendo resultado...",
      });
      writeSseEvent(res, "token", { text: trimmedText });
      if (!clientClosed) {
        writeSseEvent(res, "done", {
          tokens: 1,
          elapsedMs: Date.now() - startedMs,
          model: "jialinyyzz/humanizer",
          passthrough: true,
        });
        res.end();
      }
      return;
    }

    if (config.demoMode) {
      writeSseEvent(res, "status", {
        phase: "connecting",
        message: "Preparando tu texto...",
      });

      const demoText = generateDemoRewrite(trimmedText);
      const chunks = demoText.match(/\S+\s*/g) || [demoText];
      let emitted = 0;

      writeSseEvent(res, "status", {
        phase: "streaming",
        message: "Escribiendo resultado...",
      });

      for (const chunk of chunks) {
        if (clientClosed) {
          break;
        }
        writeSseEvent(res, "token", { text: chunk });
        emitted += 1;
        if (config.demoDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, config.demoDelayMs));
        }
      }

      cleanupTimers();
      if (!clientClosed) {
        lastWarmAt = Date.now();
        writeSseEvent(res, "done", {
          tokens: emitted,
          elapsedMs: Date.now() - startedMs,
          model: "jialinyyzz/humanizer",
          demo: true,
        });
        res.end();
      }
      return;
    }

    writeSseEvent(res, "status", {
      phase: "connecting",
      message: "Preparando tu texto...",
    });

    wakingTimer = setTimeout(() => {
      if (!clientClosed) {
        writeSseEvent(res, "status", {
          phase: "waking",
          message:
            "Iniciando el motor de escritura... La primera solicitud puede tardar entre 2 y 4 minutos.",
        });
      }
    }, WAKING_NOTICE_MS);

    const upstreamUrl = `${config.modalEndpointUrl.replace(/\/+$/, "")}/v1/completions`;
    const headers = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };

    if (config.modalApiKey) {
      headers.Authorization = `Bearer ${config.modalApiKey}`;
    }
    if (config.modalProxyKey && config.modalProxySecret) {
      headers["Modal-Key"] = config.modalProxyKey;
      headers["Modal-Secret"] = config.modalProxySecret;
    }

    const payload = {
      model: config.modalModelName,
      prompt,
      temperature,
      top_p: topP,
      top_k: -1,
      min_p: 0.0,
      repetition_penalty: 1.0,
      max_tokens: maxTokens,
      stream: true,
    };

    let stoppedByLengthGuard = false;
    let finalText = null;
    let tokenCount = 0;

    try {
      const upstreamResponse = await config.fetchImpl(upstreamUrl, {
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
      let emittedText = "";

      while (!clientClosed && !stoppedByLengthGuard) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || line.startsWith(":")) {
            continue;
          }
          if (!line.startsWith("data:")) {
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
              lastWarmAt = Date.now();
              if (wakingTimer) {
                clearTimeout(wakingTimer);
                wakingTimer = null;
              }
              writeSseEvent(res, "status", {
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
                writeSseEvent(res, "token", { text: remainder });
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
            writeSseEvent(res, "token", { text: deltaText });
          }
        }
      }

      const trailing = decoder.decode();
      if (trailing) {
        buffer += trailing;
      }

      if (!clientClosed) {
        lastWarmAt = Date.now();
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
        writeSseEvent(res, "done", donePayload);
        res.end();
      }
    } catch (err) {
      if (!clientClosed && !stoppedByLengthGuard) {
        const message =
          err?.name === "AbortError"
            ? "La solicitud tardó demasiado. Intenta de nuevo."
            : err?.message || "Ocurrió un problema inesperado. Intenta de nuevo.";
        writeSseEvent(res, "error", { message });
        res.end();
      } else if (!clientClosed && stoppedByLengthGuard) {
        lastWarmAt = Date.now();
        writeSseEvent(res, "done", {
          tokens: tokenCount,
          elapsedMs: Date.now() - startedMs,
          model: "jialinyyzz/humanizer",
          truncated: true,
          maxWords: maxOutputWords,
          finalText,
        });
        res.end();
      }
    } finally {
      cleanupTimers();
    }
  });

  app.locals.cleanup = () => {
    rateLimiter.close();
  };

  return app;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMain) {
  loadEnvFile();
  const port = Number(process.env.SERVER_PORT || process.env.PORT || 3000);
  const app = createApp();
  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`[humanizer] listening on http://0.0.0.0:${port}`);
  });

  const shutdown = (signal) => {
    console.log(`[humanizer] received ${signal}, shutting down...`);
    app.locals.cleanup?.();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

import {
  buildCompletionPrompt,
  FALLBACK_PROMPT_FORMAT,
  loadPromptFormat,
} from "../../../lib/promptFormat.js";
import {
  cleanTruncatedEnding,
  computeDynamicMaxTokens,
  computeMaxOutputWords,
  countWords,
  shouldPassthroughShortText,
  trimToWordLimit,
} from "../../../lib/lengthGuard.js";

export {
  buildCompletionPrompt,
  cleanTruncatedEnding,
  computeDynamicMaxTokens,
  computeMaxOutputWords,
  countWords,
  FALLBACK_PROMPT_FORMAT,
  loadPromptFormat,
  shouldPassthroughShortText,
  trimToWordLimit,
};

export function getEnv(key) {
  try {
    const netlifyVal = globalThis.Netlify?.env?.get?.(key);
    if (typeof netlifyVal === "string") {
      return netlifyVal;
    }
  } catch {}

  try {
    const denoVal = globalThis.Deno?.env?.get?.(key);
    if (typeof denoVal === "string") {
      return denoVal;
    }
  } catch {}

  try {
    const nodeVal = globalThis.process?.env?.[key];
    if (typeof nodeVal === "string") {
      return nodeVal;
    }
  } catch {}

  return "";
}

export function clampNumber(value, min, max, fallback) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, num));
}

export function parseBoolean(value, fallback = false) {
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

export function readEdgeConfig() {
  return {
    modalEndpointUrl: getEnv("MODAL_ENDPOINT_URL").trim(),
    modalApiKey: getEnv("MODAL_API_KEY").trim(),
    modalModelName: getEnv("MODAL_MODEL_NAME").trim() || "humanizer",
    modalProxyKey: getEnv("MODAL_PROXY_KEY").trim(),
    modalProxySecret: getEnv("MODAL_PROXY_SECRET").trim(),
    appAccessKey: getEnv("APP_ACCESS_KEY").trim(),
    maxInputChars: clampNumber(getEnv("MAX_INPUT_CHARS"), 200, 50_000, 12_000),
    demoMode: parseBoolean(getEnv("DEMO_MODE"), false),
  };
}

export function timingSafeMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") {
    return false;
  }
  const encoder = new TextEncoder();
  const a = encoder.encode(provided);
  const b = encoder.encode(expected);
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

export function generateDemoRewrite(draft) {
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

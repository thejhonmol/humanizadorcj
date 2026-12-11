const HF_PROMPT_FORMAT_URL =
  "https://huggingface.co/jialinyyzz/humanizer/raw/main/prompt_format.json";

export const FALLBACK_PROMPT_FORMAT = Object.freeze({
  instr:
    "Rewrite the text below so it reads like a person wrote it, not a language model.\n\nReorganize it as you see fit. Vary sentence length on purpose. Cut hedging,\nthroat-clearing, and any sentence that only announces what comes next.\nPrefer the concrete word over the abstract one. It is fine to sound uneven.\n\nEvery fact, number, unit, date, name and quotation must survive unchanged.",
  sep: "\n\n### Rewritten:\n\n",
});

let cachedPromptFormat = null;
let cachedSource = "fallback";
let loadPromise = null;

/**
 * Fetches prompt_format.json from Hugging Face once with a short timeout
 * and falls back to the verified official template if unavailable.
 */
export async function loadPromptFormat(options = {}) {
  const { force = false, timeoutMs = 5000, fetchImpl = globalThis.fetch } = options;

  if (!force && cachedPromptFormat) {
    return { format: cachedPromptFormat, source: cachedSource };
  }

  if (!force && loadPromise) {
    return loadPromise;
  }

  loadPromise = (async () => {
    if (typeof fetchImpl !== "function") {
      cachedPromptFormat = FALLBACK_PROMPT_FORMAT;
      cachedSource = "fallback";
      return { format: cachedPromptFormat, source: cachedSource };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(HF_PROMPT_FORMAT_URL, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      if (
        data &&
        typeof data.instr === "string" &&
        data.instr.length > 0 &&
        typeof data.sep === "string" &&
        data.sep.length > 0
      ) {
        cachedPromptFormat = Object.freeze({
          instr: data.instr,
          sep: data.sep,
        });
        cachedSource = "hf";
        return { format: cachedPromptFormat, source: cachedSource };
      }
    } catch {
      // Fall back silently to the verified prompt_format.json copy.
    } finally {
      clearTimeout(timer);
      loadPromise = null;
    }

    cachedPromptFormat = FALLBACK_PROMPT_FORMAT;
    cachedSource = "fallback";
    return { format: cachedPromptFormat, source: cachedSource };
  })();

  return loadPromise;
}

/**
 * Builds the exact byte-for-byte raw completion prompt expected by jialinyyzz/humanizer.
 * Never wraps in chat templates or adds system prompts.
 */
export function buildCompletionPrompt(draft, pf = FALLBACK_PROMPT_FORMAT) {
  if (typeof draft !== "string") {
    throw new TypeError("Draft must be a string");
  }
  const format = pf && typeof pf.instr === "string" && typeof pf.sep === "string"
    ? pf
    : FALLBACK_PROMPT_FORMAT;

  return format.instr + "\n\n" + draft.trim() + format.sep;
}

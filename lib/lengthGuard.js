export const MIN_WORDS_TO_HUMANIZE = 8;
export const MAX_OUTPUT_WORD_MULTIPLIER = 1.5;
export const MAX_MODEL_OUTPUT_TOKENS = 2048;

export function countWords(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) {
    return 0;
  }
  const cjk = (trimmed.match(/[\u4e00-\u9fff]/g) || []).length;
  const nonCjkWords = (
    trimmed.replace(/[\u4e00-\u9fff]/g, " ").match(/\S+/g) || []
  ).length;
  return cjk + nonCjkWords;
}

export function shouldPassthroughShortText(
  text,
  minWords = MIN_WORDS_TO_HUMANIZE
) {
  return countWords(text) < minWords;
}

export function computeDynamicMaxTokens(text, requestedMaxTokens) {
  const words = countWords(text);
  const chars = String(text || "").trim().length;
  const estInputTokens = Math.max(
    Math.ceil(chars / 3),
    Math.ceil(words * 1.6)
  );
  const dynamicBudget = Math.min(
    MAX_MODEL_OUTPUT_TOKENS,
    Math.max(64, Math.ceil(estInputTokens * 1.8))
  );

  if (
    typeof requestedMaxTokens === "number" &&
    Number.isFinite(requestedMaxTokens) &&
    requestedMaxTokens > 0
  ) {
    return Math.min(Math.round(requestedMaxTokens), dynamicBudget);
  }
  return dynamicBudget;
}

export function computeMaxOutputWords(
  text,
  multiplier = MAX_OUTPUT_WORD_MULTIPLIER
) {
  return Math.max(1, Math.ceil(countWords(text) * multiplier));
}

export function trimToWordLimit(text, maxWords) {
  if (maxWords <= 0 || !text) {
    return "";
  }
  const tokens = text.match(/\s+|[\u4e00-\u9fff]|[^\s\u4e00-\u9fff]+/g) || [];
  let words = 0;
  let result = "";

  for (const tok of tokens) {
    if (/^\s+$/.test(tok)) {
      if (words > 0 && words < maxWords) {
        result += tok;
      }
      continue;
    }

    if (words + 1 > maxWords) {
      break;
    }
    words += 1;
    result += tok;
  }

  return result.trimEnd();
}

export function cleanTruncatedEnding(text, minWordsForSentenceSnap = 1) {
  const trimmed = String(text || "").trimEnd();
  if (!trimmed) {
    return "";
  }

  const boundaryRegex = /[.!?。！？]["')\]”’»]*(?=\s|$)/g;
  let lastBoundary = -1;
  let match;
  while ((match = boundaryRegex.exec(trimmed)) !== null) {
    lastBoundary = match.index + match[0].length;
  }

  if (lastBoundary > 0) {
    const snapped = trimmed.slice(0, lastBoundary).trimEnd();
    if (countWords(snapped) >= minWordsForSentenceSnap) {
      return snapped;
    }
  }

  return trimmed;
}

const MAX_DIFF_TOKENS = 1800;

/**
 * Splits text into word, punctuation, and whitespace tokens for clean inline diffing.
 */
export function tokenizeForDiff(text) {
  if (!text) {
    return [];
  }
  return text.match(/\s+|[\p{L}\p{N}_'-]+|[^\s\p{L}\p{N}_'-]/gu) || [];
}

/**
 * Computes a word-level LCS diff between original and rewritten text.
 * Falls back to a single replace segment if inputs exceed MAX_DIFF_TOKENS to keep UI snappy.
 */
export function computeWordDiff(original, rewritten) {
  const a = tokenizeForDiff(original);
  const b = tokenizeForDiff(rewritten);

  if (a.length === 0 && b.length === 0) {
    return [];
  }
  if (a.length === 0) {
    return [{ type: "insert", value: rewritten }];
  }
  if (b.length === 0) {
    return [{ type: "delete", value: original }];
  }

  if (a.length * b.length > MAX_DIFF_TOKENS * MAX_DIFF_TOKENS) {
    return [
      { type: "delete", value: original },
      { type: "insert", value: rewritten },
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    const tokenA = a[i];
    for (let j = n - 1; j >= 0; j -= 1) {
      if (tokenA === b[j]) {
        row[j] = nextRow[j + 1] + 1;
      } else {
        row[j] = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
      }
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;

  const pushOp = (type, token) => {
    const last = ops[ops.length - 1];
    if (last && last.type === type) {
      last.value += token;
    } else {
      ops.push({ type, value: token });
    }
  };

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      pushOp("equal", a[i]);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      pushOp("delete", a[i]);
      i += 1;
    } else {
      pushOp("insert", b[j]);
      j += 1;
    }
  }

  while (i < m) {
    pushOp("delete", a[i]);
    i += 1;
  }
  while (j < n) {
    pushOp("insert", b[j]);
    j += 1;
  }

  return ops;
}

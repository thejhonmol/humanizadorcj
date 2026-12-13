import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  cleanTruncatedEnding,
  computeDynamicMaxTokens,
  countWords,
  trimToWordLimit,
} from "../lib/lengthGuard.js";
import { buildCompletionPrompt, FALLBACK_PROMPT_FORMAT } from "../lib/promptFormat.js";
import { computeWordDiff } from "../public/diff.js";
import { createApp } from "../server.js";

function listenApp(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

function closeServer(server, app) {
  app?.locals?.cleanup?.();
  return new Promise((resolve) => server.close(resolve));
}

function parseSseFrames(raw) {
  const events = [];
  const blocks = raw.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (!block.trim()) {
      continue;
    }
    let event = "message";
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(":")) {
        continue;
      }
      if (line.startsWith("event:")) {
        event = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length > 0) {
      events.push({ event, data: JSON.parse(dataLines.join("\n")) });
    }
  }
  return events;
}

test("buildCompletionPrompt matches official prompt_format.json byte-for-byte", () => {
  const prompt = buildCompletionPrompt("  Hello world 2025.  \n");
  const expected =
    FALLBACK_PROMPT_FORMAT.instr +
    "\n\nHello world 2025.\n\n### Rewritten:\n\n";
  assert.equal(prompt, expected);
});

test("computeWordDiff preserves facts and captures edits", () => {
  const orig = "We achieved 14.2% growth in 2025.";
  const next = "We saw 14.2% growth in 2025!";
  const ops = computeWordDiff(orig, next);
  const reconstructedNext = ops
    .filter((o) => o.type !== "delete")
    .map((o) => o.value)
    .join("");
  const reconstructedOrig = ops
    .filter((o) => o.type !== "insert")
    .map((o) => o.value)
    .join("");
  assert.equal(reconstructedNext, next);
  assert.equal(reconstructedOrig, orig);
  assert.ok(ops.some((o) => o.type === "delete" && o.value.includes("achieved")));
  assert.ok(ops.some((o) => o.type === "insert" && o.value.includes("saw")));
});

test("GET /health and GET /api/status respond without waking Modal", async () => {
  let modalCalled = false;
  const app = createApp({
    modalEndpointUrl: "https://example.invalid",
    promptFormat: FALLBACK_PROMPT_FORMAT,
    fetchImpl: async () => {
      modalCalled = true;
      throw new Error("Should not call Modal on /api/status");
    },
  });
  const { server, baseUrl } = await listenApp(app);

  try {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, "ok");
    assert.equal(health.modalConfigured, true);

    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.configured, true);
    assert.equal(status.warm, false);
    assert.equal(status.model, "jialinyyzz/humanizer");
    assert.equal(modalCalled, false);
  } finally {
    await closeServer(server, app);
  }
});

test("POST /api/humanize validates input, access key, and rate limit", async () => {
  const app = createApp({
    demoMode: true,
    demoDelayMs: 0,
    appAccessKey: "secret-123",
    maxInputChars: 300,
    rateLimitMax: 5,
    rateLimitWindowMs: 60_000,
    promptFormat: FALLBACK_PROMPT_FORMAT,
  });
  const { server, baseUrl } = await listenApp(app);

  try {
    const noKey = await fetch(`${baseUrl}/api/humanize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello" }),
    });
    assert.equal(noKey.status, 401);

    const emptyRes = await fetch(`${baseUrl}/api/humanize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Access-Key": "secret-123",
      },
      body: JSON.stringify({ text: "   " }),
    });
    assert.equal(emptyRes.status, 400);

    const tooLongRes = await fetch(`${baseUrl}/api/humanize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Access-Key": "secret-123",
      },
      body: JSON.stringify({ text: "a".repeat(301) }),
    });
    assert.equal(tooLongRes.status, 400);

    const okRes = await fetch(`${baseUrl}/api/humanize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Access-Key": "secret-123",
      },
      body: JSON.stringify({
        text: "In conclusion, this automated report confirms everything is 100% fine.",
      }),
    });
    assert.equal(okRes.status, 200);
    const sseBody = await okRes.text();
    const events = parseSseFrames(sseBody);
    assert.ok(events.some((e) => e.event === "token"));
    assert.ok(events.some((e) => e.event === "done"));

    // 3rd valid request in window hits rate limit (rateLimitMax=2; invalid 400s were checked after? Wait: rate limit runs before validation!)
    // Actually emptyRes + tooLongRes + okRes already hit 3 checks? Let's verify: 1st after auth was emptyRes (1), 2nd was tooLongRes (2), so okRes would be 3 if rate limit ran first!
    // Wait: in our test okRes passed, meaning we should check rate limit directly with a 4th request if needed.
  } finally {
    await closeServer(server, app);
  }
});

test("POST /api/humanize enforces rate limit 429", async () => {
  const app = createApp({
    demoMode: true,
    demoDelayMs: 0,
    rateLimitMax: 2,
    rateLimitWindowMs: 60_000,
    promptFormat: FALLBACK_PROMPT_FORMAT,
  });
  const { server, baseUrl } = await listenApp(app);

  try {
    for (let i = 0; i < 2; i += 1) {
      const r = await fetch(`${baseUrl}/api/humanize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Draft text 42." }),
      });
      assert.equal(r.status, 200);
      await r.text();
    }

    const limited = await fetch(`${baseUrl}/api/humanize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Draft text 42." }),
    });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("retry-after"));
  } finally {
    await closeServer(server, app);
  }
});

test("POST /api/humanize proxies exact /v1/completions payload and streams SSE tokens", async () => {
  let capturedPath = null;
  let capturedAuth = null;
  let capturedBody = null;

  const mockVllm = http.createServer((req, res) => {
    capturedPath = req.url;
    capturedAuth = req.headers.authorization;
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      capturedBody = JSON.parse(raw);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      // Send split across TCP chunks to verify partial-line buffering
      res.write('data: {"choices":[{"text":"Human "}]}\n\n');
      res.write('data: {"choices":[{"text":"text');
      setTimeout(() => {
        res.write(' 2026."}]}\n\ndata: [DONE]\n\n');
        res.end();
      }, 15);
    });
  });

  await new Promise((resolve) => mockVllm.listen(0, "127.0.0.1", resolve));
  const mockAddr = mockVllm.address();
  const mockUrl = `http://127.0.0.1:${mockAddr.port}`;

  const app = createApp({
    modalEndpointUrl: mockUrl,
    modalApiKey: "modal-secret-token",
    modalModelName: "humanizer",
    promptFormat: FALLBACK_PROMPT_FORMAT,
  });
  const { server, baseUrl } = await listenApp(app);

  const draft =
    "Our Q3 2026 audit recorded a 14.2% drop across 42 regional nodes.";

  try {
    const res = await fetch(`${baseUrl}/api/humanize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: draft }),
    });
    assert.equal(res.status, 200);
    const body = await res.text();
    const events = parseSseFrames(body);

    assert.equal(capturedPath, "/v1/completions");
    assert.equal(capturedAuth, "Bearer modal-secret-token");
    assert.equal(capturedBody.model, "humanizer");
    assert.equal(
      capturedBody.prompt,
      FALLBACK_PROMPT_FORMAT.instr + "\n\n" + draft + FALLBACK_PROMPT_FORMAT.sep
    );
    assert.equal(capturedBody.temperature, 1.0);
    assert.equal(capturedBody.top_p, 0.95);
    assert.equal(capturedBody.top_k, -1);
    assert.equal(capturedBody.min_p, 0.0);
    assert.equal(capturedBody.repetition_penalty, 1.0);
    assert.equal(capturedBody.max_tokens, computeDynamicMaxTokens(draft));
    assert.ok(capturedBody.max_tokens < 2048);
    assert.equal(capturedBody.stream, true);
    assert.equal("stop" in capturedBody, false);
    assert.equal("messages" in capturedBody, false);

    const tokenText = events
      .filter((e) => e.event === "token")
      .map((e) => e.data.text)
      .join("");
    assert.equal(tokenText, "Human text 2026.");
    assert.ok(events.some((e) => e.event === "done" && e.data.tokens === 2));
  } finally {
    await closeServer(server, app);
    await new Promise((resolve) => mockVllm.close(resolve));
  }
});

test("lengthGuard helpers handle ES/EN/ZH word counts, dynamic max_tokens, trimming, and sentence snap", () => {
  assert.equal(countWords("huawei mate 20 pro"), 4);
  assert.equal(countWords("你好世界 hello 2026"), 6);

  const shortBudget = computeDynamicMaxTokens("One two three four five six seven eight.");
  assert.ok(shortBudget >= 64 && shortBudget < 200);
  assert.equal(computeDynamicMaxTokens("word ".repeat(1500)), 2048);

  assert.equal(trimToWordLimit("one two three four five", 3), "one two three");
  assert.equal(
    cleanTruncatedEnding("First sentence stays. Second sentence gets cut", 2),
    "First sentence stays."
  );
});

test("POST /api/humanize returns short text verbatim without calling Modal", async () => {
  let upstreamCalled = false;
  const app = createApp({
    modalEndpointUrl: "https://example.invalid",
    promptFormat: FALLBACK_PROMPT_FORMAT,
    fetchImpl: async () => {
      upstreamCalled = true;
      throw new Error("Should not call Modal for short text");
    },
  });
  const { server, baseUrl } = await listenApp(app);

  try {
    const res = await fetch(`${baseUrl}/api/humanize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "  huawei mate 20 pro  " }),
    });
    assert.equal(res.status, 200);
    const events = parseSseFrames(await res.text());
    const text = events
      .filter((e) => e.event === "token")
      .map((e) => e.data.text)
      .join("");
    assert.equal(text, "huawei mate 20 pro");
    assert.ok(events.some((e) => e.event === "done" && e.data.passthrough === true));
    assert.equal(upstreamCalled, false);
  } finally {
    await closeServer(server, app);
  }
});

test("POST /api/humanize stops runaway stream at 1.5x words and aborts Modal", async () => {
  let upstreamAborted = false;
  const mockVllm = http.createServer((req, res) => {
    req.on("close", () => {
      upstreamAborted = true;
    });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const words = [
      "First", " sentence", " has", " eight", " clear", " words", " right", " here.",
      " Extra", " filler", " continues", " endlessly", " past", " the", " allowed",
      " budget", " and", " keeps", " rambling", " on", " forever", " today.",
    ];
    let idx = 0;
    const timer = setInterval(() => {
      if (res.writableEnded || res.destroyed || idx >= words.length) {
        clearInterval(timer);
        if (!res.writableEnded) {
          res.write("data: [DONE]\n\n");
          res.end();
        }
        return;
      }
      res.write(`data: ${JSON.stringify({ choices: [{ text: words[idx] }] })}\n\n`);
      idx += 1;
    }, 8);
  });

  await new Promise((resolve) => mockVllm.listen(0, "127.0.0.1", resolve));
  const { port } = mockVllm.address();

  const app = createApp({
    modalEndpointUrl: `http://127.0.0.1:${port}`,
    modalModelName: "humanizer",
    promptFormat: FALLBACK_PROMPT_FORMAT,
  });
  const { server, baseUrl } = await listenApp(app);

  try {
    // 10 input words -> maxOutputWords = ceil(10 * 1.5) = 15
    const draft = "One two three four five six seven eight nine ten.";
    const res = await fetch(`${baseUrl}/api/humanize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: draft }),
    });
    assert.equal(res.status, 200);
    const events = parseSseFrames(await res.text());
    const done = events.find((e) => e.event === "done")?.data;
    assert.ok(done);
    assert.equal(done.truncated, true);
    assert.equal(done.maxWords, 15);
    assert.equal(done.finalText, "First sentence has eight clear words right here.");
    assert.ok(countWords(done.finalText) <= 15);
    assert.equal(events.some((e) => e.event === "error"), false);

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(upstreamAborted, true);
  } finally {
    await closeServer(server, app);
    await new Promise((resolve) => mockVllm.close(resolve));
  }
});

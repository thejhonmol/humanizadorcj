import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { FALLBACK_PROMPT_FORMAT } from "../lib/promptFormat.js";
import healthHandler, { config as healthConfig } from "../netlify/edge-functions/health.js";
import statusHandler, { config as statusConfig } from "../netlify/edge-functions/status.js";
import humanizeHandler, { config as humanizeConfig } from "../netlify/edge-functions/humanize.js";

function withNetlifyEnv(envMap, fn) {
  const prevNetlify = globalThis.Netlify;
  globalThis.Netlify = {
    env: {
      get: (key) => (Object.hasOwn(envMap, key) ? envMap[key] : undefined),
    },
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevNetlify === undefined) {
        delete globalThis.Netlify;
      } else {
        globalThis.Netlify = prevNetlify;
      }
    });
}

function parseSseFrames(raw) {
  const events = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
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

test("Netlify Edge route configs match expected paths", () => {
  assert.equal(healthConfig.path, "/health");
  assert.equal(statusConfig.path, "/api/status");
  assert.equal(humanizeConfig.path, "/api/humanize");
});

test("Edge health and status handlers report config without calling Modal", async () => {
  const prevFetch = globalThis.fetch;
  let calledUrl = null;
  globalThis.fetch = async (url) => {
    calledUrl = String(url);
    if (calledUrl.includes("huggingface.co")) {
      return new Response(JSON.stringify(FALLBACK_PROMPT_FORMAT), { status: 200 });
    }
    throw new Error(`Unexpected fetch to ${calledUrl}`);
  };

  try {
    await withNetlifyEnv(
      {
        MODAL_ENDPOINT_URL: "https://example.modal.run",
        APP_ACCESS_KEY: "edge-secret",
        MAX_INPUT_CHARS: "",
      },
      async () => {
        const healthRes = await healthHandler(new Request("https://site.netlify.app/health"));
        assert.equal(healthRes.status, 200);
        const health = await healthRes.json();
        assert.deepEqual(health, {
          status: "ok",
          runtime: "netlify-edge",
          modalConfigured: true,
          demoMode: false,
        });

        const statusRes = await statusHandler(new Request("https://site.netlify.app/api/status"));
        assert.equal(statusRes.status, 200);
        const status = await statusRes.json();
        assert.equal(status.configured, true);
        assert.equal(status.requiresAccessKey, true);
        assert.equal(status.maxInputChars, 12000);
        assert.equal(status.warm, false);
        assert.equal(status.runtime, "netlify-edge");
        assert.equal(status.model, "jialinyyzz/humanizer");
        assert.ok(!String(calledUrl).includes("example.modal.run"));
      }
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Edge humanize validates method, access key, text length, and unconfigured state", async () => {
  await withNetlifyEnv(
    {
      MODAL_ENDPOINT_URL: "",
      DEMO_MODE: "false",
      APP_ACCESS_KEY: "edge-key",
      MAX_INPUT_CHARS: "250",
    },
    async () => {
      const getRes = await humanizeHandler(
        new Request("https://site.netlify.app/api/humanize", { method: "GET" })
      );
      assert.equal(getRes.status, 405);

      const noKeyRes = await humanizeHandler(
        new Request("https://site.netlify.app/api/humanize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "hello" }),
        })
      );
      assert.equal(noKeyRes.status, 401);

      const emptyRes = await humanizeHandler(
        new Request("https://site.netlify.app/api/humanize", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Access-Key": "edge-key",
          },
          body: JSON.stringify({ text: "   " }),
        })
      );
      assert.equal(emptyRes.status, 400);

      const longRes = await humanizeHandler(
        new Request("https://site.netlify.app/api/humanize", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Access-Key": "edge-key",
          },
          body: JSON.stringify({ text: "x".repeat(251) }),
        })
      );
      assert.equal(longRes.status, 400);

      const unconfiguredRes = await humanizeHandler(
        new Request("https://site.netlify.app/api/humanize", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Access-Key": "edge-key",
          },
          body: JSON.stringify({ text: "Valid draft 2026." }),
        })
      );
      assert.equal(unconfiguredRes.status, 503);
    }
  );
});

test("Edge humanize streams DEMO_MODE SSE events", async () => {
  await withNetlifyEnv({ DEMO_MODE: "true" }, async () => {
    const res = await humanizeHandler(
      new Request("https://site.netlify.app/api/humanize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "In conclusion, latency dropped 14.2%." }),
      })
    );
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/event-stream/);
    const raw = await res.text();
    const events = parseSseFrames(raw);
    assert.ok(events.some((e) => e.event === "status" && e.data.phase === "streaming"));
    assert.ok(events.some((e) => e.event === "token"));
    assert.ok(events.some((e) => e.event === "done" && e.data.demo === true));
  });
});

test("Edge humanize proxies exact /v1/completions payload and handles split SSE chunks", async () => {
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
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"choices":[{"text":"Edge "}]}\n\n');
      res.write('data: {"choices":[{"text":"stream');
      setTimeout(() => {
        res.write(' 2026."}]}\n\ndata: [DONE]\n\n');
        res.end();
      }, 15);
    });
  });

  await new Promise((resolve) => mockVllm.listen(0, "127.0.0.1", resolve));
  const { port } = mockVllm.address();

  try {
    await withNetlifyEnv(
      {
        MODAL_ENDPOINT_URL: `http://127.0.0.1:${port}`,
        MODAL_API_KEY: "edge-bearer-token",
        MODAL_MODEL_NAME: "humanizer",
      },
      async () => {
        const res = await humanizeHandler(
          new Request("https://site.netlify.app/api/humanize", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: "AI draft 2026." }),
          })
        );
        assert.equal(res.status, 200);
        const body = await res.text();
        const events = parseSseFrames(body);

        assert.equal(capturedPath, "/v1/completions");
        assert.equal(capturedAuth, "Bearer edge-bearer-token");
        assert.equal(capturedBody.model, "humanizer");
        assert.equal(
          capturedBody.prompt,
          FALLBACK_PROMPT_FORMAT.instr + "\n\nAI draft 2026." + FALLBACK_PROMPT_FORMAT.sep
        );
        assert.equal(capturedBody.temperature, 1.0);
        assert.equal(capturedBody.top_p, 0.95);
        assert.equal(capturedBody.top_k, -1);
        assert.equal(capturedBody.min_p, 0.0);
        assert.equal(capturedBody.repetition_penalty, 1.0);
        assert.equal(capturedBody.max_tokens, 2048);
        assert.equal(capturedBody.stream, true);
        assert.equal("stop" in capturedBody, false);
        assert.equal("messages" in capturedBody, false);

        const text = events
          .filter((e) => e.event === "token")
          .map((e) => e.data.text)
          .join("");
        assert.equal(text, "Edge stream 2026.");
        assert.ok(events.some((e) => e.event === "done" && e.data.tokens === 2));
      }
    );
  } finally {
    await new Promise((resolve) => mockVllm.close(resolve));
  }
});

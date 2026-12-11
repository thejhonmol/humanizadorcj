import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFile } from "../lib/env.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const ZIP_PATH = path.join(ROOT, "botkeep-deploy.zip");
const API_BASE = "https://api.botkeep.cloud";
const WORKLOAD_NAME = "humanizer-cj";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isCapacityMessage(msg = "") {
  const lower = String(msg).toLowerCase();
  return (
    lower.includes("capacity") ||
    lower.includes("fewer resources") ||
    lower.includes("unavailable") ||
    lower.includes("no server")
  );
}

function extractMessage(body, status) {
  if (!body) {
    return `HTTP ${status}`;
  }
  if (typeof body === "string") {
    return body;
  }
  if (typeof body.detail === "string") {
    return body.detail;
  }
  if (Array.isArray(body.detail)) {
    return JSON.stringify(body.detail);
  }
  if (typeof body.message === "string") {
    return body.message;
  }
  return JSON.stringify(body);
}

async function apiRequest(apiKey, method, apiPath, body) {
  const url = `${API_BASE}${apiPath}`;
  const isWrite = method !== "GET" && method !== "HEAD";

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    };
    if (isWrite) {
      headers["Idempotency-Key"] = crypto.randomUUID();
    }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (res.status === 429 && attempt < 2) {
      const retryAfter = Number(res.headers.get("retry-after")) || 3;
      console.log(`[botkeep] 429 rate limited, waiting ${retryAfter}s...`);
      await sleep(retryAfter * 1000);
      continue;
    }

    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    if (!res.ok) {
      const err = new Error(extractMessage(parsed, res.status));
      err.status = res.status;
      err.body = parsed;
      throw err;
    }

    return parsed;
  }
}

async function pollOperation(apiKey, operationId, label) {
  if (!operationId) {
    return null;
  }
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const op = await apiRequest(
      apiKey,
      "GET",
      `/api/v1/developer/operations/${operationId}`
    );
    const status = String(
      op?.status ?? op?.state ?? op?.operation?.status ?? ""
    ).toLowerCase();

    if (
      status === "completed" ||
      status === "succeeded" ||
      status === "success" ||
      status === "done"
    ) {
      console.log(`[botkeep] ${label} completed.`);
      return op;
    }
    if (status === "failed" || status === "error" || status === "canceled") {
      throw new Error(
        `${label} failed: ${extractMessage(op, 500)}`
      );
    }

    await sleep(3000);
  }
  throw new Error(`${label} timed out waiting for operation ${operationId}`);
}

async function findWorkloadByName(apiKey, name) {
  const list = await apiRequest(apiKey, "GET", "/api/v1/developer/workloads");
  const items = Array.isArray(list?.data) ? list.data : [];
  return items.find((w) => w?.name === name) || null;
}

function extractDomainUrl(domainInfo, networkInfo) {
  const candidates = [
    domainInfo?.url,
    domainInfo?.domain,
    domainInfo?.customDomain,
    domainInfo?.aliasUrl,
    domainInfo?.defaultDomain,
    networkInfo?.url,
    networkInfo?.domain,
    networkInfo?.publicUrl,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) {
      const val = c.trim();
      return val.startsWith("http") ? val : `https://${val}`;
    }
  }
  if (typeof domainInfo?.alias === "string" && domainInfo.alias.trim()) {
    return `https://${domainInfo.alias.trim()}.botkeep.cloud`;
  }
  return null;
}

async function main() {
  loadEnvFile(path.join(ROOT, ".env"));

  const apiKey = (process.env.BOTKEEP_API_KEY || "").trim();
  const modalEndpointUrl = (process.env.MODAL_ENDPOINT_URL || "").trim();
  const modalModelName = (process.env.MODAL_MODEL_NAME || "humanizer").trim();

  if (!apiKey) {
    console.error("[botkeep] Missing BOTKEEP_API_KEY in .env or environment.");
    process.exit(1);
  }
  if (!modalEndpointUrl) {
    console.error("[botkeep] Missing MODAL_ENDPOINT_URL in .env or environment.");
    process.exit(1);
  }

  if (!fs.existsSync(ZIP_PATH)) {
    console.log("[botkeep] botkeep-deploy.zip missing, building...");
    execFileSync("node", [path.join(ROOT, "scripts", "pack-botkeep.mjs")], {
      stdio: "inherit",
    });
  }

  const archiveBase64 = fs.readFileSync(ZIP_PATH).toString("base64");

  const capabilities = await apiRequest(
    apiKey,
    "GET",
    "/api/v1/developer/capabilities"
  );
  console.log(
    `[botkeep] Capabilities: provisioning=${capabilities?.provisioning}, plan=${capabilities?.freeHosting?.planName}`
  );
  if (capabilities?.creationMessage) {
    console.log(`[botkeep] Creation notice: ${capabilities.creationMessage}`);
  }

  let workload = await findWorkloadByName(apiKey, WORKLOAD_NAME);

  if (!workload) {
    const resourceProfiles = [
      { memoryLimitMb: 256, cpuLimitPercent: 50, storageLimitMb: 256 },
      { memoryLimitMb: 128, cpuLimitPercent: 25, storageLimitMb: 128 },
    ];

    let created = null;
    for (let i = 0; i < resourceProfiles.length; i += 1) {
      const resources = resourceProfiles[i];
      console.log(
        `[botkeep] Creating workload '${WORKLOAD_NAME}' (${resources.memoryLimitMb}MB RAM, ${resources.cpuLimitPercent}% CPU, ${resources.storageLimitMb}MB disk)...`
      );
      try {
        created = await apiRequest(
          apiKey,
          "POST",
          "/api/v1/developer/workloads",
          {
            name: WORKLOAD_NAME,
            platform: "general",
            runtime: "nodejs",
            runtimeVersion: "24",
            sourceType: "zip",
            archiveName: "botkeep-deploy.zip",
            archiveBase64,
            branch: "main",
            startCommand: "npm start",
            resources,
            tokenProvided: false,
            token: "",
          }
        );
        break;
      } catch (err) {
        console.error(
          `[botkeep] Create attempt ${i + 1} failed (${err.status || "ERR"}): ${err.message}`
        );
        if (err.status === 422) {
          console.error("[botkeep] Validation error:", JSON.stringify(err.body));
          process.exit(1);
        }
        if (err.status === 403) {
          console.error("[botkeep] Missing required scope or access denied.");
          process.exit(1);
        }
        if (isCapacityMessage(err.message)) {
          if (i === resourceProfiles.length - 1) {
            console.error(
              `[botkeep] Deployment blocked by BotKeep Cloud capacity: ${err.message}`
            );
            process.exit(2);
          }
          continue;
        }
        throw err;
      }
    }

    const opId = created?.operation?.id || created?.operationId || created?.id;
    if (created?.operation?.id || created?.operationId) {
      await pollOperation(apiKey, opId, "Workload creation");
    }

    workload =
      created?.workload ||
      (created?.workloadId ? { id: created.workloadId } : null) ||
      (await findWorkloadByName(apiKey, WORKLOAD_NAME));

    if (!workload?.id) {
      throw new Error(
        `Workload created response did not yield an id: ${JSON.stringify(created)}`
      );
    }
  } else {
    console.log(`[botkeep] Found existing workload ${workload.id} (${WORKLOAD_NAME})`);
  }

  const workloadId = workload.id;

  // Read existing environment variables if permitted so updates match existing ids
  let existingEnv = [];
  try {
    const envRes = await apiRequest(
      apiKey,
      "GET",
      `/api/v1/developer/workloads/${workloadId}/environment`
    );
    existingEnv = Array.isArray(envRes?.data)
      ? envRes.data
      : Array.isArray(envRes?.variables)
      ? envRes.variables
      : Array.isArray(envRes)
      ? envRes
      : [];
  } catch (err) {
    console.warn(`[botkeep] Could not read existing env (${err.message}); writing directly.`);
  }

  const envVars = [
    { key: "MODAL_ENDPOINT_URL", value: modalEndpointUrl, isSecret: false },
    { key: "MODAL_MODEL_NAME", value: modalModelName, isSecret: false },
  ];

  for (const item of envVars) {
    const found = existingEnv.find((e) => e?.key === item.key);
    const payload = found?.id ? { id: found.id, ...item } : item;
    await apiRequest(
      apiKey,
      "PUT",
      `/api/v1/developer/workloads/${workloadId}/environment`,
      payload
    );
    console.log(`[botkeep] Set env ${item.key}`);
  }

  // Enable public domain
  await apiRequest(
    apiKey,
    "PUT",
    `/api/v1/developer/workloads/${workloadId}/domain`,
    { enabled: true }
  );
  const domainInfo = await apiRequest(
    apiKey,
    "GET",
    `/api/v1/developer/workloads/${workloadId}/domain`
  ).catch(() => null);
  const networkInfo = await apiRequest(
    apiKey,
    "GET",
    `/api/v1/developer/workloads/${workloadId}/network`
  ).catch(() => null);

  // Start or restart workload
  const detail = await apiRequest(
    apiKey,
    "GET",
    `/api/v1/developer/workloads/${workloadId}`
  ).catch(() => workload);
  const currentState = String(detail?.status || detail?.state || "").toLowerCase();
  const action =
    currentState === "running" || currentState === "online" ? "restart" : "start";

  const actionRes = await apiRequest(
    apiKey,
    "POST",
    `/api/v1/developer/workloads/${workloadId}/actions`,
    { action }
  );
  if (actionRes?.operation?.id || actionRes?.operationId) {
    await pollOperation(
      apiKey,
      actionRes.operation?.id || actionRes.operationId,
      `Workload ${action}`
    );
  }

  await sleep(4000);
  const logs = await apiRequest(
    apiKey,
    "GET",
    `/api/v1/developer/workloads/${workloadId}/logs?lines=80`
  ).catch((e) => ({ error: e.message }));
  console.log("[botkeep] Recent logs:", JSON.stringify(logs, null, 2));

  const publicUrl = extractDomainUrl(domainInfo, networkInfo);
  console.log("[botkeep] Domain info:", JSON.stringify({ domainInfo, networkInfo }));

  if (publicUrl) {
    console.log(`[botkeep] Probing ${publicUrl}/health ...`);
    const healthRes = await fetch(`${publicUrl}/health`);
    console.log(`[botkeep] /health => ${healthRes.status}`, await healthRes.text());
    const statusRes = await fetch(`${publicUrl}/api/status`);
    console.log(`[botkeep] /api/status => ${statusRes.status}`, await statusRes.text());
    console.log(`[botkeep] LIVE URL: ${publicUrl}`);
  } else {
    console.log("[botkeep] Public URL not yet present in domain/network response.");
  }
}

main().catch((err) => {
  console.error("[botkeep] Fatal error:", err.message);
  process.exit(1);
});

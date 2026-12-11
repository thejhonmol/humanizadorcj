import {
  jsonResponse,
  loadPromptFormat,
  readEdgeConfig,
} from "./lib/shared.js";

export default async function handler() {
  const cfg = readEdgeConfig();
  const promptState = await loadPromptFormat();

  return jsonResponse({
    configured: Boolean(cfg.modalEndpointUrl),
    demoMode: cfg.demoMode,
    requiresAccessKey: Boolean(cfg.appAccessKey),
    model: "jialinyyzz/humanizer",
    maxInputChars: cfg.maxInputChars,
    warm: false,
    warmSecondsRemaining: 0,
    promptSource: promptState.source,
    runtime: "netlify-edge",
  });
}

export const config = {
  path: "/api/status",
};

import { jsonResponse, readEdgeConfig } from "./lib/shared.js";

export default async function handler() {
  const cfg = readEdgeConfig();
  return jsonResponse({
    status: "ok",
    runtime: "netlify-edge",
    modalConfigured: Boolean(cfg.modalEndpointUrl),
    demoMode: cfg.demoMode,
  });
}

export const config = {
  path: "/health",
};

export interface WahaSessionRecord {
  id?: string;
  name?: string;
  instanceName?: string;
  status?: string;
  battery?: number;
}

export function extractWahaSessions(response: unknown): WahaSessionRecord[] | null {
  let payload = response;
  for (let depth = 0; depth < 4; depth += 1) {
    if (Array.isArray(payload)) {
      return payload.filter((item): item is WahaSessionRecord => Boolean(item) && typeof item === "object");
    }
    if (!payload || typeof payload !== "object" || !("data" in payload)) return null;
    payload = payload.data;
  }
  return Array.isArray(payload)
    ? payload.filter((item): item is WahaSessionRecord => Boolean(item) && typeof item === "object")
    : null;
}

export function normalizeWahaStatus(status: unknown): string {
  const normalized = typeof status === "string" ? status.trim().toUpperCase() : "";
  return normalized === "WORKING" ? "working" : normalized ? normalized.toLowerCase() : "offline";
}

import * as DateTime from "effect/DateTime";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const THREAD_REQUIRED_DATE_KEYS = ["createdAt", "updatedAt"] as const;
const THREAD_OPTIONAL_DATE_KEYS = [
  "latestRunRequestedAt",
  "latestRunStartedAt",
  "latestRunCompletedAt",
  "activityRunStartedAt",
  "latestUserMessageAt",
  "latestUserAuthoredMessageAt",
  "archivedAt",
  "settledAt",
  "unsettledAt",
  "snoozedUntil",
  "snoozedAt",
  "pinnedAt",
  "autoSettleDisabledAt",
  "activeOrderAt",
  "lastVisitedAt",
  "deletedAt",
] as const;

function reviveUtc(value: unknown): DateTime.Utc | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : DateTime.makeUnsafe(ms);
}

/** Revives a parsed stored thread row's ISO timestamps into `DateTime.Utc`, in place. */
export function reviveThreadRow(row: unknown): boolean {
  if (!isRecord(row) || typeof row.id !== "string" || typeof row.projectId !== "string") {
    return false;
  }
  for (const key of THREAD_REQUIRED_DATE_KEYS) {
    const dt = reviveUtc(row[key]);
    if (dt === null) return false;
    row[key] = dt;
  }
  for (const key of THREAD_OPTIONAL_DATE_KEYS) {
    const value = row[key];
    if (value === undefined || value === null) continue;
    const dt = reviveUtc(value);
    if (dt === null) return false;
    row[key] = dt;
  }
  if (isRecord(row.pendingRuntimeRequest)) {
    const dt = reviveUtc(row.pendingRuntimeRequest.createdAt);
    if (dt === null) return false;
    row.pendingRuntimeRequest.createdAt = dt;
  } else if (row.pendingRuntimeRequest !== null) {
    return false;
  }
  if (isRecord(row.latestVisibleMessage)) {
    const dt = reviveUtc(row.latestVisibleMessage.updatedAt);
    if (dt === null) return false;
    row.latestVisibleMessage.updatedAt = dt;
  } else if (row.latestVisibleMessage !== null) {
    return false;
  }
  if (isRecord(row.titleRegeneration)) {
    const dt = reviveUtc(row.titleRegeneration.startedAt);
    if (dt === null) return false;
    row.titleRegeneration.startedAt = dt;
  }
  if (isRecord(row.lastTitleRegeneration)) {
    const dt = reviveUtc(row.lastTitleRegeneration.completedAt);
    if (dt === null) return false;
    row.lastTitleRegeneration.completedAt = dt;
  }
  if (row.pendingBackgroundTasks === undefined) row.pendingBackgroundTasks = [];
  if (row.providerInstanceHistory === undefined) row.providerInstanceHistory = [];
  return true;
}

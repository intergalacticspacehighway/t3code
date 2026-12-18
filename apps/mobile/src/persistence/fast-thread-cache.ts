import type {
  EnvironmentId,
  OrchestrationV2ThreadDetailSnapshot,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from "@t3tools/contracts";
import { restoreLocalVisibleTurnItems } from "@t3tools/shared/orchestrationV2BoundedSnapshot";
import * as DateTime from "effect/DateTime";
import type { SQLiteDatabase } from "expo-sqlite";

const DATABASE_NAME = "t3code-client.db";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function reviveUtc(value: unknown): DateTime.Utc | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : DateTime.makeUnsafe(ms);
}

function reviveRequiredKeys(obj: Record<string, unknown>, keys: ReadonlyArray<string>): boolean {
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const dt = reviveUtc(obj[key]);
    if (dt === null) return false;
    obj[key] = dt;
  }
  return true;
}

function reviveOptionalKeys(obj: Record<string, unknown>, keys: ReadonlyArray<string>): boolean {
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const val = obj[key];
    if (val === undefined || val === null) continue;
    const dt = reviveUtc(val);
    if (dt === null) return false;
    obj[key] = dt;
  }
  return true;
}

const THREAD_REQUIRED_DATES = ["createdAt", "updatedAt"] as const;
const THREAD_OPTIONAL_DATES = [
  "archivedAt",
  "settledAt",
  "unsettledAt",
  "snoozedUntil",
  "snoozedAt",
  "lastSnoozeWakeAt",
  "pinnedAt",
  "autoSettleDisabledAt",
  "activeOrderAt",
  "lastVisitedAt",
  "deletedAt",
] as const;
const TURN_ITEM_REQUIRED_DATES = ["updatedAt"] as const;
const TURN_ITEM_OPTIONAL_DATES = ["startedAt", "completedAt", "createdAt"] as const;
const RUN_REQUIRED_DATES = ["requestedAt"] as const;
const RUN_OPTIONAL_DATES = ["startedAt", "completedAt", "workStartedAt"] as const;
const START_END_DATES = ["startedAt", "completedAt"] as const;
const CREATED_UPDATED_DATES = ["createdAt", "updatedAt"] as const;

function reviveTurnItem(item: unknown): boolean {
  if (!isRecord(item) || typeof item.id !== "string" || typeof item.type !== "string") return false;
  if (item.type === "system_notice" && typeof item.message !== "string") return false;
  if (!reviveRequiredKeys(item, TURN_ITEM_REQUIRED_DATES)) return false;
  if (!reviveOptionalKeys(item, TURN_ITEM_OPTIONAL_DATES)) return false;
  return true;
}

/**
 * Fast-path decoder for locally written thread cache records (compact v6/v8 or full):
 * revives ISO timestamps into `DateTime.Utc` directly without running full Effect Schema
 * AST validation on Hermes. Returns `null` on any unexpected shape so callers fall back to
 * `decodeStoredThreadSnapshot`.
 */
function fastDecodeParsedThread(
  raw: string,
  expectedEnvironmentId: EnvironmentId,
  expectedThreadId: ThreadId,
): {
  readonly snapshot: Record<string, unknown>;
  readonly projection: OrchestrationV2ThreadProjection;
} | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (parsed.environmentId !== expectedEnvironmentId || parsed.threadId !== expectedThreadId) {
      return null;
    }
    const schemaVersion = parsed.schemaVersion;
    const isCompact = schemaVersion === 6 || schemaVersion === 8;
    if (!isCompact && schemaVersion !== 7) {
      return null;
    }
    const snapshot = parsed.snapshot;
    if (!isRecord(snapshot) || !isRecord(snapshot.projection)) return null;
    if (isCompact) {
      if (
        typeof snapshot.turnItemsOmitLocalVisible !== "boolean" ||
        !Number.isInteger(snapshot.turnItemCount) ||
        !Number.isInteger(snapshot.visibleTurnItemCount)
      ) {
        return null;
      }
    } else if ("turnItemsOmitLocalVisible" in snapshot) {
      return null;
    }
    const proj = snapshot.projection;
    if (
      !isRecord(proj.thread) ||
      proj.thread.id !== expectedThreadId ||
      !Array.isArray(proj.visibleTurnItems) ||
      !Array.isArray(proj.turnItems) ||
      !Array.isArray(proj.messages) ||
      !Array.isArray(proj.runs) ||
      !Array.isArray(proj.attempts) ||
      !Array.isArray(proj.nodes)
    ) {
      return null;
    }
    if (!reviveRequiredKeys(proj.thread, THREAD_REQUIRED_DATES)) return null;
    if (!reviveOptionalKeys(proj.thread, THREAD_OPTIONAL_DATES)) return null;
    if (proj.updatedAt !== undefined) {
      const dt = reviveUtc(proj.updatedAt);
      if (dt === null) return null;
      proj.updatedAt = dt;
    }
    if (isRecord(proj.thread.titleRegeneration)) {
      if (!reviveRequiredKeys(proj.thread.titleRegeneration, ["startedAt"])) return null;
    }
    if (isRecord(proj.thread.lastTitleRegeneration)) {
      if (!reviveRequiredKeys(proj.thread.lastTitleRegeneration, ["completedAt"])) return null;
    }
    for (let i = 0; i < proj.visibleTurnItems.length; i++) {
      const row = proj.visibleTurnItems[i];
      if (!isRecord(row) || !reviveTurnItem(row.item)) return null;
    }
    for (let i = 0; i < proj.turnItems.length; i++) {
      if (!reviveTurnItem(proj.turnItems[i])) return null;
    }
    for (let i = 0; i < proj.messages.length; i++) {
      const msg = proj.messages[i];
      if (!isRecord(msg) || !reviveRequiredKeys(msg, CREATED_UPDATED_DATES)) return null;
    }
    for (let i = 0; i < proj.runs.length; i++) {
      const run = proj.runs[i];
      if (!isRecord(run)) return null;
      if (!reviveRequiredKeys(run, RUN_REQUIRED_DATES)) return null;
      if (!reviveOptionalKeys(run, RUN_OPTIONAL_DATES)) return null;
    }
    for (let i = 0; i < proj.attempts.length; i++) {
      const attempt = proj.attempts[i];
      if (!isRecord(attempt) || !reviveOptionalKeys(attempt, START_END_DATES)) return null;
    }
    for (let i = 0; i < proj.nodes.length; i++) {
      const node = proj.nodes[i];
      if (!isRecord(node) || !reviveOptionalKeys(node, START_END_DATES)) return null;
    }
    if (Array.isArray(proj.providerSessions)) {
      for (let i = 0; i < proj.providerSessions.length; i++) {
        const s = proj.providerSessions[i];
        if (!isRecord(s)) return null;
        if (!reviveRequiredKeys(s, CREATED_UPDATED_DATES)) return null;
        if (!reviveOptionalKeys(s, ["detachedAt"])) return null;
      }
    }
    if (Array.isArray(proj.runtimeRequests)) {
      for (let i = 0; i < proj.runtimeRequests.length; i++) {
        const req = proj.runtimeRequests[i];
        if (!isRecord(req)) return null;
        if (!reviveRequiredKeys(req, ["createdAt"])) return null;
        if (!reviveOptionalKeys(req, ["resolvedAt"])) return null;
      }
    }
    if (Array.isArray(proj.queueItems)) {
      for (let i = 0; i < proj.queueItems.length; i++) {
        const q = proj.queueItems[i];
        if (!isRecord(q)) return null;
        if (!reviveRequiredKeys(q, CREATED_UPDATED_DATES)) return null;
        if (!reviveOptionalKeys(q, ["consumedAt"])) return null;
      }
    }
    if (Array.isArray(proj.checkpoints)) {
      for (let i = 0; i < proj.checkpoints.length; i++) {
        const cp = proj.checkpoints[i];
        if (!isRecord(cp) || !reviveRequiredKeys(cp, ["capturedAt"])) return null;
      }
    }

    let projection = proj as unknown as OrchestrationV2ThreadProjection;
    if (isCompact) {
      const threadId = projection.thread.id;
      let previousPosition = -1;
      const visibleIds = new Set<string>();
      for (let i = 0; i < projection.visibleTurnItems.length; i++) {
        const row = projection.visibleTurnItems[i]!;
        const identity = `${row.sourceThreadId}\u0000${row.sourceItemId}`;
        const validRow =
          row.sourceItemId === row.item.id &&
          (row.sourceThreadId === row.item.threadId ||
            (row.item.type === "fork" &&
              row.item.source.type === "run" &&
              row.sourceThreadId === row.item.source.threadId)) &&
          (row.visibility !== "local" || row.sourceThreadId === threadId) &&
          (row.visibility !== "inherited" || row.sourceThreadId !== threadId) &&
          row.position > previousPosition &&
          !visibleIds.has(identity);
        if (!validRow) return null;
        previousPosition = row.position;
        visibleIds.add(identity);
      }
      const restored =
        snapshot.turnItemsOmitLocalVisible === true
          ? restoreLocalVisibleTurnItems(projection)
          : projection;
      const itemIds = new Set<string>();
      for (let i = 0; i < restored.turnItems.length; i++) {
        const item = restored.turnItems[i]!;
        if (item.threadId !== threadId || itemIds.has(item.id)) return null;
        itemIds.add(item.id);
      }
      if (
        restored.turnItems.length !== snapshot.turnItemCount ||
        projection.visibleTurnItems.length !== snapshot.visibleTurnItemCount
      ) {
        return null;
      }
      for (let i = 0; i < projection.visibleTurnItems.length; i++) {
        const row = projection.visibleTurnItems[i]!;
        if (row.sourceThreadId === threadId && !itemIds.has(row.sourceItemId)) return null;
      }
      projection = restored;
    }
    return { snapshot, projection };
  } catch {
    return null;
  }
}

export function tryFastDecodeStoredThreadProjection(
  raw: string,
  expectedEnvironmentId: EnvironmentId,
  expectedThreadId: ThreadId,
): OrchestrationV2ThreadProjection | null {
  return fastDecodeParsedThread(raw, expectedEnvironmentId, expectedThreadId)?.projection ?? null;
}

/**
 * Fast-path decoder returning the full `OrchestrationV2ThreadDetailSnapshot` for
 * `MobileEnvironmentCache.loadThread`, avoiding ~100 ms of Effect Schema AST decoding on Hermes.
 */
export function tryFastDecodeStoredThreadSnapshot(
  raw: string,
  expectedEnvironmentId: EnvironmentId,
  expectedThreadId: ThreadId,
): OrchestrationV2ThreadDetailSnapshot | null {
  const decoded = fastDecodeParsedThread(raw, expectedEnvironmentId, expectedThreadId);
  if (decoded === null) return null;
  const {
    turnItemsOmitLocalVisible: _omit,
    turnItemCount: _tic,
    visibleTurnItemCount: _vtic,
    ...rest
  } = decoded.snapshot;
  return {
    ...rest,
    projection: decoded.projection,
  } as unknown as OrchestrationV2ThreadDetailSnapshot;
}

let syncDb: SQLiteDatabase | null = null;
const fastOpeningSnapshots = new Map<string, OrchestrationV2ThreadDetailSnapshot>();

function threadCacheKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}\u0000${threadId}`;
}

/**
 * Synchronously reads and fast-decodes a cached thread snapshot from SQLite on tap so
 * `ThreadTimelineFeed` renders cached messages on its very first commit without waiting
 * for the async Effect fiber to schedule `loadThread`. The same decoded snapshot instance
 * is handed to `MobileEnvironmentCache.loadThread` via `takeFastOpeningThreadSnapshot`,
 * avoiding a duplicate SQLite read/parse and preserving item object identity for `buildThreadFeed`.
 */
export function seedFastOpeningThreadSync(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): OrchestrationV2ThreadProjection | null {
  if (typeof process !== "undefined" && process.env?.VITEST) return null;
  const key = threadCacheKey(environmentId, threadId);
  const existing = fastOpeningSnapshots.get(key);
  if (existing !== undefined) return existing.projection;
  try {
    if (syncDb === null) {
      const SQLite = require("expo-sqlite") as typeof import("expo-sqlite");
      if (typeof SQLite.openDatabaseSync !== "function") return null;
      syncDb = SQLite.openDatabaseSync(DATABASE_NAME);
    }
    const row = syncDb.getFirstSync<{ readonly payload: string }>(
      "SELECT payload FROM client_cache WHERE environment_id = ? AND kind = 'thread' AND cache_key = ?",
      environmentId,
      threadId,
    );
    if (!row?.payload) return null;
    const snapshot = tryFastDecodeStoredThreadSnapshot(row.payload, environmentId, threadId);
    if (snapshot === null) return null;
    if (fastOpeningSnapshots.size >= 4) {
      fastOpeningSnapshots.delete(fastOpeningSnapshots.keys().next().value!);
    }
    fastOpeningSnapshots.set(key, snapshot);
    return snapshot.projection;
  } catch {
    return null;
  }
}

export function getFastOpeningThread(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): OrchestrationV2ThreadProjection | null {
  return fastOpeningSnapshots.get(threadCacheKey(environmentId, threadId))?.projection ?? null;
}

export function getFastOpeningThreadHasMoreHistory(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): boolean {
  return fastOpeningSnapshots.get(threadCacheKey(environmentId, threadId))?.hasMoreHistory === true;
}

export function takeFastOpeningThreadSnapshot(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): OrchestrationV2ThreadDetailSnapshot | null {
  if (typeof process !== "undefined" && process.env?.VITEST) return null;
  const key = threadCacheKey(environmentId, threadId);
  const snapshot = fastOpeningSnapshots.get(key) ?? null;
  if (snapshot !== null) {
    fastOpeningSnapshots.delete(key);
  }
  return snapshot;
}

export function clearFastOpeningThread(environmentId: EnvironmentId, threadId: ThreadId): void {
  fastOpeningSnapshots.delete(threadCacheKey(environmentId, threadId));
}

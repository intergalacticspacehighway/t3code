import type {
  EnvironmentId,
  OrchestrationV2ThreadDetailSnapshot,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from "@t3tools/contracts";
import { decodeStoredThreadSnapshot } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { SQLiteDatabase } from "expo-sqlite";

const DATABASE_NAME = "t3code-client.db";

/**
 * Decodes a cached thread record with the same schema and compact-cache checks as
 * `MobileEnvironmentCache.loadThread`, synchronously, so a tap can seed the first commit.
 */
function decodeCachedThreadSnapshot(
  raw: string,
  expectedEnvironmentId: EnvironmentId,
  expectedThreadId: ThreadId,
): OrchestrationV2ThreadDetailSnapshot | null {
  const stored = Effect.runSync(Effect.option(decodeStoredThreadSnapshot(raw)));
  return Option.isSome(stored) &&
    stored.value.environmentId === expectedEnvironmentId &&
    stored.value.threadId === expectedThreadId
    ? stored.value.snapshot
    : null;
}

let syncDb: SQLiteDatabase | null = null;
const fastOpeningSnapshots = new Map<string, OrchestrationV2ThreadDetailSnapshot>();

function threadCacheKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}\u0000${threadId}`;
}

/**
 * Reads and decodes a cached thread on tap, so the thread's first commit shows cached messages.
 * `MobileEnvironmentCache.loadThread` takes the same snapshot via `takeFastOpeningThreadSnapshot`.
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
    const snapshot = decodeCachedThreadSnapshot(row.payload, environmentId, threadId);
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

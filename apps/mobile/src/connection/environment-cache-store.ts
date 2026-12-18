import {
  ORCHESTRATION_CACHE_SCHEMA_VERSION,
  COMPACT_THREAD_CACHE_SCHEMA_VERSION,
  decodeStoredThreadSnapshot,
  Persistence,
  makeStoredShellSnapshotEncoder,
  makeStoredThreadSnapshotEncoder,
  makeThreadCacheWriteOrder,
  yieldToHostTimer,
} from "@t3tools/client-runtime/platform";
import {
  decodeStoredShellSnapshot,
  deferPullRequests,
  detachPullRequests,
} from "@t3tools/client-runtime/state/shell";
import {
  type EnvironmentId,
  ServerConfig,
  ServerProviders,
  VcsListRefsResult,
} from "@t3tools/contracts";
import { ServerSettingsFullWire } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as MobileDatabase from "../persistence/mobile-database";
import {
  onSecondaryUiReady,
  takeFastCachedServerConfigRaw,
  takeFastCachedShellRaw,
} from "../persistence/fast-startup-cache";
import {
  takeFastOpeningThreadSnapshot,
  tryFastDecodeStoredThreadSnapshot,
} from "../persistence/fast-thread-cache";
import { waitUntilScrollIdle } from "../lib/list-scroll-activity";
import {
  attachProjectFaviconDatabase,
  projectFaviconDatabaseCache,
} from "../lib/projectFaviconDatabaseCache";

const yieldToScrollIdle = yieldToHostTimer.pipe(Effect.andThen(waitUntilScrollIdle));

// Keep initial cache persistence off the cold-launch critical path until Home rows have rendered.
const waitForLaunchSettled = Effect.callback<void>((resume) => {
  const g = globalThis as {
    __T3_LAUNCH_DEFERRAL_ARMED__?: boolean;
    __T3_HOME_ROWS_SETTLED__?: boolean;
    __T3_ON_HOME_ROWS_SETTLED__?: Array<() => void>;
  };
  if (!g.__T3_LAUNCH_DEFERRAL_ARMED__ || g.__T3_HOME_ROWS_SETTLED__) {
    resume(Effect.void);
    return;
  }
  const cb = () => resume(Effect.void);
  const listeners = (g.__T3_ON_HOME_ROWS_SETTLED__ ??= []);
  listeners.push(cb);
  return Effect.sync(() => {
    const idx = listeners.indexOf(cb);
    if (idx >= 0) listeners.splice(idx, 1);
  });
}).pipe(Effect.timeoutOption("3 seconds"), Effect.asVoid);

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettingsFullWire);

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

function reviveThreadRow(row: unknown): boolean {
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

/**
 * Fast-path decoder for locally written shell snapshots: revives ISO timestamps into
 * `DateTime.Utc` directly without running Effect Schema AST validation on every field of every
 * cached thread on Hermes. Falls back to full Schema decoding on any unexpected shape.
 */
function tryFastDecodeStoredShell(
  raw: string,
  expectedEnvironmentId: EnvironmentId,
): Option.Option<Persistence.CachedShellSnapshot> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.schemaVersion !== ORCHESTRATION_CACHE_SCHEMA_VERSION) {
      return null;
    }
    if (typeof parsed.environmentId !== "string") return null;
    if (parsed.environmentId !== expectedEnvironmentId) return Option.none();
    const snapshot = parsed.snapshot;
    if (
      !isRecord(snapshot) ||
      typeof snapshot.schemaVersion !== "number" ||
      typeof snapshot.snapshotSequence !== "number" ||
      !Array.isArray(snapshot.projects) ||
      !Array.isArray(snapshot.threads) ||
      !Array.isArray(snapshot.archivedThreads)
    ) {
      return null;
    }
    const origin = parsed.origin;
    if (origin !== undefined) {
      if (
        !isRecord(origin) ||
        typeof origin.serverVersion !== "string" ||
        (origin.databaseMigration !== null && typeof origin.databaseMigration !== "number") ||
        typeof origin.omitIdleSubagents !== "boolean" ||
        typeof origin.omitOlderSettled !== "boolean" ||
        typeof origin.snapshotAt !== "number"
      ) {
        return null;
      }
    }
    const rawLinks = detachPullRequests(snapshot);
    for (const row of snapshot.threads) {
      if (!reviveThreadRow(row)) return null;
    }
    for (const row of snapshot.archivedThreads) {
      if (!reviveThreadRow(row)) return null;
    }
    const base = (origin === undefined
      ? snapshot
      : { ...snapshot, origin }) as unknown as Persistence.CachedShellSnapshot;
    const result = deferPullRequests(base, rawLinks);
    return Option.some(result);
  } catch {
    return null;
  }
}

function tryFastDecodeStoredServerConfig(
  raw: string,
  expectedEnvironmentId: EnvironmentId,
): Option.Option<ServerConfig> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.schemaVersion !== SERVER_CONFIG_CACHE_SCHEMA_VERSION) {
      return null;
    }
    if (typeof parsed.environmentId !== "string") return null;
    if (parsed.environmentId !== expectedEnvironmentId) return Option.none();
    const config = parsed.config;
    if (
      !isRecord(config) ||
      !isRecord(config.environment) ||
      config.environment.environmentId !== expectedEnvironmentId ||
      typeof config.cwd !== "string" ||
      !Array.isArray(config.providers) ||
      !Array.isArray(config.keybindings) ||
      !Array.isArray(config.issues) ||
      !Array.isArray(config.availableEditors) ||
      !isRecord(config.settings)
    ) {
      return null;
    }
    config.settings = decodeServerSettings(config.settings);
    return Option.some(config as unknown as ServerConfig);
  } catch {
    return null;
  }
}

const SERVER_CONFIG_CACHE_SCHEMA_VERSION = 1;
const VCS_REFS_CACHE_SCHEMA_VERSION = 1;

const StoredServerConfig = Schema.Struct({
  schemaVersion: Schema.Literal(SERVER_CONFIG_CACHE_SCHEMA_VERSION),
  environmentId: Schema.String,
  config: ServerConfig,
});
const StoredVcsRefs = Schema.Struct({
  schemaVersion: Schema.Literal(VCS_REFS_CACHE_SCHEMA_VERSION),
  environmentId: Schema.String,
  cwd: Schema.String,
  refs: VcsListRefsResult,
});

const decodeStoredServerConfig = Schema.decodeUnknownEffect(
  Schema.fromJsonString(StoredServerConfig),
);
const encodeProvider = Schema.encodeEffect(ServerProviders);
type EncodedProviders = typeof ServerProviders.Encoded;
const encodeServerConfigEnvelope = Schema.encodeEffect(
  Schema.fromJsonString(
    StoredServerConfig.mapFields((fields) => ({
      ...fields,
      config: fields.config.mapFields((config) => ({
        ...config,
        providers: Schema.Array(Schema.Unknown),
      })),
    })),
  ),
);
const decodeStoredVcsRefs = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredVcsRefs));
const encodeStoredVcsRefs = Schema.encodeEffect(Schema.fromJsonString(StoredVcsRefs));

function makeStoredServerConfigEncoder() {
  const encodedProviders = new WeakMap<ServerProviders[number], EncodedProviders>();
  return Effect.fnUntraced(function* (stored: typeof StoredServerConfig.Type) {
    const providers: Array<EncodedProviders[number]> = [];
    // Config projections preserve unchanged provider references; yield between misses while scrolling.
    for (const provider of stored.config.providers) {
      let encoded = encodedProviders.get(provider);
      if (encoded === undefined) {
        yield* yieldToScrollIdle;
        encoded = yield* encodeProvider([provider]);
        encodedProviders.set(provider, encoded);
      }
      providers.push(...encoded);
    }
    yield* yieldToScrollIdle;
    return yield* encodeServerConfigEnvelope({
      ...stored,
      config: { ...stored.config, providers },
    });
  });
}

type CacheOperation = Persistence.ConnectionPersistenceError["operation"];

function persistenceError(operation: CacheOperation, cause: unknown) {
  return new Persistence.ConnectionPersistenceError({
    operation,
    message: `Could not ${operation.replaceAll("-", " ")}: ${String(cause)}`,
  });
}

function mapDatabaseError(operation: CacheOperation) {
  return (error: MobileDatabase.MobileDatabaseError) => persistenceError(operation, error);
}

function loadDecodedCache<A, B, E>(input: {
  readonly database: MobileDatabase.MobileDatabase["Service"];
  readonly environmentId: EnvironmentId;
  readonly kind: MobileDatabase.ClientCacheKind;
  readonly cacheKey: string;
  readonly operation: CacheOperation;
  readonly decode: (raw: string) => Effect.Effect<A, E>;
  readonly select: (value: A) => Option.Option<B>;
}): Effect.Effect<Option.Option<B>, Persistence.ConnectionPersistenceError> {
  return input.database.loadCache(input.environmentId, input.kind, input.cacheKey).pipe(
    Effect.mapError(mapDatabaseError(input.operation)),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(Option.none<B>()),
        onSome: (raw) =>
          input.decode(raw).pipe(
            Effect.map(input.select),
            Effect.catch((cause) =>
              Effect.logWarning("Discarding corrupt mobile client cache record.", {
                environmentId: input.environmentId,
                kind: input.kind,
                cacheKey: input.cacheKey,
                cause: String(cause),
              }).pipe(
                Effect.andThen(
                  input.database
                    .removeCache(input.environmentId, input.kind, input.cacheKey)
                    .pipe(Effect.ignore),
                ),
                Effect.as(Option.none<B>()),
              ),
            ),
          ),
      }),
    ),
  );
}

export const make = Effect.fn("MobileEnvironmentCacheStore.make")(function* () {
  const database = yield* MobileDatabase.MobileDatabase;
  attachProjectFaviconDatabase(database);
  onSecondaryUiReady(() => {
    void projectFaviconDatabaseCache.hydrate();
  });
  let encodeStoredShellSnapshot: ReturnType<typeof makeStoredShellSnapshotEncoder> | null = null;
  const getEncodeStoredShellSnapshot = () =>
    (encodeStoredShellSnapshot ??= makeStoredShellSnapshotEncoder({
      yieldToHost: yieldToScrollIdle,
    }));
  let encodeStoredServerConfig: ReturnType<typeof makeStoredServerConfigEncoder> | null = null;
  const getEncodeStoredServerConfig = () =>
    (encodeStoredServerConfig ??= makeStoredServerConfigEncoder());
  let encodeStoredThreadSnapshot: ReturnType<typeof makeStoredThreadSnapshotEncoder> | null = null;
  const getEncodeStoredThreadSnapshot = () =>
    (encodeStoredThreadSnapshot ??= makeStoredThreadSnapshotEncoder({
      format: "compact",
      yieldToHost: yieldToScrollIdle,
    }));
  const threadWriteOrder = makeThreadCacheWriteOrder();
  return Persistence.EnvironmentCacheStore.of({
    loadShell: Effect.fn("MobileEnvironmentCache.loadShell")((environmentId) =>
      Effect.sync(() => takeFastCachedShellRaw(environmentId)).pipe(
        Effect.flatMap((prefetchedRaw) =>
          prefetchedRaw !== null
            ? Effect.succeed(Option.some(prefetchedRaw))
            : database
                .loadCache(environmentId, "shell", "snapshot")
                .pipe(Effect.mapError(mapDatabaseError("load-shell"))),
        ),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(Option.none<Persistence.CachedShellSnapshot>()),
            onSome: (raw) => {
              const fast = tryFastDecodeStoredShell(raw, environmentId);
              if (fast !== null) return Effect.succeed(fast);
              return decodeStoredShellSnapshot(raw).pipe(
                Effect.map((stored) =>
                  stored.environmentId === environmentId
                    ? Option.some(
                        stored.origin === undefined
                          ? stored.snapshot
                          : { ...stored.snapshot, origin: stored.origin },
                      )
                    : Option.none(),
                ),
                Effect.catch(() =>
                  database
                    .removeCache(environmentId, "shell", "snapshot")
                    .pipe(Effect.ignore, Effect.as(Option.none<Persistence.CachedShellSnapshot>())),
                ),
              );
            },
          }),
        ),
      ),
    ),
    saveShell: Effect.fn("MobileEnvironmentCache.saveShell")(
      function* (environmentId, snapshot, origin) {
        yield* waitForLaunchSettled;
        yield* waitUntilScrollIdle;
        const payload = yield* getEncodeStoredShellSnapshot()({
          schemaVersion: ORCHESTRATION_CACHE_SCHEMA_VERSION,
          environmentId,
          snapshot,
          ...(origin === undefined ? {} : { origin }),
        }).pipe(Effect.mapError((cause) => persistenceError("save-shell", cause)));
        yield* waitUntilScrollIdle;
        yield* database
          .saveCache(
            environmentId,
            "shell",
            "snapshot",
            ORCHESTRATION_CACHE_SCHEMA_VERSION,
            payload,
          )
          .pipe(Effect.mapError(mapDatabaseError("save-shell")));
      },
    ),
    loadThread: Effect.fn("MobileEnvironmentCache.loadThread")((environmentId, threadId) =>
      Effect.sync(() => {
        const seeded = takeFastOpeningThreadSnapshot(environmentId, threadId);
        if (seeded !== null) {
          return { seeded, syncHit: null as Option.Option<string> | null };
        }
        const syncHit = database.loadCacheSync?.(environmentId, "thread", threadId) ?? null;
        return { seeded: null, syncHit };
      }).pipe(
        Effect.flatMap(({ seeded, syncHit }) =>
          seeded !== null
            ? Effect.succeed(Option.some<Persistence.CachedThreadSnapshot>(seeded))
            : (syncHit !== null
                ? Effect.succeed(syncHit)
                : database
                    .loadCache(environmentId, "thread", threadId)
                    .pipe(Effect.mapError(mapDatabaseError("load-thread")))
              ).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => Effect.succeed(Option.none<Persistence.CachedThreadSnapshot>()),
                    onSome: (raw) => {
                      const fast = tryFastDecodeStoredThreadSnapshot(raw, environmentId, threadId);
                      if (fast !== null) {
                        return Effect.succeed(Option.some(fast));
                      }
                      return decodeStoredThreadSnapshot(raw).pipe(
                        Effect.map((stored) =>
                          stored.environmentId === environmentId && stored.threadId === threadId
                            ? Option.some(stored.snapshot)
                            : Option.none(),
                        ),
                        Effect.catch((cause) =>
                          Effect.logWarning("Discarding corrupt mobile client cache record.", {
                            environmentId,
                            kind: "thread",
                            cacheKey: threadId,
                            cause: String(cause),
                          }).pipe(
                            Effect.andThen(
                              database
                                .removeCache(environmentId, "thread", threadId)
                                .pipe(Effect.ignore),
                            ),
                            Effect.as(Option.none<Persistence.CachedThreadSnapshot>()),
                          ),
                        ),
                      );
                    },
                  }),
                ),
              ),
        ),
      ),
    ),
    saveThread: Effect.fn("MobileEnvironmentCache.saveThread")(function* (environmentId, snapshot) {
      const threadId = snapshot.projection.thread.id;
      yield* threadWriteOrder.save(environmentId, threadId, (isLatest) =>
        Effect.gen(function* () {
          yield* waitUntilScrollIdle;
          if (!isLatest()) return;
          const payload = yield* getEncodeStoredThreadSnapshot()({
            environmentId,
            threadId,
            snapshot,
          }).pipe(Effect.mapError((cause) => persistenceError("save-thread", cause)));
          if (!isLatest()) return;
          yield* waitUntilScrollIdle;
          if (!isLatest()) return;
          // An older copy of a thread now too large to keep would paint stale on reopen.
          yield* Option.match(payload, {
            onNone: () => database.removeCache(environmentId, "thread", threadId),
            onSome: (encoded) =>
              database.saveCache(
                environmentId,
                "thread",
                threadId,
                COMPACT_THREAD_CACHE_SCHEMA_VERSION,
                encoded,
              ),
          }).pipe(Effect.mapError(mapDatabaseError("save-thread")));
        }),
      );
    }),
    removeThread: Effect.fn("MobileEnvironmentCache.removeThread")((environmentId, threadId) => {
      threadWriteOrder.removeThread(environmentId, threadId);
      return database
        .removeCache(environmentId, "thread", threadId)
        .pipe(Effect.mapError(mapDatabaseError("remove-thread")));
    }),
    loadServerConfig: Effect.fn("MobileEnvironmentCache.loadServerConfig")((environmentId) =>
      Effect.sync(() => takeFastCachedServerConfigRaw(environmentId)).pipe(
        Effect.flatMap((prefetchedRaw) =>
          prefetchedRaw !== null
            ? Effect.succeed(Option.some(prefetchedRaw))
            : database
                .loadCache(environmentId, "server-config", "config")
                .pipe(Effect.mapError(mapDatabaseError("load-server-config"))),
        ),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(Option.none<ServerConfig>()),
            onSome: (raw) => {
              const fast = tryFastDecodeStoredServerConfig(raw, environmentId);
              if (fast !== null) return Effect.succeed(fast);
              return decodeStoredServerConfig(raw).pipe(
                Effect.map((stored) =>
                  stored.environmentId === environmentId
                    ? Option.some(stored.config)
                    : Option.none(),
                ),
                Effect.catch(() =>
                  database
                    .removeCache(environmentId, "server-config", "config")
                    .pipe(Effect.ignore, Effect.as(Option.none<ServerConfig>())),
                ),
              );
            },
          }),
        ),
      ),
    ),
    saveServerConfig: Effect.fn("MobileEnvironmentCache.saveServerConfig")(
      function* (environmentId, config) {
        yield* waitForLaunchSettled;
        yield* waitUntilScrollIdle;
        const payload = yield* getEncodeStoredServerConfig()({
          schemaVersion: SERVER_CONFIG_CACHE_SCHEMA_VERSION,
          environmentId,
          config,
        }).pipe(Effect.mapError((cause) => persistenceError("save-server-config", cause)));
        yield* waitUntilScrollIdle;
        yield* database
          .saveCache(
            environmentId,
            "server-config",
            "config",
            SERVER_CONFIG_CACHE_SCHEMA_VERSION,
            payload,
          )
          .pipe(Effect.mapError(mapDatabaseError("save-server-config")));
      },
    ),
    loadVcsRefs: Effect.fn("MobileEnvironmentCache.loadVcsRefs")((environmentId, cwd) =>
      loadDecodedCache({
        database,
        environmentId,
        kind: "vcs-refs",
        cacheKey: cwd,
        operation: "load-vcs-refs",
        decode: decodeStoredVcsRefs,
        select: (stored) =>
          stored.environmentId === environmentId && stored.cwd === cwd
            ? Option.some(stored.refs)
            : Option.none(),
      }),
    ),
    saveVcsRefs: Effect.fn("MobileEnvironmentCache.saveVcsRefs")(
      function* (environmentId, cwd, refs) {
        yield* waitUntilScrollIdle;
        const payload = yield* encodeStoredVcsRefs({
          schemaVersion: VCS_REFS_CACHE_SCHEMA_VERSION,
          environmentId,
          cwd,
          refs,
        }).pipe(Effect.mapError((cause) => persistenceError("save-vcs-refs", cause)));
        yield* waitUntilScrollIdle;
        yield* database
          .saveCache(environmentId, "vcs-refs", cwd, VCS_REFS_CACHE_SCHEMA_VERSION, payload)
          .pipe(Effect.mapError(mapDatabaseError("save-vcs-refs")));
      },
    ),
    removeVcsRefs: Effect.fn("MobileEnvironmentCache.removeVcsRefs")((environmentId, cwd) =>
      database
        .removeCache(environmentId, "vcs-refs", cwd)
        .pipe(Effect.mapError(mapDatabaseError("remove-vcs-refs"))),
    ),
    clearVcsRefs: Effect.fn("MobileEnvironmentCache.clearVcsRefs")((environmentId) =>
      database
        .clearCacheKind(environmentId, "vcs-refs")
        .pipe(Effect.mapError(mapDatabaseError("clear-vcs-refs"))),
    ),
    clear: Effect.fn("MobileEnvironmentCache.clear")((environmentId) => {
      threadWriteOrder.clearEnvironment(environmentId);
      return Effect.promise(() => projectFaviconDatabaseCache.clearEnvironment(environmentId)).pipe(
        Effect.andThen(database.clearEnvironmentCache(environmentId)),
        Effect.mapError(mapDatabaseError("clear-environment")),
      );
    }),
  });
});

export const layer = Layer.effect(Persistence.EnvironmentCacheStore, make());

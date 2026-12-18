import type {
  EnvironmentId,
  EnvironmentMachineKind,
  OrchestrationProjectShell,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
  ThreadRunSummary,
  ThreadRuntimeSummary,
} from "@t3tools/client-runtime/state/models";
import type { ThreadListProvider } from "@t3tools/client-runtime/state/thread-list-environments";
import type { HomeListFilterMenuEnvironment } from "../features/home/home-list-filter-menu";
import type { WorkspaceEnvironment, WorkspaceState } from "../state/workspaceModel";
import { useSyncExternalStore } from "react";

const DATABASE_NAME = "t3code-client.db";

export interface FastStartupCacheData {
  readonly hasCachedShell: boolean;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly environments: ReadonlyArray<
    HomeListFilterMenuEnvironment & Pick<WorkspaceEnvironment, "connectionState">
  >;
  readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
  readonly providersByEnvironmentId: ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadListProvider>>;
  readonly machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly catalogState: WorkspaceState;
  readonly rawPreferencesPayload: string | null;
  readonly initialPreferences: Record<string, unknown> | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asIsoString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

function fastBackgroundWorkHoldsCompletion(tasks: ReadonlyArray<Record<string, unknown>>): boolean {
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (task && task.blocksCompletion === true) return true;
  }
  return false;
}

function fastBackgroundWorkNeedsUserAction(tasks: ReadonlyArray<Record<string, unknown>>): boolean {
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (task && task.needsUserAction === true) return true;
  }
  return false;
}

const FAST_TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

function fastScopeProject(
  environmentId: EnvironmentId,
  raw: Record<string, unknown>,
): EnvironmentProject {
  return {
    ...(raw as unknown as OrchestrationProjectShell),
    environmentId,
  };
}

// Live rows keep the stored shell with revived `DateTime` fields as `source`, and their pull
// requests detached. A cached row does the same on its first read, after the first frame.
function lazyRevivedThreadSource(raw: Record<string, unknown>): () => OrchestrationV2ThreadShell {
  let revived: OrchestrationV2ThreadShell | undefined;
  return () => {
    if (revived !== undefined) return revived;
    const { pullRequests: _pullRequests, ...row } = JSON.parse(JSON.stringify(raw)) as Record<
      string,
      unknown
    >;
    const { reviveThreadRow } =
      require("./revive-thread-row") as typeof import("./revive-thread-row");
    if (!reviveThreadRow(row)) throw new Error(`Unreadable cached thread row ${String(raw.id)}.`);
    revived = row as unknown as OrchestrationV2ThreadShell;
    return revived;
  };
}

function fastScopeThreadShell(
  environmentId: EnvironmentId,
  raw: Record<string, unknown>,
): EnvironmentThreadShell | null {
  if (typeof raw.id !== "string" || typeof raw.projectId !== "string") return null;
  const createdAt = asIsoString(raw.createdAt);
  const updatedAt = asIsoString(raw.updatedAt);
  if (createdAt === null || updatedAt === null) return null;

  const lineage = isRecord(raw.lineage) ? raw.lineage : { relationshipToParent: null };
  // Like the live list: subagent threads never list, forks do.
  if (lineage.relationshipToParent === "subagent") return null;

  const pendingBackgroundTasks = Array.isArray(raw.pendingBackgroundTasks)
    ? (raw.pendingBackgroundTasks as ReadonlyArray<Record<string, unknown>>)
    : [];
  const providerInstanceHistory = Array.isArray(raw.providerInstanceHistory)
    ? (raw.providerInstanceHistory as ReadonlyArray<string>)
    : [];
  const pendingRuntimeRequest = isRecord(raw.pendingRuntimeRequest)
    ? raw.pendingRuntimeRequest
    : null;
  const status = typeof raw.status === "string" ? raw.status : "idle";
  const latestRunId = typeof raw.latestRunId === "string" ? raw.latestRunId : null;
  const activeRunId = typeof raw.activeRunId === "string" ? raw.activeRunId : null;
  const activityRunStatus =
    typeof raw.activityRunStatus === "string" ? raw.activityRunStatus : null;

  // Mirrors presentThreadShell and shellRuntime in client-runtime's state/models.ts.
  const latestRun: ThreadRunSummary | null =
    latestRunId === null
      ? null
      : ({
          runId: latestRunId,
          status: status === "idle" ? "completed" : status,
          requestedAt: asIsoString(raw.latestRunRequestedAt),
          startedAt: asIsoString(raw.latestRunStartedAt),
          completedAt:
            raw.latestRunCompletedAt === undefined
              ? status === "idle" || FAST_TERMINAL_RUN_STATUSES.has(status)
                ? updatedAt
                : null
              : asIsoString(raw.latestRunCompletedAt),
          assistantMessageId: null,
        } as unknown as ThreadRunSummary);

  const waitsOnUserAction = fastBackgroundWorkNeedsUserAction(pendingBackgroundTasks);
  const parkAtIdle =
    fastBackgroundWorkHoldsCompletion(pendingBackgroundTasks) && status !== "failed";
  const runtime: ThreadRuntimeSummary | null =
    latestRunId === null && !parkAtIdle && activityRunStatus === null
      ? null
      : ({
          status: parkAtIdle ? "idle" : (activityRunStatus ?? status),
          activeRunId,
          activityStartedAt:
            raw.activityRunStartedAt === undefined
              ? undefined
              : asIsoString(raw.activityRunStartedAt),
          providerInstanceId: raw.providerInstanceId,
          providerName: null,
          lastError: raw.lastError ?? null,
          lastErrorClass: raw.lastErrorClass ?? null,
          lastErrorCode: raw.lastErrorCode ?? null,
          usageLimitResetAt: raw.usageLimitResetAt ?? null,
          updatedAt,
        } as unknown as ThreadRuntimeSummary);

  let pendingUserInputAt: string | null =
    pendingRuntimeRequest?.kind === "user_input"
      ? asIsoString(pendingRuntimeRequest.createdAt)
      : null;
  let subagentTaskCount = 0;
  for (let i = 0; i < pendingBackgroundTasks.length; i++) {
    const task = pendingBackgroundTasks[i];
    if (!task) continue;
    if (task.kind === "subagent") subagentTaskCount += 1;
    if (
      task.needsUserAction === true &&
      typeof task.needsUserActionAt === "string" &&
      (pendingUserInputAt === null || task.needsUserActionAt > pendingUserInputAt)
    ) {
      pendingUserInputAt = task.needsUserActionAt;
    }
  }

  const rawPullRequests = Array.isArray(raw.pullRequests) ? raw.pullRequests : [];
  const readSource = lazyRevivedThreadSource(raw);
  const titleRegen = isRecord(raw.titleRegeneration) ? raw.titleRegeneration : null;

  return {
    environmentId,
    id: raw.id,
    projectId: raw.projectId,
    title: typeof raw.title === "string" ? raw.title : "",
    providerInstanceId: raw.providerInstanceId,
    modelSelection: raw.modelSelection,
    runtimeMode: raw.runtimeMode,
    interactionMode: raw.interactionMode,
    branch: typeof raw.branch === "string" ? raw.branch : null,
    worktreePath: typeof raw.worktreePath === "string" ? raw.worktreePath : null,
    pullRequests: rawPullRequests,
    linkedPullRequest: raw.linkedPullRequest ?? null,
    branchPullRequest: raw.branchPullRequest ?? null,
    issues: Array.isArray(raw.issues) ? raw.issues : [],
    lineage,
    forkedFrom: raw.forkedFrom ?? null,
    linkOrigin: raw.linkOrigin ?? null,
    delegatedFrom: raw.delegatedFrom ?? null,
    handoff: raw.handoff ?? null,
    workflowRun: raw.workflowRun ?? null,
    activeProviderThreadId: raw.activeProviderThreadId ?? null,
    latestRun,
    runtime,
    blockedOnThreadWait: raw.blockedOnThreadWait === true,
    latestUserMessageAt: asIsoString(raw.latestUserMessageAt),
    ...(raw.latestUserAuthoredMessageAt === undefined
      ? {}
      : { latestUserAuthoredMessageAt: asIsoString(raw.latestUserAuthoredMessageAt) }),
    hasPendingApprovals:
      pendingRuntimeRequest !== null &&
      pendingRuntimeRequest.kind !== "user_input" &&
      pendingRuntimeRequest.kind !== "auth_refresh",
    hasPendingUserInput: pendingRuntimeRequest?.kind === "user_input" || waitsOnUserAction,
    pendingUserInputAt,
    pendingSubagentRequest: null,
    pendingGuestMessageCount:
      typeof raw.pendingGuestMessageCount === "number" ? raw.pendingGuestMessageCount : 0,
    hasActionableProposedPlan: raw.hasActionableProposedPlan === true,
    pendingBackgroundTasks,
    runningSubagentCount:
      typeof raw.runningSubagentCount === "number" ? raw.runningSubagentCount : subagentTaskCount,
    providerInstanceHistory,
    goal: raw.goal ?? null,
    itemCount: typeof raw.itemCount === "number" ? raw.itemCount : 0,
    visibleItemCount: typeof raw.visibleItemCount === "number" ? raw.visibleItemCount : 0,
    createdAt,
    updatedAt,
    archivedAt: asIsoString(raw.archivedAt),
    settledOverride:
      raw.settledOverride === "settled" || raw.settledOverride === "active"
        ? raw.settledOverride
        : null,
    settledAt: asIsoString(raw.settledAt),
    unsettledAt: asIsoString(raw.unsettledAt),
    snoozedUntil: asIsoString(raw.snoozedUntil),
    snoozedAt: asIsoString(raw.snoozedAt),
    limitRecovery: raw.limitRecovery ?? null,
    pinnedAt: asIsoString(raw.pinnedAt),
    autoSettleDisabledAt: asIsoString(raw.autoSettleDisabledAt),
    pinOrderKey: typeof raw.pinOrderKey === "string" ? raw.pinOrderKey : null,
    activeOrderKey: typeof raw.activeOrderKey === "string" ? raw.activeOrderKey : null,
    ...(raw.activeOrderAt === undefined ? {} : { activeOrderAt: asIsoString(raw.activeOrderAt) }),
    ...(raw.group ? { group: raw.group } : {}),
    ...(raw.lastVisitedAt === undefined ? {} : { lastVisitedAt: asIsoString(raw.lastVisitedAt) }),
    opens: raw.opens ?? null,
    titleRegeneration:
      titleRegen &&
      typeof titleRegen.requestId === "string" &&
      typeof titleRegen.startedAt === "string"
        ? { requestId: titleRegen.requestId, startedAt: titleRegen.startedAt }
        : null,
    deletedAt: asIsoString(raw.deletedAt),
    get source() {
      return readSource();
    },
  } as unknown as EnvironmentThreadShell;
}

function parseInitialPreferences(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

interface FastCachedServerConfig {
  readonly environment?: {
    readonly label?: string;
    readonly platform?: { readonly machine?: string };
  };
  readonly settings?: { readonly environmentIcon?: string };
  readonly providers?: ReadonlyArray<Record<string, unknown>>;
}

// Mirrors the thread list's projection of a decoded config so cached rows paint the same
// provider icons the live config will.
function readFastCachedListEnvironment(
  environmentId: EnvironmentId,
  config: FastCachedServerConfig | undefined,
  providersByEnvironmentId: Map<EnvironmentId, ReadonlyArray<ThreadListProvider>>,
  machineByEnvironmentId: Map<EnvironmentId, EnvironmentMachineKind>,
) {
  if (!config || !Array.isArray(config.providers)) return;
  providersByEnvironmentId.set(
    environmentId,
    config.providers.map(
      ({ instanceId, driver, enabled, displayName, accentColor, iconUrl }) =>
        ({ instanceId, driver, enabled, displayName, accentColor, iconUrl }) as ThreadListProvider,
    ),
  );
  const machine = config.settings?.environmentIcon ?? config.environment?.platform?.machine;
  machineByEnvironmentId.set(environmentId, (machine ?? "server") as EnvironmentMachineKind);
}

const EMPTY_FAST_CACHE: FastStartupCacheData = {
  hasCachedShell: false,
  threads: [],
  projects: [],
  environments: [],
  environmentLabelsById: new Map(),
  providersByEnvironmentId: new Map(),
  machineByEnvironmentId: new Map(),
  catalogState: {
    isLoadingConnections: true,
    hasConnections: false,
    hasReadyEnvironment: false,
    hasConnectingEnvironment: false,
    connectingEnvironments: [],
    connectionState: "available",
    connectionError: null,
    networkStatus: "online",
    hasLoadedShellSnapshot: false,
    hasPendingShellSnapshot: true,
    hasSyncingConnectedEnvironment: false,
    shellSnapshotError: null,
  },
  rawPreferencesPayload: null,
  initialPreferences: null,
};

let cachedData: FastStartupCacheData | null = null;

/**
 * Synchronously reads cached shell snapshots and preferences from SQLite on cold start without
 * loading Effect Schema, `@t3tools/contracts`, or `@t3tools/client-runtime/state/models`.
 */
export function getFastStartupCache(): FastStartupCacheData {
  if (cachedData !== null) return cachedData;
  if (typeof process !== "undefined" && process.env?.VITEST) {
    cachedData = EMPTY_FAST_CACHE;
    return cachedData;
  }
  try {
    const SQLite = require("expo-sqlite") as typeof import("expo-sqlite");
    if (typeof SQLite.openDatabaseSync !== "function") {
      cachedData = EMPTY_FAST_CACHE;
      return cachedData;
    }
    const db = SQLite.openDatabaseSync(DATABASE_NAME);
    try {
      const shellRows = db.getAllSync<{
        readonly environment_id: string;
        readonly payload: string;
      }>(
        "SELECT environment_id, payload FROM client_cache WHERE kind = 'shell' AND cache_key = 'snapshot'",
      );
      let rawPreferencesPayload: string | null = null;
      try {
        const prefRow = db.getFirstSync<{ readonly payload: string }>(
          "SELECT payload FROM client_preferences WHERE singleton = 1",
        );
        rawPreferencesPayload = prefRow?.payload ?? null;
      } catch {
        // Table may not exist on first launch.
      }
      const initialPreferences = parseInitialPreferences(rawPreferencesPayload);
      if (!shellRows || shellRows.length === 0) {
        cachedData = { ...EMPTY_FAST_CACHE, rawPreferencesPayload, initialPreferences };
        return cachedData;
      }
      const configLabelById = new Map<string, string>();
      const providersByEnvironmentId = new Map<EnvironmentId, ReadonlyArray<ThreadListProvider>>();
      const machineByEnvironmentId = new Map<EnvironmentId, EnvironmentMachineKind>();
      try {
        const cfgRows = db.getAllSync<{
          readonly environment_id: string;
          readonly payload: string;
        }>(
          "SELECT environment_id, payload FROM client_cache WHERE kind = 'server-config' AND cache_key = 'config'",
        );
        for (const row of cfgRows) {
          rawServerConfigByEnvId.set(row.environment_id, row.payload);
          try {
            const parsed = JSON.parse(row.payload) as { config?: FastCachedServerConfig };
            const config = parsed?.config;
            const label = config?.environment?.label;
            if (typeof label === "string" && label.length > 0) {
              configLabelById.set(row.environment_id, label);
            }
            readFastCachedListEnvironment(
              row.environment_id as EnvironmentId,
              config,
              providersByEnvironmentId,
              machineByEnvironmentId,
            );
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore
      }

      const threads: EnvironmentThreadShell[] = [];
      const projects: EnvironmentProject[] = [];
      const environments: Array<
        HomeListFilterMenuEnvironment & Pick<WorkspaceEnvironment, "connectionState">
      > = [];
      const environmentLabelsById = new Map<EnvironmentId, string>();

      for (const row of shellRows) {
        rawShellByEnvId.set(row.environment_id, row.payload);
        let parsed: unknown;
        try {
          parsed = JSON.parse(row.payload);
        } catch {
          continue;
        }
        if (!isRecord(parsed) || !isRecord(parsed.snapshot)) continue;
        const snapshot = parsed.snapshot;
        if (!Array.isArray(snapshot.projects) || !Array.isArray(snapshot.threads)) continue;
        const envId = row.environment_id as EnvironmentId;
        const label = configLabelById.get(row.environment_id) ?? row.environment_id;
        environmentLabelsById.set(envId, label);
        environments.push({
          environmentId: envId,
          label,
          connectionState: "connecting",
        });
        for (const proj of snapshot.projects) {
          if (isRecord(proj)) {
            projects.push(fastScopeProject(envId, proj));
          }
        }
        for (const rawThread of snapshot.threads) {
          if (!isRecord(rawThread)) continue;
          const scoped = fastScopeThreadShell(envId, rawThread);
          if (scoped !== null) threads.push(scoped);
        }
      }

      if (threads.length === 0) {
        cachedData = { ...EMPTY_FAST_CACHE, rawPreferencesPayload, initialPreferences };
        return cachedData;
      }

      cachedData = {
        hasCachedShell: true,
        threads,
        projects,
        environments,
        environmentLabelsById,
        providersByEnvironmentId,
        machineByEnvironmentId,
        catalogState: {
          isLoadingConnections: false,
          hasConnections: true,
          hasReadyEnvironment: false,
          hasConnectingEnvironment: true,
          connectingEnvironments: [],
          connectionState: "connecting",
          connectionError: null,
          networkStatus: "online",
          hasLoadedShellSnapshot: true,
          hasPendingShellSnapshot: false,
          hasSyncingConnectedEnvironment: false,
          shellSnapshotError: null,
        },
        rawPreferencesPayload,
        initialPreferences,
      };
      startStartupNetworkPrefetch();
      return cachedData;
    } finally {
      try {
        db.closeSync();
      } catch {
        // ignore
      }
    }
  } catch {
    cachedData = EMPTY_FAST_CACHE;
    return cachedData;
  }
}

const rawShellByEnvId = new Map<string, string>();
const rawServerConfigByEnvId = new Map<string, string>();

export function takeFastCachedShellRaw(environmentId: string): string | null {
  const raw = rawShellByEnvId.get(environmentId);
  if (raw === undefined) return null;
  rawShellByEnvId.delete(environmentId);
  return raw;
}

export function takeFastCachedServerConfigRaw(environmentId: string): string | null {
  const raw = rawServerConfigByEnvId.get(environmentId);
  if (raw === undefined) return null;
  rawServerConfigByEnvId.delete(environmentId);
  return raw;
}

interface BufferedPrefetchResponse {
  readonly status: number;
  readonly body: string;
  readonly contentType: string;
}

function makePrefetchedResponse(url: string, prefetched: BufferedPrefetchResponse): Response {
  const headers = new Headers({ "content-type": prefetched.contentType });
  let used = false;
  const consume = () => {
    if (used) throw new TypeError("Response body has already been consumed.");
    used = true;
  };
  const response = {
    headers,
    ok: prefetched.status >= 200 && prefetched.status < 300,
    status: prefetched.status,
    statusText: "",
    url,
    redirected: false,
    type: "basic" as const,
    get bodyUsed() {
      return used;
    },
    body: null,
    clone: () => {
      if (used) throw new TypeError("Response body has already been consumed.");
      return makePrefetchedResponse(url, prefetched);
    },
    text: async () => {
      consume();
      return prefetched.body;
    },
    json: async () => {
      consume();
      return JSON.parse(prefetched.body) as unknown;
    },
    arrayBuffer: async () => {
      consume();
      const encoded = new TextEncoder().encode(prefetched.body);
      return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
    },
  };
  return response as unknown as Response;
}

const CONNECTION_CATALOG_SECURE_KEY = "t3code.connection-catalog.v1";
const DPOP_PROOF_KEY_SECURE_KEY = "t3code.cloud.dpop-proof-key";
const prefetchedSecureItems = new Map<string, Promise<string | null>>();
const prefetchedGets = new Map<
  string,
  { readonly promise: Promise<BufferedPrefetchResponse>; readonly expiresAt: number }
>();
const prefetchedPosts = new Map<
  string,
  { readonly promise: Promise<BufferedPrefetchResponse>; readonly expiresAt: number }
>();
let prefetchedDpopKeyMatches: Promise<boolean> | null = null;
let prefetchedNetworkState: Promise<import("expo-network").NetworkState> | null = null;
let prefetchStarted = false;

const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64URL_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64URL_ALPHABET.length; i++) {
    table[B64URL_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < len ? bytes[i + 1]! : 0;
    const b2 = i + 2 < len ? bytes[i + 2]! : 0;
    out += B64URL_ALPHABET[b0 >> 2];
    out += B64URL_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
    if (i + 1 < len) out += B64URL_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)];
    if (i + 2 < len) out += B64URL_ALPHABET[b2 & 63];
  }
  return out;
}

function decodeBase64Url(str: string): Uint8Array | null {
  const clean = str.replace(/=+$/, "");
  const outLen = (clean.length * 3) >> 2;
  const out = new Uint8Array(outLen);
  let pos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = i + 2 < clean.length ? clean.charCodeAt(i + 2) : -1;
    const c3 = i + 3 < clean.length ? clean.charCodeAt(i + 3) : -1;
    const v0 = c0 < 128 ? B64URL_LOOKUP[c0]! : -1;
    const v1 = c1 < 128 ? B64URL_LOOKUP[c1]! : -1;
    const v2 = c2 === -1 ? 0 : c2 < 128 ? B64URL_LOOKUP[c2]! : -1;
    const v3 = c3 === -1 ? 0 : c3 < 128 ? B64URL_LOOKUP[c3]! : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
    out[pos++] = (v0 << 2) | (v1 >> 4);
    if (c2 !== -1 && pos < outLen) out[pos++] = ((v1 & 15) << 4) | (v2 >> 2);
    if (c3 !== -1 && pos < outLen) out[pos++] = ((v2 & 3) << 6) | v3;
  }
  return out;
}

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function extractDirectBaseUrls(parsed: unknown): string[] {
  const urls = new Set<string>();
  const addBase = (base: unknown) => {
    if (typeof base !== "string" || !base.startsWith("http")) return;
    urls.add(base.replace(/\/+$/, ""));
  };
  const walk = (node: unknown, depth: number) => {
    if (depth > 6 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) walk(node[i], depth + 1);
      return;
    }
    const rec = node as Record<string, unknown>;
    if ("httpBaseUrl" in rec) addBase(rec.httpBaseUrl);
    for (const key of Object.keys(rec)) {
      if (key !== "httpBaseUrl") walk(rec[key], depth + 1);
    }
  };
  walk(parsed, 0);
  return [...urls];
}

interface ParsedDpopPrivateJwk {
  readonly kty: "EC";
  readonly crv: "P-256";
  readonly x: string;
  readonly y: string;
  readonly d: string;
}

function parseDpopPrivateJwk(raw: string): ParsedDpopPrivateJwk | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (
      obj &&
      obj.kty === "EC" &&
      obj.crv === "P-256" &&
      typeof obj.x === "string" &&
      typeof obj.y === "string" &&
      typeof obj.d === "string"
    ) {
      return { kty: "EC", crv: "P-256", x: obj.x, y: obj.y, d: obj.d };
    }
  } catch {
    // ignore
  }
  return null;
}

interface PrefetchDpopToken {
  readonly environmentId: string;
  readonly accessToken: string;
  readonly expiresAtEpochMs: number;
}

function extractActiveDpopTokens(parsed: unknown): Map<string, PrefetchDpopToken> {
  const byEnvId = new Map<string, PrefetchDpopToken>();
  if (parsed === null || typeof parsed !== "object") return byEnvId;
  const doc = parsed as Record<string, unknown>;
  const disabled = new Set(
    Array.isArray(doc.disabledEnvironmentIds)
      ? doc.disabledEnvironmentIds.filter((v): v is string => typeof v === "string")
      : [],
  );
  const minExpiry = Date.now() + 30_000;
  // 1) Direct DPoP credentials (profiles[].connectionId -> credentials[].credential)
  if (Array.isArray(doc.profiles) && Array.isArray(doc.credentials)) {
    const envByConnId = new Map<string, string>();
    for (const prof of doc.profiles) {
      if (prof === null || typeof prof !== "object") continue;
      const p = prof as Record<string, unknown>;
      if (typeof p.connectionId === "string" && typeof p.environmentId === "string") {
        envByConnId.set(p.connectionId, p.environmentId);
      }
    }
    for (const stored of doc.credentials) {
      if (stored === null || typeof stored !== "object") continue;
      const s = stored as Record<string, unknown>;
      if (
        typeof s.connectionId !== "string" ||
        s.credential === null ||
        typeof s.credential !== "object"
      ) {
        continue;
      }
      const envId = envByConnId.get(s.connectionId);
      if (!envId || disabled.has(envId)) continue;
      const cred = s.credential as Record<string, unknown>;
      if (
        cred._tag === "DpopConnectionCredential" &&
        typeof cred.accessToken === "string" &&
        typeof cred.expiresAtEpochMs === "number" &&
        cred.expiresAtEpochMs > minExpiry
      ) {
        byEnvId.set(envId, {
          environmentId: envId,
          accessToken: cred.accessToken,
          expiresAtEpochMs: cred.expiresAtEpochMs,
        });
      }
    }
  }
  // 2) Relay / remote DPoP access tokens
  if (Array.isArray(doc.remoteDpopTokens)) {
    for (const item of doc.remoteDpopTokens) {
      if (item === null || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec.environmentId === "string" &&
        !disabled.has(rec.environmentId) &&
        !byEnvId.has(rec.environmentId) &&
        typeof rec.accessToken === "string" &&
        typeof rec.expiresAtEpochMs === "number" &&
        rec.expiresAtEpochMs > minExpiry
      ) {
        byEnvId.set(rec.environmentId, {
          environmentId: rec.environmentId,
          accessToken: rec.accessToken,
          expiresAtEpochMs: rec.expiresAtEpochMs,
        });
      }
    }
  }
  return byEnvId;
}

interface NativeStartupPrefetchModule {
  prefetchStartupHttp?: (
    descriptorUrls: string[],
    dpopBaseUrl: string | null,
    wsUpgradeHtu: string | null,
    accessToken: string | null,
    privateKey: Uint8Array | null,
    publicJwkJson: string | null,
  ) => void;
  takePrefetchedGetSync?: (url: string) => BufferedPrefetchResponse | null;
  takePrefetchedGetAsync?: (url: string) => Promise<BufferedPrefetchResponse | null>;
  hasPrefetchedPostSync?: (url: string) => boolean;
  takePrefetchedPostSync?: (url: string) => BufferedPrefetchResponse | null;
  takePrefetchedPostAsync?: (url: string) => Promise<BufferedPrefetchResponse | null>;
  takePrefetchedUpgradeProofSync?: (htu: string, ticket: string) => string | null;
}

let cachedNativePrefetch: NativeStartupPrefetchModule | null | undefined;
function getNativePrefetch(): NativeStartupPrefetchModule | null {
  if (cachedNativePrefetch !== undefined) return cachedNativePrefetch;
  try {
    const { requireNativeModule } =
      require("expo-modules-core") as typeof import("expo-modules-core");
    const mod = requireNativeModule<NativeStartupPrefetchModule>("T3NativeControls");
    cachedNativePrefetch = typeof mod?.prefetchStartupHttp === "function" ? mod : null;
  } catch {
    cachedNativePrefetch = null;
  }
  return cachedNativePrefetch;
}

function buildWsUpgradeHtu(wsBaseUrl: string): string | null {
  try {
    const url = new URL(wsBaseUrl);
    if (url.pathname === "" || url.pathname === "/") {
      url.pathname = "/ws";
    }
    const proto = url.protocol === "wss:" ? "https:" : "http:";
    return `${proto}//${url.host}${url.pathname}`;
  } catch {
    return null;
  }
}

interface PrefetchDpopTarget {
  readonly environmentId: string;
  readonly baseUrl: string;
  readonly wsUpgradeHtu: string | null;
  readonly accessToken: string;
}

function extractPreferredDpopTargets(parsed: unknown): PrefetchDpopTarget[] {
  const out: PrefetchDpopTarget[] = [];
  if (parsed === null || typeof parsed !== "object") return out;
  const doc = parsed as Record<string, unknown>;
  const disabled = new Set(
    Array.isArray(doc.disabledEnvironmentIds)
      ? doc.disabledEnvironmentIds.filter((v): v is string => typeof v === "string")
      : [],
  );
  const lastRouteByEnv = new Map<string, string>();
  if (Array.isArray(doc.lastConnectedRoutes)) {
    for (const item of doc.lastConnectedRoutes) {
      if (item === null || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      if (typeof r.environmentId === "string" && typeof r.routeId === "string") {
        lastRouteByEnv.set(r.environmentId, r.routeId);
      }
    }
  }
  const minExpiry = Date.now() + 30_000;
  const tokensByEnvId = extractActiveDpopTokens(parsed);
  const pickedEnv = new Set<string>();

  if (Array.isArray(doc.profiles)) {
    // Collect direct HTTP profiles per environment, preferring lastConnectedRoutes when present.
    const profilesByEnv = new Map<
      string,
      Array<{
        readonly connectionId: string;
        readonly baseUrl: string;
        readonly wsBaseUrl: string | null;
      }>
    >();
    for (const prof of doc.profiles) {
      if (prof === null || typeof prof !== "object") continue;
      const p = prof as Record<string, unknown>;
      if (
        typeof p.environmentId === "string" &&
        !disabled.has(p.environmentId) &&
        typeof p.connectionId === "string" &&
        typeof p.httpBaseUrl === "string" &&
        p.httpBaseUrl.startsWith("http")
      ) {
        const list = profilesByEnv.get(p.environmentId) ?? [];
        list.push({
          connectionId: p.connectionId,
          baseUrl: p.httpBaseUrl.replace(/\/+$/, ""),
          wsBaseUrl: typeof p.wsBaseUrl === "string" ? p.wsBaseUrl : null,
        });
        profilesByEnv.set(p.environmentId, list);
      }
    }
    for (const [envId, list] of profilesByEnv) {
      const token = tokensByEnvId.get(envId);
      if (!token || list.length === 0) continue;
      const preferredRouteId = lastRouteByEnv.get(envId);
      const preferred =
        (preferredRouteId
          ? list.find((item) => preferredRouteId.includes(item.connectionId))
          : undefined) ?? list[0]!;
      pickedEnv.add(envId);
      const wsBase = preferred.wsBaseUrl ?? preferred.baseUrl.replace(/^http/i, "ws");
      out.push({
        environmentId: envId,
        baseUrl: preferred.baseUrl,
        wsUpgradeHtu: buildWsUpgradeHtu(wsBase),
        accessToken: token.accessToken,
      });
    }
  }

  // Fallback to relay/remote DPoP endpoint if no direct profile matched.
  if (Array.isArray(doc.remoteDpopTokens)) {
    for (const item of doc.remoteDpopTokens) {
      if (item === null || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const ep = rec.endpoint as Record<string, unknown> | undefined;
      if (
        typeof rec.environmentId === "string" &&
        !disabled.has(rec.environmentId) &&
        !pickedEnv.has(rec.environmentId) &&
        typeof rec.accessToken === "string" &&
        typeof rec.expiresAtEpochMs === "number" &&
        rec.expiresAtEpochMs > minExpiry &&
        ep &&
        typeof ep.httpBaseUrl === "string" &&
        ep.httpBaseUrl.startsWith("http")
      ) {
        pickedEnv.add(rec.environmentId);
        const baseUrl = ep.httpBaseUrl.replace(/\/+$/, "");
        const wsBase =
          typeof ep.wsBaseUrl === "string" ? ep.wsBaseUrl : baseUrl.replace(/^http/i, "ws");
        out.push({
          environmentId: rec.environmentId,
          baseUrl,
          wsUpgradeHtu: buildWsUpgradeHtu(wsBase),
          accessToken: rec.accessToken,
        });
      }
    }
  }
  return out;
}

async function prefetchDpopWebSocketTicket(
  baseUrl: string,
  accessToken: string,
  jwk: ParsedDpopPrivateJwk,
  privateKeyBytes: Uint8Array,
): Promise<BufferedPrefetchResponse> {
  const ticketUrl = `${baseUrl}/api/auth/websocket-ticket/rpc`;
  const ExpoCrypto = require("expo-crypto") as typeof import("expo-crypto");
  const { requireNativeModule } =
    require("expo-modules-core") as typeof import("expo-modules-core");
  const nativeDpop = requireNativeModule<{
    signDpop(privateKey: Uint8Array, signingInput: Uint8Array): Promise<Uint8Array>;
  }>("T3NativeControls");

  const b64Hash = await ExpoCrypto.digestStringAsync(
    ExpoCrypto.CryptoDigestAlgorithm.SHA256,
    accessToken,
    { encoding: ExpoCrypto.CryptoEncoding.BASE64 },
  );
  const ath = b64Hash.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const header = encodeBase64Url(
    asciiBytes(
      JSON.stringify({
        typ: "dpop+jwt",
        alg: "ES256",
        jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
      }),
    ),
  );
  const payload = encodeBase64Url(
    asciiBytes(
      JSON.stringify({
        htm: "POST",
        htu: ticketUrl,
        jti: ExpoCrypto.randomUUID(),
        iat: Math.floor(Date.now() / 1_000),
        ath,
      }),
    ),
  );
  const signature = await nativeDpop.signDpop(privateKeyBytes, asciiBytes(`${header}.${payload}`));
  const proof = `${header}.${payload}.${encodeBase64Url(signature)}`;
  const res = await fetch(ticketUrl, {
    method: "POST",
    headers: {
      authorization: `DPoP ${accessToken}`,
      dpop: proof,
    },
  });
  if (!res.ok) {
    throw new Error(`ticket prefetch status ${res.status}`);
  }
  const body = await res.text();
  return {
    status: res.status,
    body,
    contentType: res.headers.get("content-type") ?? "application/json",
  };
}

function startStartupNetworkPrefetch(): void {
  if (prefetchStarted) return;
  prefetchStarted = true;
  try {
    const Network = require("expo-network") as typeof import("expo-network");
    prefetchedNetworkState = Network.getNetworkStateAsync();
    void prefetchedNetworkState.catch(() => {
      prefetchedNetworkState = null;
    });
  } catch {
    // ignore
  }
  try {
    const SecureStore = require("expo-secure-store") as typeof import("expo-secure-store");
    const catalogPromise = SecureStore.getItemAsync(CONNECTION_CATALOG_SECURE_KEY);
    prefetchedSecureItems.set(CONNECTION_CATALOG_SECURE_KEY, catalogPromise);
    const dpopPromise = SecureStore.getItemAsync(DPOP_PROOF_KEY_SECURE_KEY);
    prefetchedSecureItems.set(DPOP_PROOF_KEY_SECURE_KEY, dpopPromise);

    // Pre-verify DPoP keypair on native background thread while JS paints Home.
    const parsedDpopPromise = dpopPromise
      .then((raw) => {
        if (!raw) return null;
        const jwk = parseDpopPrivateJwk(raw);
        if (!jwk) return null;
        const dBytes = decodeBase64Url(jwk.d);
        const xBytes = decodeBase64Url(jwk.x);
        const yBytes = decodeBase64Url(jwk.y);
        if (!dBytes || !xBytes || !yBytes || xBytes.length !== 32 || yBytes.length !== 32) {
          return null;
        }
        const pubBytes = new Uint8Array(65);
        pubBytes[0] = 0x04;
        pubBytes.set(xBytes, 1);
        pubBytes.set(yBytes, 33);
        try {
          const { requireNativeModule } =
            require("expo-modules-core") as typeof import("expo-modules-core");
          const nativeDpop = requireNativeModule<{
            dpopKeyMatches(privateKey: Uint8Array, publicKey: Uint8Array): Promise<boolean>;
          }>("T3NativeControls");
          prefetchedDpopKeyMatches = nativeDpop.dpopKeyMatches(dBytes, pubBytes);
          void prefetchedDpopKeyMatches.catch(() => {
            prefetchedDpopKeyMatches = null;
          });
        } catch {
          // ignore
        }
        return { jwk, dBytes };
      })
      .catch(() => null);

    void Promise.all([catalogPromise, parsedDpopPromise])
      .then(([raw, dpopKey]) => {
        if (!raw) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return;
        }
        const descriptorUrls = extractDirectBaseUrls(parsed).map(
          (baseUrl) => `${baseUrl}/.well-known/t3/environment`,
        );
        const dpopTargets = extractPreferredDpopTargets(parsed);
        const nativePrefetch = getNativePrefetch();
        if (nativePrefetch?.prefetchStartupHttp) {
          const primary = dpopTargets[0] ?? null;
          const publicJwkJson = dpopKey
            ? JSON.stringify({
                kty: dpopKey.jwk.kty,
                crv: dpopKey.jwk.crv,
                x: dpopKey.jwk.x,
                y: dpopKey.jwk.y,
              })
            : null;
          nativePrefetch.prefetchStartupHttp(
            descriptorUrls,
            primary?.baseUrl ?? null,
            primary?.wsUpgradeHtu ?? null,
            primary?.accessToken ?? null,
            dpopKey?.dBytes ?? null,
            publicJwkJson,
          );
          return;
        }
        // Fallback JS prefetcher (iOS / platforms without native prefetch).
        for (const descriptorUrl of descriptorUrls) {
          if (prefetchedGets.has(descriptorUrl)) continue;
          const req = fetch(descriptorUrl)
            .then(async (res): Promise<BufferedPrefetchResponse> => {
              const body = await res.text();
              return {
                status: res.status,
                body,
                contentType: res.headers.get("content-type") ?? "application/json",
              };
            })
            .catch(() => {
              prefetchedGets.delete(descriptorUrl);
              throw new Error("prefetch failed");
            });
          prefetchedGets.set(descriptorUrl, { promise: req, expiresAt: Date.now() + 8_000 });
          void req.catch(() => {});
        }
        if (dpopTargets.length > 0 && dpopKey) {
          for (const target of dpopTargets) {
            const ticketUrl = `${target.baseUrl}/api/auth/websocket-ticket/rpc`;
            if (prefetchedPosts.has(ticketUrl)) continue;
            const ticketReq = prefetchDpopWebSocketTicket(
              target.baseUrl,
              target.accessToken,
              dpopKey.jwk,
              dpopKey.dBytes,
            ).catch(() => {
              prefetchedPosts.delete(ticketUrl);
              throw new Error("ticket prefetch failed");
            });
            prefetchedPosts.set(ticketUrl, {
              promise: ticketReq,
              expiresAt: Date.now() + 12_000,
            });
            void ticketReq.catch(() => {});
          }
        }
      })
      .catch(() => {});
  } catch {
    // ignore
  }
}

export function takePrefetchedSecureItem(key: string): Promise<string | null> | null {
  const pending = prefetchedSecureItems.get(key);
  if (pending === undefined) return null;
  prefetchedSecureItems.delete(key);
  return pending;
}

export function takePrefetchedDpopKeyMatches(): Promise<boolean> | null {
  const pending = prefetchedDpopKeyMatches;
  prefetchedDpopKeyMatches = null;
  return pending;
}

export function takePrefetchedNetworkState(): Promise<import("expo-network").NetworkState> | null {
  const pending = prefetchedNetworkState;
  prefetchedNetworkState = null;
  return pending;
}

export function takePrefetchedGet(url: string): Promise<Response> | null {
  const nativePrefetch = getNativePrefetch();
  if (nativePrefetch?.takePrefetchedGetSync) {
    const syncHit = nativePrefetch.takePrefetchedGetSync(url);
    if (syncHit !== null && syncHit !== undefined) {
      return Promise.resolve(makePrefetchedResponse(url, syncHit));
    }
    if (nativePrefetch.takePrefetchedGetAsync) {
      return nativePrefetch.takePrefetchedGetAsync(url).then((hit) => {
        if (!hit) throw new Error("native get prefetch miss");
        return makePrefetchedResponse(url, hit);
      });
    }
  }
  const entry = prefetchedGets.get(url);
  if (entry === undefined) return null;
  if (Date.now() > entry.expiresAt) {
    prefetchedGets.delete(url);
    return null;
  }
  return entry.promise.then((buffered) => makePrefetchedResponse(url, buffered));
}

export function hasPrefetchedPost(url: string): boolean {
  const nativePrefetch = getNativePrefetch();
  if (nativePrefetch?.hasPrefetchedPostSync && nativePrefetch.hasPrefetchedPostSync(url)) {
    return true;
  }
  const entry = prefetchedPosts.get(url);
  if (entry === undefined) return false;
  if (Date.now() > entry.expiresAt) {
    prefetchedPosts.delete(url);
    return false;
  }
  return true;
}

export function takePrefetchedPost(url: string): Promise<Response> | null {
  const nativePrefetch = getNativePrefetch();
  if (nativePrefetch?.takePrefetchedPostSync) {
    const syncHit = nativePrefetch.takePrefetchedPostSync(url);
    if (syncHit !== null && syncHit !== undefined) {
      return Promise.resolve(makePrefetchedResponse(url, syncHit));
    }
    if (nativePrefetch.hasPrefetchedPostSync?.(url) && nativePrefetch.takePrefetchedPostAsync) {
      return nativePrefetch.takePrefetchedPostAsync(url).then((hit) => {
        if (!hit) throw new Error("native post prefetch miss");
        return makePrefetchedResponse(url, hit);
      });
    }
  }
  const entry = prefetchedPosts.get(url);
  if (entry === undefined) return null;
  prefetchedPosts.delete(url);
  if (Date.now() > entry.expiresAt) {
    return null;
  }
  return entry.promise.then((buffered) => makePrefetchedResponse(url, buffered));
}

export function takePrefetchedUpgradeProof(htu: string, ticket: string): string | null {
  const nativePrefetch = getNativePrefetch();
  if (nativePrefetch?.takePrefetchedUpgradeProofSync) {
    const hit = nativePrefetch.takePrefetchedUpgradeProofSync(htu, ticket);
    if (typeof hit === "string" && hit.length > 0) {
      return hit;
    }
  }
  return null;
}

let liveRuntimeStarted = false;
let liveRuntimeInitialized = false;
const liveRuntimeListeners = new Set<() => void>();

let secondaryUiReady = false;
const secondaryUiListeners = new Set<() => void>();

function ensureLiveRuntimeState() {
  if (liveRuntimeInitialized) return;
  liveRuntimeInitialized = true;
  if (!getFastStartupCache().hasCachedShell) {
    liveRuntimeStarted = true;
    secondaryUiReady = true;
  }
}

export function triggerSecondaryUiReady(): void {
  ensureLiveRuntimeState();
  if (secondaryUiReady) return;
  secondaryUiReady = true;
  for (const listener of secondaryUiListeners) {
    listener();
  }
}

export function onSecondaryUiReady(listener: () => void): () => void {
  ensureLiveRuntimeState();
  if (secondaryUiReady) {
    listener();
    return () => {};
  }
  secondaryUiListeners.add(listener);
  return () => {
    secondaryUiListeners.delete(listener);
  };
}

export function useSecondaryUiReady(): boolean {
  ensureLiveRuntimeState();
  return useSyncExternalStore(
    (cb) => {
      secondaryUiListeners.add(cb);
      return () => {
        secondaryUiListeners.delete(cb);
      };
    },
    () => secondaryUiReady,
    () => secondaryUiReady,
  );
}

export function isLiveRuntimeStarted(): boolean {
  ensureLiveRuntimeState();
  return liveRuntimeStarted;
}

export function triggerLiveRuntimeStart(): void {
  ensureLiveRuntimeState();
  if (liveRuntimeStarted) return;
  liveRuntimeStarted = true;
  for (const listener of liveRuntimeListeners) {
    listener();
  }
}

export function onLiveRuntimeStart(listener: () => void): () => void {
  ensureLiveRuntimeState();
  if (liveRuntimeStarted) {
    listener();
    return () => {};
  }
  liveRuntimeListeners.add(listener);
  return () => {
    liveRuntimeListeners.delete(listener);
  };
}

export function useLiveRuntimeStarted(): boolean {
  ensureLiveRuntimeState();
  return useSyncExternalStore(
    (cb) => {
      liveRuntimeListeners.add(cb);
      return () => {
        liveRuntimeListeners.delete(cb);
      };
    },
    () => liveRuntimeStarted,
    () => liveRuntimeStarted,
  );
}

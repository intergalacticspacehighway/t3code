import {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItemBase,
  OrchestrationV2ThreadShell,
  RpcScopeAuthorization,
  withCompactShellStreamItemWire,
  WsOrchestrationV2SubscribeShellRpc,
  WsServerGetConfigRpc,
  WsServerProbeRpc,
  WsServerReportClientActivityRpc,
  WsSubscribeServerConfigRpc,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { RpcGroup, RpcSchema } from "effect/rpc";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";

import { sameData } from "../state/sameData.ts";

const decodeThreadShell = SchemaParser.decodeUnknownEffect(
  Schema.toCodecJson(OrchestrationV2ThreadShell),
);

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

/**
 * Fast-path decoder for wire `OrchestrationV2ThreadShell` rows: revives ISO timestamps directly
 * into `DateTime.Utc` without running Effect Schema AST validation on every field of 60+ rows on
 * Hermes. Returns null on any unexpected shape so full Schema decoding handles it cleanly.
 */
function tryFastDecodeThreadShell(wire: unknown): OrchestrationV2ThreadShell | null {
  if (typeof wire !== "object" || wire === null || Array.isArray(wire)) return null;
  const src = wire as Record<string, unknown>;
  if (
    typeof src.id !== "string" ||
    typeof src.projectId !== "string" ||
    typeof src.title !== "string" ||
    typeof src.hasActionableProposedPlan !== "boolean" ||
    typeof src.itemCount !== "number" ||
    typeof src.visibleItemCount !== "number"
  ) {
    return null;
  }
  // Bail out to full Schema decoding if fields with non-trivial transforms are present.
  if (src.opens !== undefined || src.tags !== undefined || src.limitRecovery !== undefined) {
    return null;
  }
  const out: Record<string, unknown> = { ...src };
  for (const key of THREAD_REQUIRED_DATE_KEYS) {
    const dt = reviveUtc(src[key]);
    if (dt === null) return null;
    out[key] = dt;
  }
  for (const key of THREAD_OPTIONAL_DATE_KEYS) {
    const value = src[key];
    if (value === undefined || value === null) continue;
    const dt = reviveUtc(value);
    if (dt === null) return null;
    out[key] = dt;
  }
  if (src.pendingRuntimeRequest !== null) {
    if (typeof src.pendingRuntimeRequest !== "object" || Array.isArray(src.pendingRuntimeRequest)) {
      return null;
    }
    const prr = src.pendingRuntimeRequest as Record<string, unknown>;
    const dt = reviveUtc(prr.createdAt);
    if (dt === null) return null;
    out.pendingRuntimeRequest = { ...prr, createdAt: dt };
  }
  if (src.latestVisibleMessage !== null) {
    if (typeof src.latestVisibleMessage !== "object" || Array.isArray(src.latestVisibleMessage)) {
      return null;
    }
    const lvm = src.latestVisibleMessage as Record<string, unknown>;
    const dt = reviveUtc(lvm.updatedAt);
    if (dt === null) return null;
    out.latestVisibleMessage = { ...lvm, updatedAt: dt };
  }
  if (src.titleRegeneration !== undefined && src.titleRegeneration !== null) {
    if (typeof src.titleRegeneration !== "object" || Array.isArray(src.titleRegeneration)) {
      return null;
    }
    const tr = src.titleRegeneration as Record<string, unknown>;
    const dt = reviveUtc(tr.startedAt);
    if (dt === null) return null;
    out.titleRegeneration = { ...tr, startedAt: dt };
  }
  if (src.lastTitleRegeneration !== undefined && src.lastTitleRegeneration !== null) {
    if (typeof src.lastTitleRegeneration !== "object" || Array.isArray(src.lastTitleRegeneration)) {
      return null;
    }
    const ltr = src.lastTitleRegeneration as Record<string, unknown>;
    const dt = reviveUtc(ltr.completedAt);
    if (dt === null) return null;
    out.lastTitleRegeneration = { ...ltr, completedAt: dt };
  }
  if (out.pendingBackgroundTasks === undefined) out.pendingBackgroundTasks = [];
  if (out.providerInstanceHistory === undefined) out.providerInstanceHistory = [];
  return out as unknown as OrchestrationV2ThreadShell;
}

// Covers every thread that updates while an agent runs; older entries only cost a redecode.
const REMEMBERED_THREAD_SHELLS = 64;
const lastDecodedThreadShells = new Map<
  unknown,
  { readonly wire: unknown; readonly thread: OrchestrationV2ThreadShell }
>();

/**
 * The server resends unchanged thread shells, and decoding one costs tens of milliseconds on a
 * mid-range phone. A payload equal to the last one for its thread reuses that decoded value, and
 * standard rows decode via the fast timestamp reviver before falling back to full Schema decoding.
 */
const ThreadShellReusingUnchanged = Schema.declareConstructor<
  OrchestrationV2ThreadShell,
  typeof OrchestrationV2ThreadShell.Encoded
>()(
  [],
  () => (wire, _ast, options) => {
    const id = Predicate.hasProperty(wire, "id") ? wire.id : undefined;
    const last = lastDecodedThreadShells.get(id);
    if (last !== undefined && sameData(last.wire, wire)) return Effect.succeed(last.thread);
    const fast = tryFastDecodeThreadShell(wire);
    if (fast !== null) {
      lastDecodedThreadShells.delete(id);
      lastDecodedThreadShells.set(id, { wire, thread: fast });
      if (lastDecodedThreadShells.size > REMEMBERED_THREAD_SHELLS) {
        lastDecodedThreadShells.delete(lastDecodedThreadShells.keys().next().value);
      }
      return Effect.succeed(fast);
    }
    return Effect.map(decodeThreadShell(wire, options), (thread) => {
      lastDecodedThreadShells.delete(id);
      lastDecodedThreadShells.set(id, { wire, thread });
      if (lastDecodedThreadShells.size > REMEMBERED_THREAD_SHELLS) {
        lastDecodedThreadShells.delete(lastDecodedThreadShells.keys().next().value);
      }
      return thread;
    });
  },
  // The wire value is already JSON, so the parser above receives it undecoded.
  { toCodecJson: () => undefined },
);

const FastShellSnapshot = Schema.Struct({
  ...OrchestrationV2ShellSnapshot.fields,
  threads: Schema.Array(ThreadShellReusingUnchanged),
  archivedThreads: Schema.Array(ThreadShellReusingUnchanged),
});

export const ShellStreamItem = withCompactShellStreamItemWire(
  OrchestrationV2ShellStreamItemBase.mapMembers((members) =>
    members.map((member) => {
      if ("thread" in member.fields && member.fields.thread === OrchestrationV2ThreadShell) {
        return Schema.Struct({ ...member.fields, thread: ThreadShellReusingUnchanged });
      }
      if ("snapshot" in member.fields && member.fields.snapshot === OrchestrationV2ShellSnapshot) {
        return Schema.Struct({ ...member.fields, snapshot: FastShellSnapshot });
      }
      return member;
    }),
  ),
);

export const WsOrchestrationV2SubscribeShellClientRpc = WsOrchestrationV2SubscribeShellRpc.setSuccess(
  RpcSchema.Stream(ShellStreamItem, WsOrchestrationV2SubscribeShellRpc.successSchema.error),
);

/**
 * Minimal startup RPC group so opening the WebSocket, subscribing to server config,
 * and streaming the shell does not eagerly evaluate the other 270+ RPC definitions.
 */
export const BootWsRpcClientGroup = RpcGroup.make(
  WsServerProbeRpc,
  WsServerGetConfigRpc,
  WsServerReportClientActivityRpc,
  WsSubscribeServerConfigRpc,
  WsOrchestrationV2SubscribeShellClientRpc,
).middleware(RpcScopeAuthorization);

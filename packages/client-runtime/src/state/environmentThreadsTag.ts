import type { RunId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

import type { ScopedThreadRef } from "../environment/index.ts";
import type * as ThreadHistoryController from "./threadHistoryController.ts";
import type { EnvironmentThreadState } from "./threadState.ts";

export class EnvironmentThreads extends Context.Service<
  EnvironmentThreads,
  {
    /** The thread's state, then each change, for as long as the stream runs. */
    readonly changes: (ref: ScopedThreadRef) => Stream.Stream<EnvironmentThreadState>;
    /**
     * Loads the open thread's earlier history, or with `workAnchorId` that fold's deferred work
     * pages; through `throughEntryId`, loads until that entry. `detach` takes a far-back target's
     * page alone, leaving a gap, and `gapSeamItemId` fills the gap before that row. A thread
     * nobody reads is a noop.
     */
    readonly loadEarlier: (
      ref: ScopedThreadRef,
      options?: {
        readonly throughEntryId?: string | undefined;
        readonly workAnchorId?: string | undefined;
        readonly detach?: boolean | undefined;
        readonly gapSeamItemId?: string | undefined;
        readonly runId?: RunId | null | undefined;
        readonly throughStart?: boolean | undefined;
      },
    ) => Effect.Effect<ThreadHistoryController.ThreadHistoryLoadEarlierResult>;
    /** Asks the server about the open thread's pending background items and settles them. */
    readonly reconcilePendingWork: (ref: ScopedThreadRef) => Effect.Effect<void>;
  }
>()("@t3tools/client-runtime/state/environmentThreads") {}

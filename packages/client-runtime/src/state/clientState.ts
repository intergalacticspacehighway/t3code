import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as AssetUrlMinter from "./assetUrlMinter.ts";
import * as EnvironmentServers from "./environmentServers.ts";
import * as EnvironmentShells from "./environmentShells.ts";
import { layer as environmentThreadsLayer } from "./environmentThreads.ts";
import { EnvironmentThreads } from "./environmentThreadsTag.ts";
import * as ProjectFaviconUrls from "./projectFaviconUrls.ts";
import * as PullRequestRefreshes from "./pullRequestRefreshes.ts";
import * as ThreadCommandQueue from "./threadCommandQueue.ts";
import * as VcsStatuses from "./vcsStatuses.ts";

let prewarmEnvironmentThreadsFn: (() => void) | null = null;

/**
 * Triggers background materialization of the lazy `EnvironmentThreads` layer after the initial
 * Home route has painted and settled, eliminating the first-thread-tap layer build stall.
 */
export function prewarmEnvironmentThreads(): void {
  prewarmEnvironmentThreadsFn?.();
}

/**
 * Lazily materializes `EnvironmentThreads` (and its 2,000-line projection/detail graph) on first
 * thread open instead of eagerly evaluating it while the Home thread list connects.
 */
const lazyEnvironmentThreadsLayer: typeof environmentThreadsLayer = Layer.effect(
  EnvironmentThreads,
  Effect.gen(function* () {
    const context = yield* Effect.context<Layer.Services<typeof environmentThreadsLayer>>();
    const scope = yield* Scope.Scope;
    let resolved: EnvironmentThreads["Service"] | null = null;
    let building: Deferred.Deferred<EnvironmentThreads["Service"]> | null = null;

    const getService = (): Effect.Effect<EnvironmentThreads["Service"]> => {
      if (resolved !== null) return Effect.succeed(resolved);
      return Effect.suspend(() => {
        if (resolved !== null) return Effect.succeed(resolved);
        if (building !== null) return Deferred.await(building);
        const deferred = Deferred.makeUnsafe<EnvironmentThreads["Service"]>();
        building = deferred;
        // Named import so Metro inlineRequires defers loading environmentThreads.ts until first thread open.
        return Layer.buildWithScope(environmentThreadsLayer, scope).pipe(
          Effect.provideContext(context),
          Effect.map((built) => Context.get(built, EnvironmentThreads)),
          Effect.tap((svc) =>
            Effect.sync(() => {
              resolved = svc;
            }),
          ),
          Effect.tap((svc) => Deferred.succeed(deferred, svc)),
          Effect.onExit((exit) =>
            Exit.isFailure(exit)
              ? Effect.sync(() => {
                  if (building === deferred) building = null;
                }).pipe(Effect.andThen(Deferred.done(deferred, exit)))
              : Effect.void,
          ),
        );
      });
    };

    const prewarm = () => {
      if (resolved !== null || building !== null) return;
      Effect.runFork(getService().pipe(Effect.ignore));
    };
    prewarmEnvironmentThreadsFn = prewarm;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (prewarmEnvironmentThreadsFn === prewarm) prewarmEnvironmentThreadsFn = null;
      }),
    );

    return EnvironmentThreads.of({
      changes: (ref) => Stream.unwrap(Effect.map(getService(), (svc) => svc.changes(ref))),
      loadEarlier: (ref, options) =>
        Effect.flatMap(getService(), (svc) => svc.loadEarlier(ref, options)),
      reconcilePendingWork: (ref) =>
        Effect.flatMap(getService(), (svc) => svc.reconcilePendingWork(ref)),
    });
  }),
) as typeof environmentThreadsLayer;

/** The client's sync engines, one per environment or thread, shared by every atom over them. */
export const layer = (subscription?: EnvironmentServers.ServerConfigSubscriptionOptions) =>
  Layer.mergeAll(
    ThreadCommandQueue.layer.pipe(Layer.provideMerge(EnvironmentShells.layer)),
    lazyEnvironmentThreadsLayer,
    EnvironmentServers.layer(subscription),
    VcsStatuses.layer,
    PullRequestRefreshes.layer,
    ProjectFaviconUrls.layer.pipe(Layer.provideMerge(AssetUrlMinter.layer)),
  );

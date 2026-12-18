import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import type { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import type * as Dpop from "../features/cloud/dpop";
import type * as ManagedRelayLayer from "../features/cloud/managedRelayLayer";
import type * as Tracing from "../features/observability/tracing";
import type * as NativeWebSocket from "../native/nativeWebSocket";
import type * as Persistence from "../persistence/layer";
import { disposeOnFoundationReplace, type FoundationHotModule } from "./foundation-fast-refresh";

declare const module: { readonly hot?: FoundationHotModule } | undefined;

type RuntimeLayerSource =
  | ReturnType<typeof ManagedRelayLayer.layer>
  | typeof NativeWebSocket.layer
  | typeof Dpop.layer
  | ReturnType<typeof layerRemoteHttpClient>
  | typeof Persistence.layer
  | typeof Tracing.layer;

function buildLayerRuntime(): Layer.Layer<
  Layer.Success<RuntimeLayerSource>,
  Layer.Error<RuntimeLayerSource>
> {
  const { layerRemoteHttpClient: makeHttpClient } =
    require("@t3tools/client-runtime/rpc") as typeof import("@t3tools/client-runtime/rpc");
  const DpopMod = require("../features/cloud/dpop") as typeof import("../features/cloud/dpop");
  const ManagedRelayMod =
    require("../features/cloud/managedRelayLayer") as typeof import("../features/cloud/managedRelayLayer");
  const { hasTracingPublicConfig, resolveCloudPublicConfig } =
    require("../features/cloud/publicConfig") as typeof import("../features/cloud/publicConfig");
  const NativeWebSocketMod =
    require("../native/nativeWebSocket") as typeof import("../native/nativeWebSocket");
  const PersistenceMod =
    require("../persistence/layer") as typeof import("../persistence/layer");
  const { isProtectedDataAvailableSync, whenProtectedDataAvailable } =
    require("./protectedData") as typeof import("./protectedData");

  const { takePrefetchedGet, takePrefetchedPost } =
    require("../persistence/fast-startup-cache") as typeof import("../persistence/fast-startup-cache");
  const prefetchAwareFetch: typeof fetch = (input, init) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (method === "GET") {
      const prefetched = takePrefetchedGet(url);
      if (prefetched !== null) {
        return prefetched.catch(() => fetch(input, init));
      }
    } else if (method === "POST") {
      const prefetched = takePrefetchedPost(url);
      if (prefetched !== null) {
        return prefetched.catch(() => fetch(input, init));
      }
    }
    return fetch(input, init);
  };

  const cloudConfig = resolveCloudPublicConfig();
  const relayUrl = cloudConfig.relay.url ?? "http://relay.invalid";
  const layerHttpClient = makeHttpClient(prefetchAwareFetch);
  const layerTracing = hasTracingPublicConfig(cloudConfig)
    ? (
        require("../features/observability/tracing") as typeof import("../features/observability/tracing")
      ).layer.pipe(Layer.provide(layerHttpClient))
    : (Layer.empty as unknown as typeof Tracing.layer);

  return Layer.merge(ManagedRelayMod.layer(relayUrl), NativeWebSocketMod.layer).pipe(
    Layer.provideMerge(DpopMod.layer),
    Layer.provideMerge(layerHttpClient),
    Layer.provideMerge(layerTracing),
    Layer.provideMerge(PersistenceMod.layer),
    // These layers read the keychain and the database while they build, and a
    // failed build is kept for the life of the process.
    Layer.provide(
      Layer.effectDiscard(
        Effect.suspend(() =>
          isProtectedDataAvailableSync() ? Effect.void : Effect.promise(whenProtectedDataAvailable),
        ),
      ),
    ),
  );
}

const layerRuntime: Layer.Layer<
  Layer.Success<RuntimeLayerSource>,
  Layer.Error<RuntimeLayerSource>
> = Layer.suspend(buildLayerRuntime);

export const runtime: ManagedRuntime.ManagedRuntime<
  Layer.Success<RuntimeLayerSource>,
  Layer.Error<RuntimeLayerSource>
> = ManagedRuntime.make(layerRuntime);

export const layer: Layer.Layer<
  Layer.Success<RuntimeLayerSource>,
  Layer.Error<RuntimeLayerSource>
> = Layer.effectContext(runtime.contextEffect);

disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, () =>
  runtime.dispose(),
);

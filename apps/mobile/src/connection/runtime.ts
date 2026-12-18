import * as ClientState from "@t3tools/client-runtime/state/client-state";
import { Connection } from "@t3tools/client-runtime/connection";
import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import * as ShellSnapshotLoader from "@t3tools/client-runtime/state/shell-snapshot-http";
import * as PullRequestDiffLoader from "@t3tools/client-runtime/state/pull-request-diff-http";
import * as BoundedThreadSnapshotLoader from "@t3tools/client-runtime/state/bounded-thread-snapshot-http";
import * as ThreadHistoryController from "@t3tools/client-runtime/state/thread-history-controller";
import { Platform } from "react-native";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";

import type { FoundationHotModule } from "../lib/foundation-fast-refresh";
import { hotSwappableAtomRuntime } from "../lib/hot-swappable-atom-runtime";
import * as Runtime from "../lib/runtime";
import { appAtomRegistry } from "../state/atom-registry";
import * as BackgroundActivity from "./background-activity";
import * as ConnectionPlatform from "./platform";

declare const module: { readonly hot?: FoundationHotModule } | undefined;

// Defer evaluating the connection/RPC/contracts graph until the runtime is first mounted
// (after Home paints cached rows from fast-startup-cache).
const serverConfigOptions = {
  omitKeybindings: true,
  sparseSettings: true,
  usageLimitSources: true,
  hostPressure: true,
  usageLimitsCommand: true,
  providerCatalogsOnDemand: true,
  providerCatalogDigests: true,
  providerStatusDeltas: true,
  modelCapabilityProfiles: true,
};

function buildLayerConnection() {
  const layerProvidedConnectionPlatform = ConnectionPlatform.layer.pipe(
    Layer.provide(Runtime.layer),
  );

  const layerSnapshotLoader = Layer.mergeAll(
    PullRequestDiffLoader.layer,
    BoundedThreadSnapshotLoader.layer,
    ShellSnapshotLoader.layer,
    ThreadHistoryController.layer,
    Layer.succeed(ClientCapabilities.TimelineHistoryGaps, true),
  );

  const layerClientState = ClientState.layer();

  const layerProvidedClientConnection = layerClientState.pipe(
    Layer.provideMerge(layerSnapshotLoader),
    Layer.provideMerge(
      Connection.layerWithOptions({
        routeOrder: Platform.OS === "android" ? "saved" : "responsive",
        ...serverConfigOptions,
        directWebSocketHeaders: Platform.OS === "android",
        pingInterval: "10 seconds",
      }),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        Runtime.layer,
        layerProvidedConnectionPlatform,
        BackgroundActivity.layerObserver,
      ),
    ),
  );

  const out = BackgroundActivity.layerReporter.pipe(
    Layer.provideMerge(layerProvidedClientConnection),
  );
  return out;
}

type ConnectionLayer = ReturnType<typeof buildLayerConnection>;

const layerConnection: ConnectionLayer = Layer.suspend(buildLayerConnection);

export const connectionAtomRuntime: Atom.AtomRuntime<
  Layer.Success<ConnectionLayer>,
  Layer.Error<ConnectionLayer>
> = hotSwappableAtomRuntime({
  id: "t3.mobile.connection-runtime",
  hotModule: typeof module === "undefined" ? undefined : module.hot,
  registry: appAtomRegistry,
  layer: layerConnection,
});

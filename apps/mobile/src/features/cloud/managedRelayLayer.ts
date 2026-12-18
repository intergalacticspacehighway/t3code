import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { RelayMobileClientId } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { hasPrefetchedPost, takePrefetchedUpgradeProof } from "../../persistence/fast-startup-cache";
import { loadOrCreateProofKey } from "./dpop";
import { managedRelayAccessTokenStore } from "./managedRelayTokenStore";

const baseLayerRelayDpopSigner = DpopProof.layerSigner({
  keyStore: "expo-secure-store",
  loadOrCreateKey: loadOrCreateProofKey(),
});

// Reuse startup-prefetched DPoP proofs (ticket POST + WebSocket upgrade GET) when available.
const layerRelayDpopSigner = Layer.effect(
  ManagedRelay.ManagedRelayDpopSigner,
  Effect.gen(function* () {
    const signer = yield* ManagedRelay.ManagedRelayDpopSigner;
    return ManagedRelay.ManagedRelayDpopSigner.of({
      thumbprint: signer.thumbprint,
      createProof: (input) => {
        if (input.method === "POST" && hasPrefetchedPost(input.url)) {
          return Effect.succeed("prefetched");
        }
        if (input.method === "GET" && input.accessToken) {
          const prefetched = takePrefetchedUpgradeProof(input.url, input.accessToken);
          if (prefetched !== null) {
            return Effect.succeed(prefetched);
          }
        }
        return signer.createProof(input);
      },
    });
  }),
).pipe(Layer.provide(baseLayerRelayDpopSigner));

export const layer = (relayUrl: string) =>
  ManagedRelay.layer({
    relayUrl,
    clientId: RelayMobileClientId,
    accessTokenStore: managedRelayAccessTokenStore,
  }).pipe(Layer.provideMerge(layerRelayDpopSigner));

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { RpcClient, RpcSchema } from "effect/rpc";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { BootWsRpcClientGroup } from "./bootClientGroup.ts";
import { WsRpcClientGroup } from "./clientGroup.ts";

type FullRpcClientFactory = ReturnType<typeof RpcClient.make<typeof WsRpcClientGroup.requests>>;
export type WsRpcProtocolClient =
  FullRpcClientFactory extends Effect.Effect<infer Client, any, any> ? Client : never;

/**
 * Builds the 5-RPC boot client immediately and materializes the full 279-RPC client lazily on
 * first non-boot RPC access (sharing the exact same WebSocket Protocol and Scope).
 */
export const makeWsRpcProtocolClient: Effect.Effect<
  WsRpcProtocolClient,
  never,
  RpcClient.Protocol | Scope.Scope
> = Effect.gen(function* () {
  const protocol = yield* RpcClient.Protocol;
  const scope = yield* Scope.Scope;
  const bootClient = yield* RpcClient.make(BootWsRpcClientGroup);

  let fullClientResolved: WsRpcProtocolClient | null = null;
  let fullClientDeferred: Deferred.Deferred<WsRpcProtocolClient> | null = null;
  const lazyMethods = new Map<string, (...args: ReadonlyArray<unknown>) => unknown>();

  const getFullClient = (): Effect.Effect<WsRpcProtocolClient> => {
    if (fullClientResolved !== null) return Effect.succeed(fullClientResolved);
    return Effect.suspend(() => {
      if (fullClientResolved !== null) return Effect.succeed(fullClientResolved);
      if (fullClientDeferred !== null) return Deferred.await(fullClientDeferred);
      const deferred = Deferred.makeUnsafe<WsRpcProtocolClient>();
      fullClientDeferred = deferred;
      return RpcClient.make(WsRpcClientGroup).pipe(
        Effect.provideService(RpcClient.Protocol, protocol),
        Effect.provideService(Scope.Scope, scope),
        Effect.tap((client) =>
          Effect.sync(() => {
            fullClientResolved = client as WsRpcProtocolClient;
          }),
        ),
        Effect.tap((client) => Deferred.succeed(deferred, client as WsRpcProtocolClient)),
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? Effect.sync(() => {
                if (fullClientDeferred === deferred) fullClientDeferred = null;
              }).pipe(Effect.andThen(Deferred.done(deferred, exit)))
            : Effect.void,
        ),
      ) as Effect.Effect<WsRpcProtocolClient>;
    });
  };

  return new Proxy(bootClient as unknown as WsRpcProtocolClient, {
    get(target, prop, receiver) {
      if (typeof prop !== "string" || prop in target || prop === "then") {
        return Reflect.get(target, prop, receiver);
      }
      if (fullClientResolved !== null) {
        return Reflect.get(fullClientResolved, prop);
      }
      const cached = lazyMethods.get(prop);
      if (cached !== undefined) return cached;
      // Only referenced here so Metro inlineRequires defers loading WsRpcClientGroup / rpc.ts.
      const rpc = WsRpcClientGroup.requests.get(prop);
      if (rpc === undefined) return undefined;
      const isStream = RpcSchema.isStreamSchema(rpc.successSchema);
      const wrapper = (...args: ReadonlyArray<unknown>) => {
        if (fullClientResolved !== null) {
          return (
            fullClientResolved as Record<string, (...a: ReadonlyArray<unknown>) => unknown>
          )[prop]!(...args);
        }
        if (isStream) {
          return Stream.unwrap(
            Effect.map(getFullClient(), (client) =>
              (
                client as Record<
                  string,
                  (...a: ReadonlyArray<unknown>) => Stream.Stream<unknown, unknown>
                >
              )[prop]!(...args),
            ),
          );
        }
        return Effect.flatMap(getFullClient(), (client) =>
          (
            client as Record<
              string,
              (...a: ReadonlyArray<unknown>) => Effect.Effect<unknown, unknown>
            >
          )[prop]!(...args),
        );
      };
      lazyMethods.set(prop, wrapper);
      return wrapper;
    },
  });
});

// A server busy for a few seconds stops answering pings. Allow 15 seconds
// without any frame before dropping the socket.
export const PING_TIMEOUT = "15 seconds";

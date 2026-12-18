import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";

export const layer: Layer.Layer<Socket.WebSocketConstructor> = Layer.succeed(
  Socket.WebSocketConstructor,
  (url, options) => {
    const protocols = options?.protocols;
    const headers = options?.headers;
    const ws =
      headers !== undefined && Object.keys(headers).length > 0
        ? new (globalThis.WebSocket as unknown as new (
            url: string,
            protocols?: string | ReadonlyArray<string>,
            opts?: { readonly headers?: Readonly<Record<string, string>> },
          ) => Socket.WebSocketLike)(url, protocols, { headers })
        : protocols !== undefined
          ? new globalThis.WebSocket(url, protocols as string | string[])
          : new globalThis.WebSocket(url);
    return ws;
  },
);

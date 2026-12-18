import {
  ORCHESTRATION_V2_WS_METHODS,
  RpcScopeAuthorization,
  WsRpcGroup,
} from "@t3tools/contracts";

import { WsOrchestrationV2SubscribeShellClientRpc } from "./bootClientGroup.ts";


/** `WsRpcGroup` as the client decodes it: shell stream thread updates reuse unchanged decodes. */
export const WsRpcClientGroup = WsRpcGroup.omit(ORCHESTRATION_V2_WS_METHODS.subscribeShell)
  .add(WsOrchestrationV2SubscribeShellClientRpc)
  .middleware(RpcScopeAuthorization);

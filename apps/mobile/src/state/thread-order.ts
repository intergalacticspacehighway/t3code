import { useAtomValue } from "@effect/atom-react";
import {
  createPendingThreadOrderHold,
  type PendingThreadOrder,
} from "@t3tools/client-runtime/state/thread-order-hold";
import { Atom } from "effect/reactivity";

import { useSecondaryUiReady } from "../persistence/fast-startup-cache";
import { appAtomRegistry } from "./atom-registry";
import { environmentServerConfigsAtom } from "./server";
import { steadyNavigationThreadShellsAtom } from "./threads";
import { queuedThreadKeysAtom } from "./use-thread-outbox";

export const threadArrangementOpenAtom = Atom.make(false).pipe(Atom.keepAlive);

export const threadDropBusyAtom = Atom.make(false).pipe(Atom.keepAlive);

const EMPTY_PENDING_ORDER_ATOM = Atom.make<PendingThreadOrder | null>(null);

type PendingThreadOrderHold = ReturnType<typeof createPendingThreadOrderHold>;

let cachedHold: PendingThreadOrderHold | null = null;

function ensurePendingThreadOrderHold(): PendingThreadOrderHold {
  if (cachedHold !== null) return cachedHold;
  cachedHold = createPendingThreadOrderHold({
    registry: appAtomRegistry,
    threadsAtom: steadyNavigationThreadShellsAtom,
    serverConfigsAtom: environmentServerConfigsAtom,
    queuedThreadKeysAtom,
    label: "mobile:pending-thread-order",
  });
  return cachedHold;
}

export function getPendingThreadOrder(): PendingThreadOrder | null {
  return cachedHold === null ? null : cachedHold.getPendingThreadOrder();
}

export function beginPendingThreadOrder(
  ...args: Parameters<PendingThreadOrderHold["beginPendingThreadOrder"]>
): ReturnType<PendingThreadOrderHold["beginPendingThreadOrder"]> {
  return ensurePendingThreadOrderHold().beginPendingThreadOrder(...args);
}

export function usePendingThreadOrder(): PendingThreadOrder | null {
  const secondaryUiReady = useSecondaryUiReady();
  return useAtomValue(
    secondaryUiReady ? ensurePendingThreadOrderHold().pendingThreadOrderAtom : EMPTY_PENDING_ORDER_ATOM,
  );
}

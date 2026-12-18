import { createContext, use, useSyncExternalStore } from "react";

const MAX_LAZY_ACTIVE_SWIPE_ROWS = 3;

/**
 * Keeps rows dormant as lightweight native views during cold start and vertical scrolling,
 * activating swipe gestures lazily when the user initiates a horizontal drag on a row.
 */
export function createSwipeRowActivation() {
  let activeKeys = new Set<string>();
  const activeOrder: string[] = [];
  // Turning a row's swipe gesture off ends a swipe in progress, so changes
  // wait until every finger that started on the list has lifted.
  const listTouches = new Set<string>();
  let pendingKeys: ReadonlyArray<string> | null = null;
  const listeners = new Set<() => void>();
  const apply = (keys: ReadonlyArray<string>) => {
    if (keys.length === activeKeys.size && keys.every((key) => activeKeys.has(key))) return;
    activeKeys = new Set(keys);
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    isActive: (key: string) => activeKeys.has(key),
    activate(keys: ReadonlyArray<string>) {
      if (listTouches.size > 0) pendingKeys = keys;
      else apply(keys);
    },
    activateOne(key: string) {
      if (activeKeys.has(key)) return;
      const existing = activeOrder.indexOf(key);
      if (existing >= 0) activeOrder.splice(existing, 1);
      activeOrder.push(key);
      while (activeOrder.length > MAX_LAZY_ACTIVE_SWIPE_ROWS) {
        activeOrder.shift();
      }
      apply(activeOrder);
    },
    trackTouches(started: ReadonlyArray<string>, onScreen: ReadonlyArray<string>) {
      for (const id of started) listTouches.add(id);
      for (const id of listTouches) if (!onScreen.includes(id)) listTouches.delete(id);
      if (listTouches.size > 0 || pendingKeys === null) return;
      const keys = pendingKeys;
      pendingKeys = null;
      apply(keys);
    },
  };
}

export type SwipeRowActivation = ReturnType<typeof createSwipeRowActivation>;

export const SwipeRowActivationContext = createContext<SwipeRowActivation | null>(null);

const subscribeNever = () => () => {};

export function useSwipeRowDormant(key: string | undefined): boolean {
  const activation = use(SwipeRowActivationContext);
  return useSyncExternalStore(
    activation?.subscribe ?? subscribeNever,
    () => activation !== null && key !== undefined && !activation.isActive(key),
  );
}

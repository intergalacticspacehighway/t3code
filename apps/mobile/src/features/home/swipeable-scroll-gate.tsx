import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import { setListScrolling } from "../../lib/list-scroll-activity";
import { SwipeRowActivationContext, type SwipeRowActivation } from "./swipe-row-activation";

export interface SwipeableScrollGateStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getEnabled: () => boolean;
}

const ALWAYS_ENABLED_STORE: SwipeableScrollGateStore = {
  subscribe: () => () => {},
  getEnabled: () => true,
};

/** Keep the scroll gate in an external store so scroll start/stop never re-renders HomeScreen or rows. */
export const SwipeableScrollGateContext =
  createContext<SwipeableScrollGateStore>(ALWAYS_ENABLED_STORE);

export function useSwipeableScrollGateEnabled(active = true): boolean {
  const store = use(SwipeableScrollGateContext);
  return useSyncExternalStore(
    active ? store.subscribe : ALWAYS_ENABLED_STORE.subscribe,
    active ? store.getEnabled : ALWAYS_ENABLED_STORE.getEnabled,
    ALWAYS_ENABLED_STORE.getEnabled,
  );
}

export function SwipeableScrollGateProvider(props: {
  readonly enabled: boolean | SwipeableScrollGateStore;
  readonly activation?: SwipeRowActivation;
  readonly children: ReactNode;
}) {
  const store = useMemo<SwipeableScrollGateStore>(() => {
    if (typeof props.enabled !== "boolean") return props.enabled;
    const val = props.enabled;
    return {
      subscribe: () => () => {},
      getEnabled: () => val,
    };
  }, [props.enabled]);
  return (
    <SwipeableScrollGateContext.Provider value={store}>
      <SwipeRowActivationContext value={props.activation ?? null}>
        {props.children}
      </SwipeRowActivationContext>
    </SwipeableScrollGateContext.Provider>
  );
}

/** Trackpads can start pans mid-momentum, bypassing failOffsetY; disable swipes during vertical scrolls. */
export function useSwipeableScrollGate(options?: {
  readonly onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  readonly onScrollBeginDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  readonly onScrollSettled?: () => void;
}) {
  const gateActiveRef = useRef(false);
  const listenersRef = useRef(new Set<() => void>());
  const draggingRef = useRef(false);
  const momentumRef = useRef(false);
  const dragStartYRef = useRef(0);
  const scrollOwnerRef = useRef({});
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const externalOnScroll = options?.onScroll;
  const externalOnScrollBeginDrag = options?.onScrollBeginDrag;
  const externalOnScrollSettled = options?.onScrollSettled;

  const gateStore = useMemo<SwipeableScrollGateStore>(
    () => ({
      subscribe: (listener) => {
        listenersRef.current.add(listener);
        return () => {
          listenersRef.current.delete(listener);
        };
      },
      getEnabled: () => !gateActiveRef.current,
    }),
    [],
  );

  const update = useCallback((next: boolean) => {
    if (gateActiveRef.current !== next) {
      gateActiveRef.current = next;
      for (const listener of listenersRef.current) listener();
    }
  }, []);
  const clearSettle = useCallback(() => {
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);
  const settleScroll = useCallback(() => {
    clearSettle();
    momentumRef.current = false;
    update(false);
    setListScrolling(false, scrollOwnerRef.current);
    externalOnScrollSettled?.();
  }, [clearSettle, externalOnScrollSettled, update]);
  const scheduleSettle = useCallback(
    (delayMs: number) => {
      clearSettle();
      settleTimerRef.current = setTimeout(settleScroll, delayMs);
    },
    [clearSettle, settleScroll],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the scroll settle timer and active scroll gate on unmount
  useEffect(
    () => () => {
      clearSettle();
      setListScrolling(false, scrollOwnerRef.current);
    },
    [clearSettle],
  );

  const onScrollBeginDrag = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      draggingRef.current = true;
      momentumRef.current = false;
      dragStartYRef.current = event.nativeEvent.contentOffset.y;
      clearSettle();
      setListScrolling(true, scrollOwnerRef.current);
      externalOnScrollBeginDrag?.(event);
    },
    [clearSettle, externalOnScrollBeginDrag],
  );
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (
        draggingRef.current &&
        !gateActiveRef.current &&
        Math.abs(event.nativeEvent.contentOffset.y - dragStartYRef.current) > 4
      ) {
        update(true);
      }
      if (momentumRef.current) {
        // Guard against platforms dropping onMomentumScrollEnd after overscroll or list updates.
        scheduleSettle(400);
      }
      externalOnScroll?.(event);
    },
    [externalOnScroll, scheduleSettle, update],
  );
  const onScrollEndDrag = useCallback(() => {
    draggingRef.current = false;
    scheduleSettle(160);
  }, [scheduleSettle]);
  const onMomentumScrollBegin = useCallback(() => {
    momentumRef.current = true;
    setListScrolling(true, scrollOwnerRef.current);
    scheduleSettle(400);
  }, [scheduleSettle]);
  const onMomentumScrollEnd = useCallback(() => {
    settleScroll();
  }, [settleScroll]);

  return {
    swipeEnabled: gateStore,
    scrollGateHandlers: {
      onScroll,
      onScrollBeginDrag,
      onScrollEndDrag,
      onMomentumScrollBegin,
      onMomentumScrollEnd,
    },
  };
}

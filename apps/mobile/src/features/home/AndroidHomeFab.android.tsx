import {
  use,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import {
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { ScrollComposeButton } from "../../components/ScrollComposeButton.android";
import {
  androidHomeFabPosition,
  type AndroidHomeFabLayout as SharedAndroidHomeFabLayout,
} from "./AndroidHomeFab.shared";
import { useFastHasConnections } from "../../state/fast-workspace-connections";
import { FabScrollContext, FabSuppressionContext, FabTopContext } from "./FabScrollContext";
import { updateFabScroll } from "./fab-scroll";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import {
  WorkspaceTabsContext,
  useWorkspaceTabControls,
} from "../layout/workspace/WorkspaceTabsContext";
import {
  FLOATING_TABS,
  floatingTabsBarWidth,
  floatingTabsComposePosition,
  floatingTabsMetrics,
} from "../layout/workspace/floating-workspace-tabs";
import { useEnabledNavigationTabs } from "../layout/workspace/navigation-tabs";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import {
  useAppearancePreferences,
  useAndroidFloatingTabs,
} from "../settings/appearance/AppearancePreferencesProvider";

interface ExpandedStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly get: () => boolean;
}

function AndroidScrollFabButton(props: {
  readonly store: ExpandedStore;
  readonly floatingTabsEnabled: boolean;
  readonly size: number;
  readonly className?: string;
  readonly style?: ComponentProps<typeof ScrollComposeButton>["style"];
  readonly onPress: () => void;
}) {
  const expanded = useSyncExternalStore(props.store.subscribe, props.store.get, props.store.get);
  return (
    <ScrollComposeButton
      size={props.size}
      expanded={props.floatingTabsEnabled ? false : expanded}
      className={props.className}
      style={props.style}
      onPress={props.onPress}
    />
  );
}

export function AndroidHomeFabLayout(props: ComponentProps<typeof SharedAndroidHomeFabLayout>) {
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const insets = useSafeAreaInsets();
  const { appearance } = useAppearancePreferences();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [layoutWidth, setLayoutWidth] = useState<number | null>(windowWidth);
  const hasConnections = useFastHasConnections();
  const { scale, fabSize } = useAndroidControlSizing();
  const enabledTabs = useEnabledNavigationTabs();
  const floatingWidth = props.paneWidth ?? layoutWidth;
  const barWidth =
    floatingWidth === null ? undefined : floatingTabsBarWidth(floatingWidth, insets.left);
  const size = floatingTabsEnabled
    ? floatingTabsMetrics(enabledTabs.length + 1, scale, fabSize, barWidth).height
    : fabSize;
  const workspace = useWorkspaceTabControls();
  const keyboardVisible = useSoftKeyboardShowing();
  const scrollState = useRef({ anchor: 0, expanded: true });
  const expandedListeners = useRef(new Set<() => void>());
  const expandedStore = useMemo<ExpandedStore>(
    () => ({
      subscribe: (listener) => {
        expandedListeners.current.add(listener);
        return () => {
          expandedListeners.current.delete(listener);
        };
      },
      get: () => scrollState.current.expanded,
    }),
    [],
  );
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const next = updateFabScroll(
      scrollState.current,
      contentOffset.y,
      contentSize.height - layoutMeasurement.height,
    );
    const changed = next.expanded !== scrollState.current.expanded;
    scrollState.current = next;
    if (changed) {
      for (const listener of expandedListeners.current) listener();
    }
  }, []);

  const parentAcquireSuppression = use(FabSuppressionContext);
  const [suppressedCount, setSuppressedCount] = useState(0);
  const acquireSuppression = useCallback(() => {
    let released = false;
    setSuppressedCount((count) => count + 1);
    return () => {
      if (released) return;
      released = true;
      setSuppressedCount((count) => Math.max(0, count - 1));
    };
  }, []);
  const suppressionContext = props.disabled ? parentAcquireSuppression : acquireSuppression;

  const active = !props.disabled;
  const fabActive =
    active &&
    suppressedCount === 0 &&
    (!props.sidebar || floatingTabsEnabled) &&
    hasConnections;
  const showFab = fabActive && !keyboardVisible && floatingWidth !== null;
  const fabPosition = androidHomeFabPosition(insets.bottom, props.sidebar);
  const bottomClearance = floatingTabsEnabled
    ? insets.bottom + FLOATING_TABS.bottom + FLOATING_TABS.edge + size
    : Math.max(workspace?.bottomClearance ?? 0, fabPosition.bottom + size + 16);
  const context = useMemo(
    () =>
      active && (floatingTabsEnabled || fabActive) && workspace
        ? { ...workspace, bottomClearance }
        : workspace,
    [active, floatingTabsEnabled, fabActive, workspace, bottomClearance],
  );
  // Floating navigation already reports its row, FAB included, through bottomClearance.
  const fabTop = fabActive && !floatingTabsEnabled ? fabPosition.bottom + size : undefined;
  const contentInsets =
    active && props.reserveSafeAreaBottom
      ? floatingTabsEnabled
        ? { ...insets, bottom: bottomClearance }
        : fabActive
          ? { ...insets, bottom: Math.max(insets.bottom, fabPosition.bottom + size) }
          : insets
      : insets;

  // Remount only the FAB when its font or pane changes to clear the cached expanded width.
  // Floating navigation shares this row; Material split views put New thread in the rail.
  return (
    <View
      className="flex-1"
      onLayout={(event) => {
        const nextWidth = event.nativeEvent.layout.width;
        setLayoutWidth((prev) => (prev === nextWidth ? prev : nextWidth));
      }}
    >
      <WorkspaceTabsContext value={context}>
        <FabScrollContext value={onScroll}>
          <FabTopContext value={fabTop}>
            <FabSuppressionContext value={suppressionContext}>
              <SafeAreaInsetsContext value={contentInsets}>{props.children}</SafeAreaInsetsContext>
            </FabSuppressionContext>
          </FabTopContext>
        </FabScrollContext>
      </WorkspaceTabsContext>
      {showFab ? (
        <AndroidScrollFabButton
          key={`${appearance.baseFontSize}:${fontScale}:${floatingWidth}`}
          store={expandedStore}
          floatingTabsEnabled={floatingTabsEnabled}
          size={size}
          className="absolute"
          style={
            floatingTabsEnabled
              ? floatingTabsComposePosition(insets.bottom, size, props.paneWidth)
              : fabPosition
          }
          onPress={props.onStartNewTask}
        />
      ) : null}
    </View>
  );
}

import { useGT } from "gt-react-native";
import { AndroidHomeFabLayout } from "../home/AndroidHomeFab";
import { WorkspaceColumnsRendererContext } from "./workspace-presentation-context";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import type { EdgeInsets } from "react-native-safe-area-context";
import { useEffect, useRef, type ReactNode } from "react";
import { BackHandler, Platform, Pressable, View } from "react-native";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import type { WorkspaceLayout, WorkspacePaneLayout } from "../../lib/layout";
import {
  AndroidWorkspaceNavigation,
  FloatingWorkspaceTabs,
} from "./workspace/AndroidWorkspaceNavigation";
import { RenderErrorBoundary, RenderFailureView } from "../../components/RenderErrorBoundary";
import { PaneContext } from "../../components/ui/Pane";
import { WORKSPACE_PANE_TIMING } from "./workspace-pane-animation";
import { WorkspaceInspectorPane } from "./workspace-inspector-pane";
import type { InspectorContent } from "./inspector-panes";
import {
  WorkspaceContentWidthContext,
  WorkspaceSettledContentWidthContext,
} from "./workspace-content-width";
import { AndroidHingeObserver } from "../../native/AndroidHingeObserver";
import type { VerticalHinge } from "../../lib/layout";
import { rootStackState } from "../../lib/root-stack-reset";
import { workspaceRoutesOf } from "./workspace-overlay-routes";
import { SettingsWorkspaceLayout } from "../settings/SettingsWorkspaceLayout";
import { WorkspaceThreadSidebar } from "./workspace/WorkspaceThreadSidebar";

export interface AdaptiveWorkspaceAnimatedShellProps {
  readonly children: ReactNode;
  readonly usesPresentationHost: boolean;
  readonly nativeWorkspace: boolean;
  readonly layout: WorkspaceLayout;
  readonly panes: WorkspacePaneLayout;
  readonly viewportWidth: number;
  readonly navigationRailWidth: number;
  readonly shouldRenderNavigationRail: boolean;
  readonly shouldRenderPrimarySidebar: boolean;
  readonly sidebarFloats: boolean;
  readonly stripSidebar: boolean;
  readonly sidebarSlotWidth: number;
  readonly workspacePage: boolean;
  readonly listPaneFloor: number;
  readonly listPaneCeiling: number;
  readonly listPaneRevision: number;
  readonly settleListPane: (revision: number) => void;
  readonly floatingTabsEnabled: boolean;
  readonly inspectorColumnTargetWidth: number;
  readonly contentTargetWidth: number | null;
  readonly contentAnchor: { readonly end: boolean };
  readonly contentEndGap: number;
  readonly compactAndroidSettings: boolean;
  readonly safeAreaInsets: EdgeInsets;
  readonly workspaceInspector: {
    readonly active: boolean;
    readonly content: InspectorContent | undefined;
  } | null;
  readonly inspectorSheet: ReactNode;
  readonly railOverlay: boolean;
  readonly setRailOverlay: (open: boolean) => void;
  readonly setPrimarySidebarVisible: (visible: boolean) => void;
  readonly setInspectorWidth: (width: number) => void;
  readonly setFileInspectorPreferredVisible: (visible: boolean) => void;
  readonly handleWorkspaceInspectorClosed: () => void;
  readonly handleHingeChange: (hinge: VerticalHinge | null) => void;
  readonly handleOpenSettings: () => void;
  readonly handleStartNewTask: () => void;
  readonly revealPrimarySidebar: () => void;
  readonly navigation: unknown;
}

export function AdaptiveWorkspaceAnimatedShell(props: AdaptiveWorkspaceAnimatedShellProps) {
  const {
    usesPresentationHost,
    nativeWorkspace,
    layout,
    panes,
    viewportWidth,
    navigationRailWidth,
    shouldRenderNavigationRail,
    shouldRenderPrimarySidebar,
    sidebarFloats,
    stripSidebar,
    sidebarSlotWidth,
    workspacePage,
    listPaneFloor,
    listPaneCeiling,
    listPaneRevision,
    settleListPane,
    floatingTabsEnabled,
    inspectorColumnTargetWidth,
    contentTargetWidth,
    contentAnchor,
    contentEndGap,
    compactAndroidSettings,
    safeAreaInsets,
    workspaceInspector,
    inspectorSheet,
    railOverlay,
    setRailOverlay,
    setPrimarySidebarVisible,
    setInspectorWidth,
    setFileInspectorPreferredVisible,
    handleWorkspaceInspectorClosed,
    handleHingeChange,
    handleOpenSettings,
    handleStartNewTask,
    revealPrimarySidebar,
    navigation,
  } = props;
  const gt = useGT();

  const renderedSidebarWidth = useSharedValue(
    panes.primarySidebarVisible ? (layout.listPaneWidth ?? 0) + (layout.listPaneGap ?? 0) : 0,
  );
  const renderedRailWidth = useSharedValue(navigationRailWidth);
  const leavingWorkspacePage = useRef(false);

  useEffect(() => {
    if (nativeWorkspace) return;
    renderedRailWidth.set(withTiming(navigationRailWidth, WORKSPACE_PANE_TIMING));
    if (workspacePage) {
      leavingWorkspacePage.current = true;
      return;
    }
    const snap = leavingWorkspacePage.current;
    leavingWorkspacePage.current = false;
    const targetWidth = panes.primarySidebarVisible
      ? (layout.listPaneWidth ?? 0) + (layout.listPaneGap ?? 0)
      : 0;
    renderedSidebarWidth.set(
      withTiming(targetWidth, snap ? { duration: 0 } : WORKSPACE_PANE_TIMING, (finished) => {
        if (finished && Platform.OS === "android" && listPaneFloor !== listPaneCeiling) {
          runOnJS(settleListPane)(listPaneRevision);
        }
      }),
    );
  }, [
    nativeWorkspace,
    navigationRailWidth,
    layout.listPaneWidth,
    layout.listPaneGap,
    panes.primarySidebarVisible,
    renderedSidebarWidth,
    renderedRailWidth,
    settleListPane,
    listPaneFloor,
    listPaneCeiling,
    listPaneRevision,
    workspacePage,
  ]);

  const railAnimatedStyle = useAnimatedStyle(() => ({ width: renderedRailWidth.value }));
  const floatingSidebarAnimatedStyle = useAnimatedStyle(() => ({
    left: sidebarFloats ? renderedRailWidth.value : 0,
  }));
  const floatingSidebarOpen = sidebarFloats && panes.primarySidebarVisible;
  const scrimOpacity = useSharedValue(0);
  useEffect(() => {
    scrimOpacity.set(withTiming(floatingSidebarOpen ? 0.32 : 0, WORKSPACE_PANE_TIMING));
  }, [floatingSidebarOpen, scrimOpacity]);
  const scrimAnimatedStyle = useAnimatedStyle(() => ({ opacity: scrimOpacity.value }));
  useEffect(() => {
    if (!floatingSidebarOpen || nativeWorkspace) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      const state = rootStackState(navigation as never);
      if (state && workspaceRoutesOf(state.routes.slice(0, state.index + 1)).overlays.length > 0) {
        return false;
      }
      setPrimarySidebarVisible(false);
      return true;
    });
    return () => subscription.remove();
  }, [floatingSidebarOpen, nativeWorkspace, navigation, setPrimarySidebarVisible]);

  const listPaneGap = layout.listPaneGap ?? 0;
  const listPaneAnimatedStyle = useAnimatedStyle(() => ({
    width: Math.min(
      listPaneCeiling,
      Math.max(
        listPaneFloor,
        (stripSidebar ? sidebarSlotWidth : renderedSidebarWidth.value) - listPaneGap,
      ),
    ),
  }));
  const stripOffset = useDerivedValue(() =>
    stripSidebar ? renderedSidebarWidth.value - sidebarSlotWidth : 0,
  );
  const sidebarAnimatedStyle = useAnimatedStyle(() => ({
    opacity:
      stripSidebar || Platform.OS === "ios" || floatingTabsEnabled
        ? 1
        : Math.min(1, renderedSidebarWidth.value / 80),
    width: stripSidebar ? sidebarSlotWidth : renderedSidebarWidth.value,
    flexShrink: stripSidebar ? 0 : 1,
    transform: [{ translateX: stripOffset.value }],
  }));

  const renderedInspectorWidth = useSharedValue(inspectorColumnTargetWidth);
  const renderedContentWidth = useDerivedValue(() =>
    Math.max(
      0,
      viewportWidth -
        renderedRailWidth.value -
        (workspacePage || sidebarFloats ? 0 : renderedSidebarWidth.value) -
        renderedInspectorWidth.value,
    ),
  );
  const androidSplit = Platform.OS === "android" && layout.usesSplitView;
  const androidContentSlotStyle = useAnimatedStyle(() =>
    !androidSplit
      ? { width: "100%" as const, marginRight: 0, transform: [{ translateX: 0 }] }
      : stripSidebar
        ? {
            width: Math.max(
              0,
              viewportWidth - renderedRailWidth.value - renderedInspectorWidth.value,
            ),
            marginRight: -sidebarSlotWidth,
            transform: [{ translateX: stripOffset.value }],
          }
        : { width: renderedContentWidth.value, marginRight: 0, transform: [{ translateX: 0 }] },
  );
  const androidNavigatorLimit = useAnimatedStyle(() => ({
    maxWidth: stripSidebar
      ? viewportWidth
      : androidSplit &&
          contentTargetWidth !== null &&
          renderedContentWidth.value < contentTargetWidth
        ? contentTargetWidth
        : ("100%" as const),
  }));

  const renderColumns = (children: ReactNode, sidebar?: ReactNode) => (
    <View
      testID="adaptive-workspace-layout"
      className={Platform.OS === "android" ? "flex-1 flex-row bg-header" : "flex-1 flex-row"}
    >
      <AndroidHingeObserver onChange={handleHingeChange} />
      {shouldRenderNavigationRail ? (
        <Animated.View className="shrink self-stretch" style={railAnimatedStyle} />
      ) : null}
      {shouldRenderPrimarySidebar && layout.listPaneWidth !== null ? (
        <Animated.View
          className="self-stretch overflow-hidden android:shrink"
          accessibilityElementsHidden={workspacePage || !panes.primarySidebarVisible}
          collapsable={false}
          importantForAccessibility={
            !workspacePage && panes.primarySidebarVisible ? "auto" : "no-hide-descendants"
          }
          pointerEvents={!workspacePage && panes.primarySidebarVisible ? "auto" : "none"}
          style={[
            workspacePage ? { position: "absolute", top: 0, bottom: 0, left: 0 } : null,
            sidebarFloats
              ? { position: "absolute", top: 0, bottom: 0, zIndex: 2, elevation: 8 }
              : null,
            floatingSidebarAnimatedStyle,
            sidebarAnimatedStyle,
          ]}
        >
          <Animated.View className="flex-1" style={listPaneAnimatedStyle}>
            <PaneContext value="sidebar">
              <RenderErrorBoundary
                renderFallback={(fallback) => (
                  <RenderFailureView
                    {...fallback}
                    title={gt`The sidebar couldn't be displayed`}
                    exit={{ label: gt`Open settings`, onPress: handleOpenSettings }}
                  />
                )}
              >
                {sidebar ?? <WorkspaceThreadSidebar />}
              </RenderErrorBoundary>
            </PaneContext>
            {floatingTabsEnabled && !workspacePage ? (
              <FloatingWorkspaceTabs
                paneWidth={layout.listPaneWidth}
                onNewThread={handleStartNewTask}
                onSelect={revealPrimarySidebar}
              />
            ) : null}
          </Animated.View>
        </Animated.View>
      ) : null}
      <Animated.View
        className={
          Platform.OS === "android"
            ? "max-w-full shrink-0 overflow-hidden bg-header"
            : "flex-1 overflow-hidden bg-screen"
        }
        style={Platform.OS === "android" ? androidContentSlotStyle : undefined}
        collapsable={false}
        importantForAccessibility={floatingSidebarOpen ? "no-hide-descendants" : "auto"}
        accessibilityElementsHidden={floatingSidebarOpen}
      >
        <Animated.View
          collapsable={false}
          style={[
            contentTargetWidth !== null
              ? {
                  flex: 1,
                  width: contentTargetWidth,
                  alignSelf: contentAnchor.end && !stripSidebar ? "flex-end" : "flex-start",
                  marginRight: contentAnchor.end && !stripSidebar ? contentEndGap : 0,
                }
              : { flex: 1 },
            Platform.OS === "android" ? androidNavigatorLimit : undefined,
          ]}
        >
          <WorkspaceContentWidthContext
            value={layout.usesSplitView && Platform.OS !== "android" ? renderedContentWidth : null}
          >
            <WorkspaceSettledContentWidthContext
              value={Platform.OS === "android" && layout.usesSplitView ? contentTargetWidth : null}
            >
              <SafeAreaInsetsContext
                value={
                  compactAndroidSettings && !floatingTabsEnabled
                    ? { ...safeAreaInsets, bottom: 0 }
                    : safeAreaInsets
                }
              >
                <AndroidHomeFabLayout
                  disabled={!(compactAndroidSettings || (layout.usesSplitView && workspacePage))}
                  sidebar={layout.usesSplitView}
                  paneWidth={layout.usesSplitView ? (layout.listPaneWidth ?? undefined) : undefined}
                  reserveSafeAreaBottom={
                    compactAndroidSettings || (layout.usesSplitView && workspacePage)
                  }
                  onStartNewTask={handleStartNewTask}
                >
                  <View className="flex-1">
                    <PaneContext value="content">
                      <SettingsWorkspaceLayout>{children}</SettingsWorkspaceLayout>
                    </PaneContext>
                  </View>
                </AndroidHomeFabLayout>
              </SafeAreaInsetsContext>
              {floatingTabsEnabled &&
              (compactAndroidSettings || (layout.usesSplitView && workspacePage)) ? (
                <FloatingWorkspaceTabs
                  paneWidth={layout.usesSplitView ? (layout.listPaneWidth ?? undefined) : undefined}
                  fillWidth={compactAndroidSettings}
                  onNewThread={handleStartNewTask}
                />
              ) : compactAndroidSettings ? (
                <AndroidWorkspaceNavigation onNewThread={handleStartNewTask} />
              ) : null}
            </WorkspaceSettledContentWidthContext>
          </WorkspaceContentWidthContext>
        </Animated.View>
      </Animated.View>
      {sidebarFloats ? (
        <Animated.View
          className="absolute inset-0 bg-black"
          pointerEvents={floatingSidebarOpen ? "auto" : "none"}
          style={[{ zIndex: 1 }, scrimAnimatedStyle]}
        >
          <Pressable
            accessibilityLabel={gt`Hide sidebar`}
            className="flex-1"
            onPress={() => setPrimarySidebarVisible(false)}
          />
        </Animated.View>
      ) : null}
      <PaneContext value="inspector">
        <WorkspaceInspectorPane
          renderedInspectorWidth={renderedInspectorWidth}
          active={workspaceInspector?.active ?? false}
          panes={panes}
          content={workspaceInspector?.content}
          setAuxiliaryPaneWidth={setInspectorWidth}
          onClose={() => setFileInspectorPreferredVisible(false)}
          onClosed={handleWorkspaceInspectorClosed}
        />
      </PaneContext>
      {inspectorSheet}
      {shouldRenderNavigationRail && navigationRailWidth > 0 ? (
        <View
          className="absolute inset-y-0 left-0 overflow-hidden"
          style={[
            railOverlay
              ? { right: 0 }
              : { right: viewportWidth - navigationRailWidth, maxWidth: navigationRailWidth },
            sidebarFloats ? { zIndex: 3, elevation: 8 } : null,
          ]}
        >
          <AndroidWorkspaceNavigation
            onNewThread={handleStartNewTask}
            rail
            onSelect={revealPrimarySidebar}
            onOverlayChange={setRailOverlay}
          />
        </View>
      ) : null}
    </View>
  );

  return usesPresentationHost ? (
    <WorkspaceColumnsRendererContext value={renderColumns}>
      {props.children}
    </WorkspaceColumnsRendererContext>
  ) : (
    <>{renderColumns(props.children)}</>
  );
}

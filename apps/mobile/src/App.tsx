import { useAuth } from "@clerk/expo";
import { installPermissionUpdateNotice } from "./features/connection/permissionUpdateNotice";
import { installComposerAttachmentUploads } from "./state/composer-attachment-uploads";
import { installThreadOutboxDelivery } from "./state/threadOutboxDelivery";
import * as Linking from "expo-linking";
import * as SplashScreen from "expo-splash-screen";
import { requireNativeModule } from "expo-modules-core";
import { useLocale } from "gt-react-native";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ContextType,
  type ReactNode,
} from "react";
import { AppState, Platform, StatusBar, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardContext } from "react-native-keyboard-controller/src/context";
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context";
import {
  CommonActions,
  createPathConfigForStaticNavigation,
  createStaticNavigation,
  getActionFromState,
  getStateFromPath,
  type NavigationAction,
  type NavigationState,
} from "@react-navigation/native";
import { pipe } from "effect/Function";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";

import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import {
  getFastStartupCache,
  triggerSecondaryUiReady,
  useLiveRuntimeStarted,
} from "./persistence/fast-startup-cache";
import { ProjectChipIconRasterizer } from "./native/ProjectChipIconImages";
import { ThreadArrangementHost } from "./features/threads/ThreadArrangementSheet";
import * as Dialog from "./components/ui/Dialog";
import { environmentCatalog } from "./connection/catalog";
import { AccountSheetHost } from "./features/layout/account-presentation";
import { ClerkBootstrap, CloudAuthProvider } from "./features/cloud/CloudAuthProvider";
import { prepareNativeShowcaseCapture } from "./features/showcase/nativeShowcaseScene";
import { installShowcaseCapture } from "./features/showcase/ShowcaseCaptureCoordinator";
import {
  presentPendingIncomingShare,
  pruneIncomingShareImports,
  startIncomingShareInbox,
} from "./features/sharing/IncomingShareProvider";
import {
  installAgentNotificationNavigation,
  setAgentNotificationPathname,
} from "./features/agent-awareness/notificationNavigation";
import {
  installAppShortcuts,
  republishAppShortcuts,
  recordAppShortcutNavigationState,
} from "./features/shortcuts/appShortcutsRuntime";
import {
  AppearancePreferencesProvider,
  installAppearanceRuntime,
  useAppearancePreferences,
} from "./features/settings/appearance/AppearancePreferencesProvider";
import { installAgentThreadRowLayout } from "./features/threads/agentThreadRowLayout";
import { RootStack, rootPathnameFromState, workspaceLocationFromState } from "./Stack";
import { I18nProvider } from "./i18n/I18nProvider";
import { appAtomRegistry } from "./state/atom-registry";
import { subscribeComposerDraftModelReconciliation } from "./state/use-composer-drafts";
import { environmentThreadShells, foregroundReturnsAtom, threadEnvironment } from "./state/threads";
import { environmentShell, shellCachesReadAtom } from "./state/shell";
import { OverlayPortalHost } from "./components/ui/OverlayPortal";
import { useControlTheme } from "./components/ui/useControlTheme";
import { preloadWelcomeArt } from "./components/ui/WelcomeIntro";
import { consumeInitialAppURL, restoreDraftLinkState, shouldHandleAppLink } from "./lib/appLinking";
import { consumeAndroidLaunchIntent } from "./native/androidLaunchIntent";
import { hasCloudPublicConfig } from "./features/cloud/publicConfig";
import { WelcomeAfterSignOut } from "./features/connection/WelcomeRouteScreen";
import { takeScheduledTaskNewLink } from "./features/settings/scheduled-task-editor-state";
import {
  pairingFormLinkAction,
  startDevAutoConnect,
  withoutPairingTarget,
} from "./features/connection/devAutoConnect";
import {
  resolvePendingNewTaskPromptLink,
  takeNewTaskPromptLink,
} from "./features/prompt-links/newTaskPromptLink";
import {
  resolvePendingThreadPromptLink,
  takeThreadPromptLink,
} from "./features/prompt-links/threadPromptLink";
import {
  disposeOnFoundationReplace,
  type FoundationHotModule,
} from "./lib/foundation-fast-refresh";
import {
  holdLaunchSplashForWelcome,
  launchSplashWelcomeHeld,
  markLaunchSplashHidden,
  useLaunchSplashWelcomeHeld,
} from "./lib/launch-splash";
import { useMobileNavigationTheme } from "./lib/useMobileNavigationTheme";
import { installUiRuntimeMemoryWarningGc } from "./lib/useUiRuntimeMemoryWarningGc";
import { SubscriptionUsageCoordinator } from "./widgets/SubscriptionUsageCoordinator";
import { ConnectDeviceApprovalCoordinator } from "./features/connection/ConnectDeviceApprovalCoordinator";
import { installSubscriptionUsageRefresh } from "./widgets/useSubscriptionUsage";
import { GlobalVoiceInputControl } from "./features/voice-input/GlobalVoiceInputControl";
import {
  holdLaunchSplashForHomeRows,
  launchSplashHomeRowsPending,
  settleLaunchSplashHomeRows,
  splashCanHide,
  subscribeLaunchSplashHomeRows,
} from "./features/home/home-launch-splash";
import {
  restoreSettingsLinkState,
  settingsLinkAction,
} from "./features/settings/settings-navigation";
import {
  hydrateWorkspaceSelections,
  launchWorkspaceURL,
  markWorkspaceThreadReopened,
  recordWorkspaceSelections,
  settingsLinkPage,
} from "./features/layout/workspace/workspace-selection-store";
import { workspaceDetailLinkAction } from "./features/layout/workspace/workspace-detail-selection";
import { NativeLayoutMetricsProvider } from "./native/native-layout-metrics";
import {
  attachRootNavigation,
  flushRootNavigationQueue,
  linkToRootPath,
  rootNavigationRef,
  whenRootNavigationReady,
} from "./lib/rootNavigation";
import { pruneNewTaskFlowStates } from "./features/threads/new-task-flow-state";
import { pruneNewTaskBranchCheckouts } from "./features/threads/NewTaskDraftRouteScreen";
import { installAppUpdateChecks } from "./features/updates/app-updates";
import { perfProbe } from "./features/development/perf-probe-hooks";

import "../global.css";

if (process.env.EXPO_PUBLIC_SHOWCASE === "1") {
  prepareNativeShowcaseCapture();
}

const USE_SYNC_INITIAL_URL =
  (Platform.OS === "android" || (Platform.OS === "ios" && !Platform.isPad)) &&
  getFastStartupCache().hasCachedShell;

if (!USE_SYNC_INITIAL_URL) {
  void hydrateWorkspaceSelections();
}

let cachedLinkingConfig: {
  readonly initialRouteName: "Home";
  readonly screens: NonNullable<ReturnType<typeof createPathConfigForStaticNavigation>>;
} | null = null;
function getLinkingConfig() {
  return (cachedLinkingConfig ??= {
    initialRouteName: "Home",
    screens: createPathConfigForStaticNavigation(RootStack, { initialRouteName: "Home" }) ?? {},
  } as const);
}

function getAppStateFromPath(path: string, options: Parameters<typeof getStateFromPath>[1]) {
  return pipe(
    getStateFromPath(path, options),
    (state) => restoreDraftLinkState(state, path),
    (state) => restoreSettingsLinkState(state, settingsLinkPage()),
    takeThreadPromptLink,
    takeNewTaskPromptLink,
    withoutPairingTarget,
    startDevAutoConnect,
    takeScheduledTaskNewLink,
  );
}

if (getFastStartupCache().hasCachedShell) {
  // Hold the splash screen immediately so SplashScreenCoordinator never hides before Home lays out.
  holdLaunchSplashForHomeRows();
}

const appLinking = {
  prefixes: USE_SYNC_INITIAL_URL
    ? ["t3code://", "t3code-dev://", "t3code-preview://", DEFAULT_HOSTED_APP_URL]
    : [
        Linking.createURL("/"),
        "t3code://",
        "t3code-dev://",
        "t3code-preview://",
        DEFAULT_HOSTED_APP_URL,
      ],
  config: { initialRouteName: "Home" },
  filter: (url: string) => shouldHandleAppLink(url, hasCloudPublicConfig()),
  getInitialURL: USE_SYNC_INITIAL_URL
    ? () => null
    : async () =>
        (await consumeInitialAppURL({
          getInitialURL: () => Linking.getInitialURL(),
          clearInitialURL: () => Linking.clearInitialURL(),
          consumeNativeLaunchIntent: () => consumeAndroidLaunchIntent("url"),
          cloudConfigured: hasCloudPublicConfig(),
          isAndroid: Platform.OS === "android",
        })) ?? (await launchWorkspaceURL()),
  getActionFromState: (
    state: Parameters<typeof getActionFromState>[0],
    options: Parameters<typeof getActionFromState>[1],
  ): ReturnType<typeof getActionFromState> => {
    const current = rootNavigationRef.isReady() ? rootNavigationRef.getRootState() : undefined;
    const selection = workspaceDetailLinkAction(state);
    // A link to a chat is a choice of that chat, also when the app had reopened that same chat.
    if (selection?.payload.detail.name === "Thread") markWorkspaceThreadReopened(undefined);
    return (
      // Our router handles the selection; React Navigation's type only lists its own actions.
      (selection as ReturnType<typeof getActionFromState>) ??
      pairingFormLinkAction(state, current) ??
      settingsLinkAction(state, current) ??
      getActionFromState(state, options)
    );
  },
  getStateFromPath: getAppStateFromPath,
};

function appLinkAction(href: string): NavigationAction {
  const cfg = getLinkingConfig();
  const state = getAppStateFromPath(href, cfg);
  if (!state) throw new Error(`Failed to parse the href to a navigation state (${href}).`);
  return appLinking.getActionFromState(state, cfg) ?? CommonActions.reset(state);
}

function linkToAppPath(href: string): void {
  linkToRootPath(href, appLinkAction);
}

// The root navigator takes app paths; React Navigation strips a linking prefix the same way.
function appPathFromURL(url: string): string | null {
  const prefixes = [Linking.createURL("/"), ...appLinking.prefixes];
  const prefix = prefixes.find((candidate) => url.startsWith(candidate));
  return prefix === undefined ? null : `/${url.slice(prefix.length).replace(/^\/+/, "")}`;
}

const Navigation = createStaticNavigation(RootStack);

function handleNavigationStateChange(state: NavigationState | undefined): void {
  const settled = Boolean(
    (globalThis as { __T3_HOME_ROWS_SETTLED__?: boolean }).__T3_HOME_ROWS_SETTLED__,
  );
  if (!settled && state && state.routes.length === 1 && state.routes[0]?.name === "Home") {
    return;
  }
  recordWorkspaceSelections(state);
  presentPendingIncomingShare();
  resolvePendingNewTaskPromptLink(state);
  resolvePendingThreadPromptLink(state);
  if (!state) return;
  if (state.routes[state.index]?.name !== "Home") {
    // A launch that opens another route has no Home rows for the splash to wait for.
    settleLaunchSplashHomeRows();
    // Work deferred until the first sync must not delay a screen the user opened.
    triggerSecondaryUiReady();
  }
  setAgentNotificationPathname(workspaceLocationFromState(state).pathname);
  recordAppShortcutNavigationState(state);
  pruneNewTaskFlowStates(state);
  pruneNewTaskBranchCheckouts(state);
  pruneIncomingShareImports(state);
}

function handleNavigationReady(): void {
  handleNavigationStateChange(rootNavigationRef.getRootState());
  flushRootNavigationQueue();
}

declare const module: { readonly hot?: FoundationHotModule } | undefined;

/** Counts returns from the background, not Control Center or the app switcher. */
function installForegroundReturns(): () => void {
  let backgrounded = AppState.currentState === "background";
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") backgrounded = true;
    if (state !== "active" || !backgrounded) return;
    backgrounded = false;
    appAtomRegistry.update(foregroundReturnsAtom, (count) => count + 1);
  });
  return () => subscription.remove();
}

const appServiceDisposers: Array<() => void> = [
  installUiRuntimeMemoryWarningGc(),
  installForegroundReturns(),
  installAppearanceRuntime(),
];

function startDeferredAppServices() {
  if (rootNavigationRef.isReady()) {
    handleNavigationStateChange(rootNavigationRef.getRootState());
  }
  appServiceDisposers.push(
    installAgentThreadRowLayout(),
    subscribeComposerDraftModelReconciliation({
      registry: appAtomRegistry,
      threadShellAtom: environmentThreadShells.threadShellAtom,
      threadRefsAtom: environmentThreadShells.threadRefsAtom,
      shellStateAtom: environmentShell.stateAtom,
      pendingThreadIdsAtom: threadEnvironment.pendingThreadIdsAtom,
    }),
    installSubscriptionUsageRefresh(),
    installPermissionUpdateNotice(),
    installThreadOutboxDelivery(),
    installComposerAttachmentUploads(),
    startIncomingShareInbox(),
    installAgentNotificationNavigation(linkToAppPath),
    installAppShortcuts(linkToAppPath),
    installAppUpdateChecks(),
    installShowcaseCapture(rootPathnameFromState),
  );
}

{
  const g = globalThis as {
    __T3_HOME_ROWS_SETTLED__?: boolean;
    __T3_ON_HOME_ROWS_SETTLED__?: Array<() => void>;
  };
  if (g.__T3_HOME_ROWS_SETTLED__) {
    startDeferredAppServices();
  } else {
    let started = false;
    const run = () => {
      if (started) return;
      started = true;
      startDeferredAppServices();
    };
    (g.__T3_ON_HOME_ROWS_SETTLED__ ??= []).push(run);
    setTimeout(run, 8_000);
  }
}
disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, () => {
  for (const dispose of appServiceDisposers) dispose();
});

// Cached shells are local reads that end in a fraction of this time; the limit keeps a failed
// read, or a list that does not lay out, from holding the splash screen.
const SPLASH_WAIT_MS = 1_500;

type NativeRuntimeScheduler = {
  readonly unstable_ImmediatePriority: unknown;
  readonly unstable_scheduleCallback: (priority: unknown, callback: () => void) => unknown;
};

// Fabric hands a commit to the UI thread when the JS task that made it ends, so `hide()` called
// in that task can remove the splash a frame before the commit mounts. A new runtime-scheduler
// task runs right after that handoff, without waiting for a frame like a timer does.
function hideSplashAfterThisTask() {
  const scheduler = (globalThis as { nativeRuntimeScheduler?: NativeRuntimeScheduler })
    .nativeRuntimeScheduler;
  const hide = () => {
    void SplashScreen.hide();
    markLaunchSplashHidden();
  };
  if (scheduler) scheduler.unstable_scheduleCallback(scheduler.unstable_ImmediatePriority, hide);
  else setTimeout(hide, 0);
}

// Bundled images decode in a few frames; Welcome must open before the splash hold ends.
const WELCOME_PRELOAD_MS = 1_500;

function ConnectLaunch() {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const empty = useAtomValue(environmentCatalog.catalogValueAtom, (catalog) =>
    catalog.isReady ? catalog.entries.size === 0 : undefined,
  );
  const pending = !isSignedIn && (empty === undefined || (empty && !isLoaded));
  const decided = useRef(false);
  const { colorScheme } = useControlTheme();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Choose the first route once, even when account restoration outlasts the native splash.
  useLayoutEffect(() => {
    if (decided.current || pending) return;
    decided.current = true;
    if (!empty || isSignedIn) return;
    whenRootNavigationReady(() => {
      // A notification or link already chose its own destination.
      const routes = rootNavigationRef.getRootState()?.routes;
      if (routes?.length !== 1 || routes[0]?.name !== "Home") return;
      holdLaunchSplashForWelcome();
      // Welcome opens over the splash, so its first frame must already hold the decoded artwork.
      void Promise.race([
        preloadWelcomeArt(colorScheme).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, WELCOME_PRELOAD_MS)),
      ]).then(() => {
        const current = rootNavigationRef.getRootState()?.routes;
        if (current?.length === 1 && current[0]?.name === "Home") {
          rootNavigationRef.navigate("Welcome");
        }
      });
    });
  }, [colorScheme, pending, empty, isSignedIn]);

  return <SplashScreenCoordinator welcomePending={pending} />;
}

const FAST_SHELL_CACHES_READ_ATOM = Atom.make(true);

function SplashScreenCoordinator({
  welcomePending = false,
}: {
  readonly welcomePending?: boolean;
}) {
  const hasFastCache = getFastStartupCache().hasCachedShell;
  const { isReady } = useAppearancePreferences();
  const shellCachesRead = useAtomValue(
    hasFastCache ? FAST_SHELL_CACHES_READ_ATOM : shellCachesReadAtom,
  );
  const [waitEnded, setWaitEnded] = useState(false);
  const welcomeHeld = useLaunchSplashWelcomeHeld();
  const hidden = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the limit on how long the native splash screen waits for cached shells and their rows
  useEffect(() => {
    const timer = setTimeout(() => setWaitEnded(true), SPLASH_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  // Home settles its rows in the list's onLoad, a layout effect. Reading the store re-renders this
  // component in the next commit, which also moves the rows to their measured positions.
  const homeRowsPending = useSyncExternalStore(
    subscribeLaunchSplashHomeRows,
    launchSplashHomeRowsPending,
  );

  // A layout effect hides the splash as soon as that commit lands, so it goes with the finished rows.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the native splash screen once preferences have loaded and the cached rows are laid out
  useLayoutEffect(() => {
    const canHide = splashCanHide({
      preferencesReady: isReady,
      shellCachesRead,
      // Home holds the splash in a layout effect of the commit that gives it rows, which can be
      // this commit, after this render read the store.
      homeRowsPending: homeRowsPending || launchSplashHomeRowsPending(),
      waitEnded,
    });
    if (!canHide || hidden.current || (welcomePending && !waitEnded)) return;
    // Launch chose Welcome in a layout effect of this commit; wait for it to draw frame 0.
    if (welcomeHeld || launchSplashWelcomeHeld()) return;
    hidden.current = true;
    settleLaunchSplashHomeRows();
    hideSplashAfterThisTask();
  }, [homeRowsPending, isReady, shellCachesRead, waitEnded, welcomeHeld, welcomePending]);

  return null;
}

function QuickActionsLanguage() {
  const locale = useLocale();
  const publishedLocale = useRef<string | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the launcher keeps quick action titles from the last publish, so a language switch republishes them
  useEffect(() => {
    if (Platform.OS !== "android" || publishedLocale.current === locale) return;
    publishedLocale.current = locale;
    republishAppShortcuts();
  }, [locale]);
  return null;
}

function useAfterHomeRowsSettled(): boolean {
  const [settled, setSettled] = useState(() =>
    Boolean((globalThis as { __T3_HOME_ROWS_SETTLED__?: boolean }).__T3_HOME_ROWS_SETTLED__),
  );
  useEffect(() => {
    if (settled) return;
    const g = globalThis as {
      __T3_HOME_ROWS_SETTLED__?: boolean;
      __T3_ON_HOME_ROWS_SETTLED__?: Array<() => void>;
    };
    if (g.__T3_HOME_ROWS_SETTLED__) {
      setSettled(true);
      return;
    }
    const cb = () => setSettled(true);
    if (!g.__T3_ON_HOME_ROWS_SETTLED__) {
      g.__T3_ON_HOME_ROWS_SETTLED__ = [];
    }
    const list = g.__T3_ON_HOME_ROWS_SETTLED__;
    list.push(cb);
    const timer = setTimeout(cb, 8_000);
    return () => {
      clearTimeout(timer);
      const idx = list.indexOf(cb);
      if (idx >= 0) list.splice(idx, 1);
    };
  }, [settled]);
  return settled;
}

export default function App() {
  const afterHomeRows = useAfterHomeRowsSettled();
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <AppearancePreferencesProvider>
        <I18nProvider>
          <AppContent afterHomeRows={afterHomeRows} />
        </I18nProvider>
      </AppearancePreferencesProvider>
    </RegistryContext.Provider>
  );
}

function KeyboardContextExporter(props: {
  readonly onContext: (ctx: ContextType<typeof KeyboardContext>) => void;
}) {
  const ctx = useContext(KeyboardContext);
  useLayoutEffect(() => {
    props.onContext(ctx);
  }, [ctx, props.onContext]);
  return null;
}

function DeferredKeyboardControllerHost(props: {
  readonly statusBarTranslucent?: boolean;
  readonly onContext: (ctx: ContextType<typeof KeyboardContext>) => void;
}) {
  const { KeyboardProvider } =
    require("react-native-keyboard-controller") as typeof import("react-native-keyboard-controller");
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", width: 0, height: 0, overflow: "hidden" }}
    >
      <KeyboardProvider statusBarTranslucent={props.statusBarTranslucent}>
        <KeyboardContextExporter onContext={props.onContext} />
      </KeyboardProvider>
    </View>
  );
}

function DeferredKeyboardProvider(props: {
  readonly afterHomeRows: boolean;
  readonly statusBarTranslucent?: boolean;
  readonly children: ReactNode;
}) {
  const defaultCtx = useContext(KeyboardContext);
  const [liveCtx, setLiveCtx] = useState<ContextType<typeof KeyboardContext>>(defaultCtx);
  return (
    <View style={{ flex: 1 }}>
      {props.afterHomeRows ? (
        <DeferredKeyboardControllerHost
          statusBarTranslucent={props.statusBarTranslucent}
          onContext={setLiveCtx}
        />
      ) : null}
      <KeyboardContext.Provider value={liveCtx}>{props.children}</KeyboardContext.Provider>
    </View>
  );
}

function AppContent(props: { readonly afterHomeRows: boolean }) {
  const { afterHomeRows } = props;
  const liveRuntimeStarted = useLiveRuntimeStarted();
  const { themeAppearance } = useAppearancePreferences();
  const navigationTheme = useMobileNavigationTheme();

  // Handle cold-start deep links right after Home's first rows, without blocking frame 0 on async
  // Linking.getInitialURL(). A link is the user's intent, so it does not wait for the first sync.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the native launch intent once Home has its rows
  useEffect(() => {
    if (!USE_SYNC_INITIAL_URL || !liveRuntimeStarted) return;
    void hydrateWorkspaceSelections();
    const readLaunchURL = async () =>
      (await consumeInitialAppURL({
        getInitialURL: () => Linking.getInitialURL(),
        clearInitialURL: () => Linking.clearInitialURL(),
        consumeNativeLaunchIntent: () => consumeAndroidLaunchIntent("url"),
        cloudConfigured: hasCloudPublicConfig(),
        isAndroid: Platform.OS === "android",
      })) ?? (await launchWorkspaceURL());
    void readLaunchURL().then((url) => {
      if (!url || !shouldHandleAppLink(url, hasCloudPublicConfig())) return;
      const path = appPathFromURL(url);
      if (path !== null) linkToAppPath(path);
    });
  }, [liveRuntimeStarted]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- matches the Android navigation bar to the app theme, as StatusBar does for the status bar
  useEffect(() => {
    if (Platform.OS !== "android") return;
    void requireNativeModule<{ setNavigationBarStyle(light: boolean): Promise<void> }>(
      "T3NativeControls",
    ).setNavigationBarStyle(themeAppearance === "light");
  }, [themeAppearance]);

  return (
    <>
      {afterHomeRows ? <ClerkBootstrap /> : null}
      {afterHomeRows && hasCloudPublicConfig() ? (
        <CloudAuthProvider>
          <ConnectLaunch />
        </CloudAuthProvider>
      ) : (
        <SplashScreenCoordinator />
      )}
      {afterHomeRows ? <QuickActionsLanguage /> : null}
      {afterHomeRows ? <SubscriptionUsageCoordinator /> : null}
      {afterHomeRows ? <ConnectDeviceApprovalCoordinator /> : null}
      <GestureHandlerRootView
        className="flex-1"
        onTouchStartCapture={perfProbe?.touchStart}
        onTouchEndCapture={perfProbe?.touchEnd}
        onTouchCancelCapture={perfProbe?.touchEnd}
      >
        <DeferredKeyboardProvider afterHomeRows={afterHomeRows} statusBarTranslucent>
          <SafeAreaProvider initialMetrics={initialWindowMetrics}>
            <StatusBar barStyle={themeAppearance === "dark" ? "light-content" : "dark-content"} />
            {/* native-stack needs the theme's dark flag to select dark native headers. */}
            <NativeLayoutMetricsProvider>
              <Navigation
                ref={attachRootNavigation}
                linking={appLinking}
                onReady={handleNavigationReady}
                theme={navigationTheme}
                onStateChange={handleNavigationStateChange}
              />
              <Dialog.Host />
              {afterHomeRows ? <ThreadArrangementHost /> : null}
              {afterHomeRows ? (
                <CloudAuthProvider>
                  <AccountSheetHost />
                </CloudAuthProvider>
              ) : null}
              {afterHomeRows ? <ProjectChipIconRasterizer /> : null}
            </NativeLayoutMetricsProvider>
            {afterHomeRows ? <GlobalVoiceInputControl>{null}</GlobalVoiceInputControl> : null}
            <OverlayPortalHost />
            {afterHomeRows && hasCloudPublicConfig() ? (
              <CloudAuthProvider>
                <WelcomeAfterSignOut />
              </CloudAuthProvider>
            ) : null}
          </SafeAreaProvider>
        </DeferredKeyboardProvider>
      </GestureHandlerRootView>
    </>
  );
}

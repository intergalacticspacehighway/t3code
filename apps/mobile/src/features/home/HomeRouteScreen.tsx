import { useAtomValue } from "@effect/atom-react";
import { uuidv4 } from "../../lib/uuid";
import { use, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useThreadListActions } from "./useThreadListActions";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { useNavigation } from "@react-navigation/native";
import { Platform } from "react-native";
import { useGT, useMessages } from "gt-react-native";
import {
  getFastStartupCache,
  triggerLiveRuntimeStart,
  triggerSecondaryUiReady,
  useLiveRuntimeStarted,
  useSecondaryUiReady,
} from "../../persistence/fast-startup-cache";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import type { WorkspaceEnvironment, WorkspaceState } from "../../state/workspaceModel";
import type { HomeListFilterMenuEnvironment } from "./home-list-filter-menu";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import {
  enterThreadSelection,
  exitThreadSelection,
  IDLE_THREAD_SELECTION,
  type ThreadSelectionState,
} from "@t3tools/client-runtime/state/thread-selection";
import { useThreadSearchHistory } from "./useThreadSearchHistory";

import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import {
  searchThreadShellsAtom,
  steadyNavigationThreadShellsAtom,
  useThreadListOnScreen,
} from "../../state/threads";
import { useLaunchingThreads, usePendingNewTasks } from "../../state/use-pending-new-tasks";
import { useWorkspaceState } from "../../state/workspace";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { HomeScreen } from "./HomeScreen";
import { useHomeListOptions } from "./home-list-options";
import {
  runWhenHomeCovered,
  useAtomValueWhileVisible,
  useHomeRouteVisible,
} from "./home-route-visibility";
import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "./homeThreadList";
import { usePendingTaskListActions } from "./usePendingTaskListActions";
import type { useThreadListActions as UseThreadListActionsFn } from "./useThreadListActions";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { WorkspaceListEmptyDetail } from "../layout/workspace/WorkspaceListEmptyDetail";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { buildHomeListFilterMenuItems, homeListFilterEnvironments } from "./home-list-filter-menu";

interface HomeLiveData {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly catalogState: WorkspaceState;
  readonly environments: ReadonlyArray<
    HomeListFilterMenuEnvironment & Pick<WorkspaceEnvironment, "connectionState">
  >;
}

type ThreadListActions = ReturnType<typeof UseThreadListActionsFn>;

const EMPTY_PENDING_TASKS: ReadonlyArray<PendingNewTask> = [];

function HomeLiveActionsBridge(props: {
  readonly onActions: (actions: ThreadListActions) => void;
}) {
  const actions = useThreadListActions();
  useLayoutEffect(() => {
    props.onActions(actions);
  }, [actions, props]);
  return null;
}

let threadPrewarmScheduled = false;

function scheduleIdleThreadPrewarm() {
  if (threadPrewarmScheduled) return;
  threadPrewarmScheduled = true;
  // After Home + live header have painted and settled, gently pre-warm ThreadRouteScreen,
  // its core view modules (under inlineRequires), and EnvironmentThreads in staggered idle
  // chunks so the first thread tap pays zero cold JS module evaluation.
  setTimeout(() => {
    try {
      require("../threads/ThreadRouteScreen");
      require("../threads/ThreadDetailScreen");
    } catch {}
  }, 550);
  setTimeout(() => {
    try {
      require("../threads/ThreadFeed");
      require("@legendapp/list/keyboard");
      require("../../native/EnrichedMarkdownText");
    } catch {}
  }, 750);
  setTimeout(() => {
    try {
      require("../threads/ThreadComposer");
      const { prewarmEnvironmentThreads } =
        require("@t3tools/client-runtime/state/client-state") as typeof import("@t3tools/client-runtime/state/client-state");
      prewarmEnvironmentThreads();
    } catch {}
  }, 950);
}

const EMPTY_MACHINES_MAP = new Map();

function HomeSecondaryDataBridge(props: {
  readonly visible: boolean;
  readonly searching: boolean;
  readonly usesSplitView: boolean;
  readonly hasNativePrimaryColumn: boolean;
  readonly rawThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onSecondary: (data: {
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly pendingTasks: ReadonlyArray<PendingNewTask>;
    readonly machines: ReadonlyMap<any, any>;
  }) => void;
}) {
  const { visible, searching, usesSplitView, hasNativePrimaryColumn, rawThreads, onSecondary } =
    props;
  useThreadListOnScreen(visible && !searching && (!usesSplitView || hasNativePrimaryColumn));
  const threads = useLaunchingThreads(rawThreads);
  const pendingTasks = usePendingNewTasks();
  const machines = useAtomValue(
    threadListEnvironmentsAtom,
    (state) => state.machineByEnvironmentId,
  );
  useEffect(() => {
    onSecondary({ threads, pendingTasks, machines });
  }, [onSecondary, threads, pendingTasks, machines]);
  return null;
}

function HomeLiveDataBridge(props: {
  readonly visible: boolean;
  readonly searching: boolean;
  readonly usesSplitView: boolean;
  readonly hasNativePrimaryColumn: boolean;
  readonly hasCachedShell: boolean;
  readonly secondaryUiReady: boolean;
  readonly onData: (data: HomeLiveData) => void;
}) {
  const {
    visible,
    searching,
    usesSplitView,
    hasNativePrimaryColumn,
    hasCachedShell,
    secondaryUiReady,
    onData,
  } = props;
  const projects = useProjects();
  const rawThreads = useAtomValueWhileVisible(
    searching ? searchThreadShellsAtom : steadyNavigationThreadShellsAtom,
    visible,
  );
  const { environments: workspaceEnvironments, state: catalogState } = useWorkspaceState();
  const [secondaryData, setSecondaryData] = useState<{
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly pendingTasks: ReadonlyArray<PendingNewTask>;
    readonly machines: ReadonlyMap<any, any>;
  } | null>(null);
  const threads = secondaryData ? secondaryData.threads : rawThreads;
  const pendingTasks = secondaryData ? secondaryData.pendingTasks : EMPTY_PENDING_TASKS;
  const machines = secondaryData ? secondaryData.machines : EMPTY_MACHINES_MAP;
  const environments = useMemo(
    () => homeListFilterEnvironments(workspaceEnvironments, machines),
    [workspaceEnvironments, machines],
  );
  const deliveredLiveRef = useRef(!hasCachedShell);
  const latestDataRef = useRef<HomeLiveData>({
    projects,
    threads,
    pendingTasks,
    catalogState,
    environments,
  });
  useLayoutEffect(() => {
    latestDataRef.current = { projects, threads, pendingTasks, catalogState, environments };
  });

  // Fallback: if live connect hasn't settled within 3.5s, publish current state anyway.
  useEffect(() => {
    if (deliveredLiveRef.current) return;
    const timer = setTimeout(() => {
      if (deliveredLiveRef.current) return;
      deliveredLiveRef.current = true;
      onData(latestDataRef.current);
    }, 3_500);
    return () => clearTimeout(timer);
  }, [onData]);

  useEffect(() => {
    const anyConnected = environments.some((env) => env.connectionState === "connected");
    const settledLive =
      anyConnected &&
      !catalogState.hasSyncingConnectedEnvironment &&
      (threads.length > 0 || catalogState.hasLoadedShellSnapshot);
    if (settledLive) {
      triggerSecondaryUiReady();
      scheduleIdleThreadPrewarm();
    }
    if (!deliveredLiveRef.current) {
      const terminalFailureOrEmpty =
        !catalogState.isLoadingConnections &&
        (!catalogState.hasConnections ||
          catalogState.connectionState === "error" ||
          catalogState.connectionState === "offline");
      if (!settledLive && !terminalFailureOrEmpty) {
        // Avoid redundant full HomeScreen re-renders while the WebSocket is still handshaking.
        return;
      }
      deliveredLiveRef.current = true;
    }
    // Avoid re-rendering all Home rows while another screen covers Home (e.g. visitThread updates).
    if (!visible && deliveredLiveRef.current) return;
    onData({ projects, threads, pendingTasks, catalogState, environments });
  }, [onData, projects, threads, pendingTasks, catalogState, environments, visible]);

  return secondaryUiReady || !hasCachedShell ? (
    <HomeSecondaryDataBridge
      visible={visible}
      searching={searching}
      usesSplitView={usesSplitView}
      hasNativePrimaryColumn={hasNativePrimaryColumn}
      rawThreads={rawThreads}
      onSecondary={setSecondaryData}
    />
  ) : null;
}

function HomeLiveActionsHost(props: {
  readonly hasCachedShell: boolean;
  readonly onActions: (actions: ThreadListActions) => void;
}) {
  const secondaryUiReady = useSecondaryUiReady();
  if (!secondaryUiReady && props.hasCachedShell) return null;
  return <HomeLiveActionsBridge onActions={props.onActions} />;
}

function HomeLiveDataHost(props: {
  readonly visible: boolean;
  readonly searching: boolean;
  readonly usesSplitView: boolean;
  readonly hasNativePrimaryColumn: boolean;
  readonly hasCachedShell: boolean;
  readonly onData: (data: HomeLiveData) => void;
}) {
  const liveStarted = useLiveRuntimeStarted();
  const secondaryUiReady = useSecondaryUiReady();
  if (!liveStarted && props.hasCachedShell) return null;
  return <HomeLiveDataBridge {...props} secondaryUiReady={secondaryUiReady} />;
}

export function HomeRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const nativePrimaryColumn = use(NativePrimaryColumnContext);
  const { layout, setPrimarySidebarSearchQuery, startNewTask } = useAdaptiveWorkspaceLayout();
  const { primarySidebarSearchQuery } = useWorkspacePaneState();
  const selectDetail = useSelectWorkspaceDetail();
  const fastCache = getFastStartupCache();
  const [liveData, setLiveData] = useState<HomeLiveData | null>(null);
  // Stop rebuilding the streaming thread list while Thread covers Home.
  const visible = useHomeRouteVisible();
  const threadsTab = useWorkspaceTabsSelector((state) => state.tabs.threads);
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const searchQuery =
    Platform.OS === "android" ? primarySidebarSearchQuery : (threadsTab?.query ?? localSearchQuery);
  const searching = searchQuery.trim().length > 0;
  const liveDataReady =
    liveData !== null &&
    (liveData.threads.length > 0 || liveData.catalogState.hasLoadedShellSnapshot);
  const projects = liveDataReady ? liveData.projects : fastCache.projects;
  const threads = liveDataReady ? liveData.threads : fastCache.threads;
  const catalogState = liveData ? liveData.catalogState : fastCache.catalogState;
  const environments =
    liveData && liveData.environments.length > 0 ? liveData.environments : fastCache.environments;
  const pendingTasks = liveData ? liveData.pendingTasks : EMPTY_PENDING_TASKS;
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const workspace = useWorkspaceTabControls();
  const [selection, setSelection] = useState<ThreadSelectionState>(IDLE_THREAD_SELECTION);
  const [hasSelectableThreads, setHasSelectableThreads] = useState(() => threads.length > 0);
  const setSearchQuery = (query: string) => {
    if (Platform.OS === "android") setPrimarySidebarSearchQuery(query);
    else if (workspace) workspace.dispatch({ type: "query", query, tab: "threads" });
    else setLocalSearchQuery(query);
  };
  const { remember: rememberQuery } = useThreadSearchHistory(setSearchQuery);
  // Split layouts keep the query; only the stacked layout opens the thread over the list.
  // Android's search field keeps its own open state, which a cleared query would leave open.
  const clearsSearchOnOpen = Platform.OS !== "android" && !layout.usesSplitView;
  const selectThreadRoute = (params: ReactNavigation.RootParamList["Thread"]) => {
    rememberQuery(searchQuery);
    if (searchQuery !== "" && clearsSearchOnOpen && workspace)
      runWhenHomeCovered(() => workspace.cancelSearch("threads"));
    selectDetail({ name: "Thread", params });
  };
  const handleSelectThread = (thread: EnvironmentThreadShell) =>
    selectThreadRoute({ environmentId: String(thread.environmentId), threadId: String(thread.id) });
  const handleNewThreadOnBranch = (thread: EnvironmentThreadShell) => {
    selectThreadRoute({
      draft: {
        requestId: uuidv4(),
        environmentId: String(thread.environmentId),
        projectId: String(thread.projectId),
        branch: thread.branch,
        worktreePath: thread.worktreePath,
      },
    });
  };

  const liveActionsRef = useRef<ThreadListActions | null>(null);
  const queuedActionsRef = useRef<Array<(actions: ThreadListActions) => void>>([]);
  const threadListActions = useMemo<ThreadListActions>(() => {
    const call =
      <K extends keyof ThreadListActions>(key: K) =>
      (...args: Parameters<ThreadListActions[K]>) => {
        const run = (actions: ThreadListActions) =>
          (actions[key] as (...a: unknown[]) => unknown)(...args);
        const current = liveActionsRef.current;
        if (current) return run(current);
        // A row action taken before the live actions mount runs once they do.
        return new Promise((resolve, reject) => {
          queuedActionsRef.current.push((actions) => {
            try {
              resolve(run(actions));
            } catch (error) {
              reject(error);
            }
          });
          triggerLiveRuntimeStart();
          triggerSecondaryUiReady();
        });
      };
    return {
      archiveThread: call("archiveThread") as ThreadListActions["archiveThread"],
      confirmDeleteThread: call("confirmDeleteThread") as ThreadListActions["confirmDeleteThread"],
      settleThread: call("settleThread") as ThreadListActions["settleThread"],
      snoozeThread: call("snoozeThread") as ThreadListActions["snoozeThread"],
      unsnoozeThread: call("unsnoozeThread") as ThreadListActions["unsnoozeThread"],
      unsettleThread: call("unsettleThread") as ThreadListActions["unsettleThread"],
      pinThread: call("pinThread") as ThreadListActions["pinThread"],
      unpinThread: call("unpinThread") as ThreadListActions["unpinThread"],
      setThreadAutoSettle: call("setThreadAutoSettle") as ThreadListActions["setThreadAutoSettle"],
      moveThread: call("moveThread") as ThreadListActions["moveThread"],
      renameThread: call("renameThread") as ThreadListActions["renameThread"],
      regenerateThreadTitle: call(
        "regenerateThreadTitle",
      ) as ThreadListActions["regenerateThreadTitle"],
      settleThreads: call("settleThreads") as ThreadListActions["settleThreads"],
      unsettleThreads: call("unsettleThreads") as ThreadListActions["unsettleThreads"],
      snoozeThreads: call("snoozeThreads") as ThreadListActions["snoozeThreads"],
      unsnoozeThreads: call("unsnoozeThreads") as ThreadListActions["unsnoozeThreads"],
      pinThreads: call("pinThreads") as ThreadListActions["pinThreads"],
      unpinThreads: call("unpinThreads") as ThreadListActions["unpinThreads"],
      regenerateThreadTitles: call(
        "regenerateThreadTitles",
      ) as ThreadListActions["regenerateThreadTitles"],
      markThreadsUnread: call("markThreadsUnread") as ThreadListActions["markThreadsUnread"],
      archiveThreads: call("archiveThreads") as ThreadListActions["archiveThreads"],
      confirmDeleteThreads: call(
        "confirmDeleteThreads",
      ) as ThreadListActions["confirmDeleteThreads"],
    };
  }, [liveActionsRef, queuedActionsRef]);
  const {
    archiveThread,
    confirmDeleteThread,
    settleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    setThreadAutoSettle,
    moveThread,
    renameThread,
    regenerateThreadTitle,
    unsettleThread,
  } = threadListActions;
  const { openPendingTask, confirmDeletePendingTask } =
    usePendingTaskListActions(selectThreadRoute);
  const availableEnvironmentIds = useMemo(
    () => new Set(environments.map((environment) => environment.environmentId)),
    [environments],
  );
  const {
    options: listOptions,
    setSelectedEnvironmentId,
    setSelectedProjectKey,
  } = useHomeListOptions(availableEnvironmentIds);
  const selectedEnvironmentId = listOptions.selectedEnvironmentId;
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: selectedEnvironmentId,
          projectGroupingMode: listOptions.projectGroupingMode,
        },
        m,
      ),
    [listOptions.projectGroupingMode, projects, selectedEnvironmentId, m],
  );
  const projectFilterOptions = useMemo(
    () =>
      pickableProjectGroups(
        sortHomeProjectScopes({
          scopes: projectScopes,
          threads,
          pendingTasks: [],
          projectSortOrder: "updated_at",
        }),
      ).map((scope) => ({
        key: scope.key,
        label: scope.title,
      })),
    [projectScopes, threads],
  );
  const selectedProjectKey =
    resolveHomeProjectFilterScope(projectScopes, projects, listOptions)?.key ?? null;
  const selectionResetKey = `${selectedEnvironmentId ?? "all"}:${selectedProjectKey ?? "all"}:${searchQuery.trim()}`;
  const [lastSelectionResetKey, setLastSelectionResetKey] = useState(selectionResetKey);
  const resetSelection = lastSelectionResetKey !== selectionResetKey;
  if (resetSelection) {
    setLastSelectionResetKey(selectionResetKey);
  }
  const effectiveSelection =
    (resetSelection || !visible) && selection.active ? exitThreadSelection() : selection;
  if (effectiveSelection !== selection) {
    setSelection(effectiveSelection);
  }

  if (layout.usesSplitView && !nativePrimaryColumn) {
    return (
      <WorkspaceListEmptyDetail
        hasConnections={catalogState.hasConnections}
        onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
        onStartNewTask={startNewTask}
      />
    );
  }

  return (
    <>
      <HomeLiveDataHost
        visible={visible}
        searching={searching}
        usesSplitView={layout.usesSplitView}
        hasNativePrimaryColumn={Boolean(nativePrimaryColumn)}
        hasCachedShell={fastCache.hasCachedShell}
        onData={setLiveData}
      />
      <HomeLiveActionsHost
        hasCachedShell={fastCache.hasCachedShell}
        onActions={(actions) => {
          liveActionsRef.current = actions;
          const queued = queuedActionsRef.current.splice(0);
          for (const run of queued) run(actions);
        }}
      />
      <WorkspaceListHeader
        accessibilityLabel={gt`T3 Code, Threads`}
        onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          placeholder: gt({ context: "search field placeholder" })`Search`,
          accessibilityLabel: gt`Search threads`,
        }}
        filter={{
          customized: selectedEnvironmentId !== null || selectedProjectKey !== null,
          items: buildHomeListFilterMenuItems(
            {
              environments,
              projects: projectFilterOptions,
              selectedEnvironmentId,
              selectedProjectKey,
              onEnvironmentChange: setSelectedEnvironmentId,
              onProjectChange: setSelectedProjectKey,
              ...(hasSelectableThreads && !effectiveSelection.active
                ? { onSelectThreads: () => setSelection(enterThreadSelection()) }
                : {}),
            },
            m,
          ),
        }}
      />

      <HomeScreen
        bulkActions={threadListActions}
        catalogState={catalogState}
        environments={environments}
        onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
        onArchiveThread={archiveThread}
        onDeleteThread={confirmDeleteThread}
        onSettleThread={settleThread}
        onSnoozeThread={snoozeThread}
        onUnsnoozeThread={unsnoozeThread}
        onUnsettleThread={unsettleThread}
        onPinThread={pinThread}
        onUnpinThread={unpinThread}
        onSetThreadAutoSettle={setThreadAutoSettle}
        onMoveThread={moveThread}
        onRenameThread={renameThread}
        onRegenerateThreadTitle={regenerateThreadTitle}
        onEnvironmentChange={setSelectedEnvironmentId}
        onProjectChange={setSelectedProjectKey}
        onOpenSettings={() => selectTab("settings")}
        onOpenThread={selectThreadRoute}
        onSearchQueryChange={setSearchQuery}
        onSelectThread={handleSelectThread}
        onSelectPendingTask={openPendingTask}
        onDeletePendingTask={confirmDeletePendingTask}
        onNewThreadOnBranch={handleNewThreadOnBranch}
        onNewThreadInProject={(project) => {
          selectThreadRoute({
            draft: {
              requestId: uuidv4(),
              environmentId: String(project.environmentId),
              projectId: String(project.id),
              title: project.title,
            },
          });
        }}
        onSelectionChange={setSelection}
        onHasSelectableThreadsChange={setHasSelectableThreads}
        onStartNewTask={startNewTask}
        pendingTasks={pendingTasks}
        projectGroupingMode={listOptions.projectGroupingMode}
        projects={projects}
        projectSortOrder={listOptions.projectSortOrder}
        searchQuery={searchQuery}
        selectedEnvironmentId={selectedEnvironmentId}
        selectedProjectKey={selectedProjectKey}
        selection={effectiveSelection}
        threads={threads}
        visible={visible}
      />
    </>
  );
}

import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { Dimensions, Platform } from "react-native";

import { environmentCatalog } from "./connection/catalog";
import { prewarmDpopProofKeyPair } from "./features/cloud/dpop";
import {
  disposeOnFoundationReplace,
  type FoundationHotModule,
} from "./lib/foundation-fast-refresh";
import {
  getFastStartupCache,
  onLiveRuntimeStart,
  onSecondaryUiReady,
} from "./persistence/fast-startup-cache";
import { appAtomRegistry } from "./state/atom-registry";
import { mobilePreferencesAtom } from "./state/preferences";
import { shellCachesReadAtom } from "./state/shell";

declare const module: { readonly hot?: FoundationHotModule } | undefined;

// Bound how long App evaluation waits for the saved catalog and initial native I/O kickoff so a
// locked keychain or slow storage never delays rendering the shell.
const EARLY_STARTUP_CAP_MS = 25;
// Brief yield after catalog hydration so supervisor fibers read credentials and dispatch their
// first native HTTP request before App's module graph occupies the JS thread.
const CONNECTION_KICKOFF_YIELD_MS = 4;

// hold the first connection attempt until Home paints its cached rows (or a cap), so
// the socket handshake and first sync run after the rows and not between them and the launch.
const CONNECTION_GATE_CAP_MS = 3_000;
const CONNECTION_GATE_ENABLED = false;
{
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const timer = setTimeout(() => release(), CONNECTION_GATE_CAP_MS);
  const g = globalThis as {
    __T3_LAUNCH_DEFERRAL_ARMED__?: boolean;
    __T3_CONNECTION_GATE__?: Promise<void>;
    __T3_RELEASE_CONNECTION_GATE__?: () => void;
  };
  g.__T3_LAUNCH_DEFERRAL_ARMED__ = true;
  if (CONNECTION_GATE_ENABLED) g.__T3_CONNECTION_GATE__ = gate;
  g.__T3_RELEASE_CONNECTION_GATE__ = () => {
    clearTimeout(timer);
    release();
  };
}

// Defer DPoP ECDSA key prewarm until after Home rows paint (unused for direct connections).
{
  const g = globalThis as {
    __T3_HOME_ROWS_SETTLED__?: boolean;
    __T3_ON_HOME_ROWS_SETTLED__?: Array<() => void>;
  };
  if (g.__T3_HOME_ROWS_SETTLED__) {
    prewarmDpopProofKeyPair();
  } else {
    (g.__T3_ON_HOME_ROWS_SETTLED__ ??= []).push(() => prewarmDpopProofKeyPair());
  }
}

/**
 * On wide iOS layouts (iPad / unfolded columns), starts reading the remembered thread's cached
 * snapshot and registers its opening-session subscription as soon as preferences and the saved
 * catalog resolve, instead of waiting for navigation to mount and run `launchWorkspaceURL`.
 */
function startRememberedThreadPreopen(): () => void {
  if (Platform.OS !== "ios") return () => {};
  if (!Platform.isPad && Dimensions.get("window").width < 600) return () => {};

  let done = false;
  let unsubPrefs: (() => void) | null = null;
  let unsubCatalog: (() => void) | null = null;

  const stop = () => {
    if (done) return;
    done = true;
    unsubPrefs?.();
    unsubCatalog?.();
    unsubPrefs = null;
    unsubCatalog = null;
  };

  const tryOpen = () => {
    if (done) return;
    const prefsResult = appAtomRegistry.get(mobilePreferencesAtom);
    if (AsyncResult.isInitial(prefsResult)) return;
    if (!AsyncResult.isSuccess(prefsResult)) {
      stop();
      return;
    }
    const thread = prefsResult.value.workspaceSelections?.threads;
    if (!thread) {
      stop();
      return;
    }
    const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    if (!catalog.isReady) return;
    stop();
    const environmentId = thread.environmentId as EnvironmentId;
    if (catalog.entries.get(environmentId)?.enabled !== true) return;
    const { startOpeningEnvironmentThread } =
      require("./state/threads") as typeof import("./state/threads");
    startOpeningEnvironmentThread(environmentId, thread.threadId as ThreadId);
  };

  unsubPrefs = appAtomRegistry.subscribe(mobilePreferencesAtom, tryOpen);
  unsubCatalog = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, tryOpen);
  tryOpen();
  return stop;
}

const fastStartupCache = getFastStartupCache();

const startupDisposers: Array<() => void> = [appAtomRegistry.mount(mobilePreferencesAtom)];

if (fastStartupCache.hasCachedShell) {
  // Cached Home rows are already available synchronously from SQLite; defer mounting
  // the heavy connection/RPC/contracts graph until right after Home paints its first frame.
  startupDisposers.push(
    onLiveRuntimeStart(() => {
      startupDisposers.push(appAtomRegistry.mount(shellCachesReadAtom));
    }),
    onSecondaryUiReady(() => {
      startupDisposers.push(startRememberedThreadPreopen());
    }),
  );
} else {
  startupDisposers.push(
    appAtomRegistry.mount(shellCachesReadAtom),
    startRememberedThreadPreopen(),
  );
}

disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, () => {
  for (const dispose of startupDisposers) dispose();
});

let earlyStartupReady: Promise<void> | null = null;

/**
 * Resolves once the connection catalog is hydrated and enabled environments have had a brief
 * window to start native storage and network I/O before App evaluates, or after a short cap so
 * offline or locked launches never stall.
 */
export function waitForEarlyStartup(): Promise<void> {
  if (fastStartupCache.hasCachedShell) {
    return Promise.resolve();
  }
  earlyStartupReady ??= new Promise<void>((resolve) => {
    let settled = false;
    let unsubCatalog: (() => void) | null = null;
    let capTimer: ReturnType<typeof setTimeout> | null = null;
    let yieldTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      unsubCatalog?.();
      unsubCatalog = null;
      if (capTimer !== null) {
        clearTimeout(capTimer);
        capTimer = null;
      }
      if (yieldTimer !== null) {
        clearTimeout(yieldTimer);
        yieldTimer = null;
      }
    };

    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onCatalog = () => {
      if (settled) return;
      const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
      if (!catalog.isReady) return;
      unsubCatalog?.();
      unsubCatalog = null;
      let hasEnabled = false;
      for (const entry of catalog.entries.values()) {
        if (entry.enabled) {
          hasEnabled = true;
          break;
        }
      }
      if (!hasEnabled) {
        done();
        return;
      }
      yieldTimer = setTimeout(done, CONNECTION_KICKOFF_YIELD_MS);
    };

    capTimer = setTimeout(done, EARLY_STARTUP_CAP_MS);
    unsubCatalog = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, onCatalog);
    onCatalog();
  });
  return earlyStartupReady;
}

// Defer loading expo-constants and expo-observe until after Home rows paint (~70-90 ms on cold start).
export let crashReportingAvailable = false;

interface PromiseRejectionTracker {
  readonly enablePromiseRejectionTracker?: (options: {
    readonly allRejections: boolean;
    readonly onUnhandled: (id: number, rejection: unknown) => void;
  }) => void;
}

let initialized = false;
let relayUrlCache: unknown;
let appVariantCache: unknown;
let latestConfiguration = 0;

function ensureObserveLoaded() {
  if (initialized) return;
  initialized = true;
  const Constants = (require("expo-constants") as typeof import("expo-constants")).default;
  const { Observe } = require("expo-observe") as typeof import("expo-observe");
  relayUrlCache = Constants.expoConfig?.extra?.relay?.url;
  appVariantCache = Constants.expoConfig?.extra?.appVariant;
  crashReportingAvailable = typeof relayUrlCache === "string" && relayUrlCache.trim() !== "";
  // React Native tracks unhandled rejections only in development, for LogBox; Observe has no hook.
  if (!__DEV__) {
    const hermes: PromiseRejectionTracker | undefined = Reflect.get(globalThis, "HermesInternal");
    hermes?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id, rejection) => Observe.reportError(rejection),
    });
  }
}

// While sending is off, a dispatch pass drops what it finds, so one runs before turning it back on.
// Best effort: Observe skips the pass while it is backing off from a failed send.
export async function setCrashReportsEnabled(enabled: boolean) {
  ensureObserveLoaded();
  const { Observe } = require("expo-observe") as typeof import("expo-observe");
  const configuration = ++latestConfiguration;
  const dispatchingEnabled = crashReportingAvailable && enabled;
  if (dispatchingEnabled) {
    await Observe.dispatchEvents();
    if (configuration !== latestConfiguration) return;
  }
  Observe.configure({
    dispatchingEnabled,
    ...(typeof appVariantCache === "string" ? { environment: appVariantCache } : {}),
  });
}

function configureObserveOnStartup() {
  ensureObserveLoaded();
  if (!crashReportingAvailable) {
    void setCrashReportsEnabled(false);
  } else {
    const changedSinceLoad = () => latestConfiguration !== 0;
    void import("../../persistence/imperative")
      .then(({ loadPreferences }) => loadPreferences())
      .then(
        (preferences) =>
          changedSinceLoad()
            ? undefined
            : setCrashReportsEnabled(preferences.crashReportsEnabled !== false),
        (error: unknown) => console.warn("[observe] could not read the crash report setting", error),
      )
      .catch((error: unknown) => {
        console.warn("[observe] could not apply the crash report setting", error);
      });
  }
}

// Defer loading expo-constants / expo-observe and Observe.configure until after Home rows paint.
{
  const g = globalThis as {
    __T3_HOME_ROWS_SETTLED__?: boolean;
    __T3_ON_HOME_ROWS_SETTLED__?: Array<() => void>;
  };
  if (g.__T3_HOME_ROWS_SETTLED__) {
    configureObserveOnStartup();
  } else {
    let ran = false;
    const run = () => {
      if (ran) return;
      ran = true;
      configureObserveOnStartup();
    };
    (g.__T3_ON_HOME_ROWS_SETTLED__ ??= []).push(run);
    setTimeout(run, 8_000);
  }
}

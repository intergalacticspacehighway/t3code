// Must stay first: the render counter and behavior probe wrap the DevTools hook before any React commit.
import "./src/features/development/render-counter-entry";
import "./src/features/development/behavior-probe-entry";
import "./src/launch-splash";
// Crash reporting loads preferences, which can load GT and capture Hermes's Intl constructors.
import "./src/i18n/intl-polyfills";
import "./src/features/files/text-decoder-polyfill";
import "./src/i18n/initializeI18n";
// Record errors thrown while the rest of the app loads.
import "./src/features/observability/observe";
// Pin the splash screen and start storage/connection startup before evaluating App's UI graph.
import { waitForEarlyStartup } from "./src/startup";
import { getFastStartupCache } from "./src/persistence/fast-startup-cache";
import { createElement, useEffect, useState, type ComponentType } from "react";
import { AppRegistry, LogBox } from "react-native";

if (process.env.EXPO_PUBLIC_SHOWCASE === "1") {
  LogBox.ignoreAllLogs();
}

let loadedApp: ComponentType | null = null;
let loadAppPromise: Promise<ComponentType> | null = null;

function loadApp(): ComponentType {
  if (loadedApp !== null) return loadedApp;
  require("react-native-gesture-handler");
  const { featureFlags } = require("react-native-screens") as typeof import("react-native-screens");
  // Enables iOS FormSheet sizing for nested native stacks in non-fitToContents sheets.
  featureFlags.experiment.synchronousScreenUpdatesEnabled = true;
  loadedApp = (require("./src/App") as typeof import("./src/App")).default;
  return loadedApp;
}

function startAppLoad(): Promise<ComponentType> {
  loadAppPromise ??= waitForEarlyStartup().then(loadApp);
  return loadAppPromise;
}

if (getFastStartupCache().hasCachedShell) {
  // Synchronously load App so commit 0 mounts Home directly without a null render turn.
  loadApp();
} else {
  void startAppLoad();
}

function LaunchRoot() {
  const [App, setApp] = useState<ComponentType | null>(() => loadedApp);
  useEffect(() => {
    if (App !== null) return;
    let active = true;
    void startAppLoad().then((resolved) => {
      if (active) setApp(() => resolved);
    });
    return () => {
      active = false;
    };
  }, [App]);
  return App === null ? null : createElement(App);
}

if (__DEV__) {
  const { registerRootComponent } = require("expo") as typeof import("expo");
  registerRootComponent(LaunchRoot);
} else {
  AppRegistry.registerComponent("main", () => LaunchRoot);
}

import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import {
  getFastStartupCache,
  onSecondaryUiReady,
} from "../persistence/fast-startup-cache";
import { appAtomRegistry } from "./atom-registry";

let hasConnectionsValue = getFastStartupCache().hasCachedShell;
const connectionListeners = new Set<() => void>();

let environmentLabelsValue: ReadonlyMap<EnvironmentId, string> =
  getFastStartupCache().environmentLabelsById;
const labelListeners = new Set<() => void>();

function setHasConnections(next: boolean) {
  if (hasConnectionsValue === next) return;
  hasConnectionsValue = next;
  for (const listener of connectionListeners) listener();
}

function setEnvironmentLabels(next: ReadonlyMap<EnvironmentId, string>) {
  if (environmentLabelsValue === next) return;
  environmentLabelsValue = next;
  for (const listener of labelListeners) listener();
}

onSecondaryUiReady(() => {
  const { workspaceConnections } =
    require("./workspace") as typeof import("./workspace");
  appAtomRegistry.subscribe(
    workspaceConnections.stateAtom,
    (state) => {
      setHasConnections(state.hasConnections);
    },
    { immediate: true },
  );
  const { savedEnvironmentLabelsAtom } =
    require("./use-remote-environment-registry") as typeof import("./use-remote-environment-registry");
  if (savedEnvironmentLabelsAtom) {
    appAtomRegistry.subscribe(
      savedEnvironmentLabelsAtom,
      (labels: ReadonlyMap<EnvironmentId, string>) => {
        setEnvironmentLabels(labels);
      },
      { immediate: true },
    );
  }
});

/**
 * Lightweight boolean for Home chrome (FAB, header, bottom nav) that reads the
 * synchronous startup cache without evaluating `state/workspace.ts`, `connection/catalog.ts`,
 * or `@t3tools/contracts` before cached Home rows paint.
 */
export function useFastHasConnections(): boolean {
  return useSyncExternalStore(
    (cb) => {
      connectionListeners.add(cb);
      return () => {
        connectionListeners.delete(cb);
      };
    },
    () => hasConnectionsValue,
    () => hasConnectionsValue,
  );
}

/**
 * Lightweight saved environment labels map backed by the synchronous startup cache
 * until the live connection runtime starts after cached Home rows paint.
 */
export function useFastSavedEnvironmentLabels(): ReadonlyMap<EnvironmentId, string> {
  return useSyncExternalStore(
    (cb) => {
      labelListeners.add(cb);
      return () => {
        labelListeners.delete(cb);
      };
    },
    () => environmentLabelsValue,
    () => environmentLabelsValue,
  );
}

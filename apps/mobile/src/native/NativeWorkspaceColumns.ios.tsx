import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";
import type { NativeLayoutMetrics } from "../lib/reserved-regions";
import { useNativeLayoutMetrics } from "./native-layout-metrics";

export { NATIVE_METRICS_TIMEOUT_MS } from "./native-layout-metrics";

const nativeControls = requireOptionalNativeModule<{
  readonly supportsWorkspaceColumns?: boolean;
  readonly ViewPrototypes?: { readonly T3NativeControls_LayoutMetrics?: unknown };
}>("T3NativeControls");
export const NATIVE_WORKSPACE_COLUMNS_SUPPORTED =
  Platform.OS === "ios" && Platform.isPad && nativeControls?.supportsWorkspaceColumns === true;

/** Whether a window with these metrics lays the workspace out in UIKit columns. */
export function nativeWorkspaceColumnsSupportedFor(metrics: NativeLayoutMetrics | null) {
  return (
    NATIVE_WORKSPACE_COLUMNS_SUPPORTED ||
    (nativeControls?.supportsWorkspaceColumns === true && metrics?.hasHinge === true)
  );
}

export function useNativeWorkspaceColumnsReady() {
  // Do not stall initial Home render on ordinary iPhones waiting for a hinge probe;
  // WorkspaceStackNavigator updates dynamically if T3LayoutMetricsView reports a hinge.
  return true;
}

export function useNativeWorkspaceColumnsSupported() {
  return nativeWorkspaceColumnsSupportedFor(useNativeLayoutMetrics());
}

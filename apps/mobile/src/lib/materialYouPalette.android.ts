import { Platform } from "react-native";

import type { MaterialYouPalettes } from "./materialYouPalette";

export const isSystemColorsAvailable =
  Platform.OS === "android" && Number(Platform.Version) >= 31;

export function readSystemColorPalettes(): MaterialYouPalettes | null {
  if (!isSystemColorsAvailable) return null;
  const { getMaterialColors, isDynamicColorAvailable } =
    require("@expo/ui/jetpack-compose") as typeof import("@expo/ui/jetpack-compose");
  if (!isDynamicColorAvailable) return null;

  return {
    light: getMaterialColors({ scheme: "light" }),
    dark: getMaterialColors({ scheme: "dark" }),
  };
}

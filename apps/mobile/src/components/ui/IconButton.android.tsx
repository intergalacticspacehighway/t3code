import type { IconButtonProps } from "./IconButton.types";
import { Pressable, View } from "react-native";

import { useControlTheme } from "./useControlTheme";
import { useAndroidControlSizing } from "./useAndroidControlSizing";
import { SymbolView } from "./AppSymbol";

export function IconButton(props: IconButtonProps) {
  const { colors, colorScheme } = useControlTheme();
  const { iconSize, buttonSize } = useAndroidControlSizing();
  const variant = props.variant ?? "standard";
  const containerColor =
    variant === "standard"
      ? "transparent"
      : props.disabled
        ? colors["--color-subtle-strong"]
        : variant === "primary"
          ? colors["--color-primary"]
          : variant === "danger"
            ? colors["--color-danger"]
            : colors["--color-secondary"];
  const iconTint = props.disabled
    ? "accent-icon-subtle"
    : variant === "primary"
      ? "accent-primary-foreground"
      : variant === "danger"
        ? "accent-danger-foreground"
        : variant === "tonal"
          ? "accent-secondary-foreground"
          : (props.tintColorClassName ?? "accent-foreground");
  const rippleColor =
    colorScheme === "dark" ? "rgba(255, 255, 255, 0.14)" : "rgba(0, 0, 0, 0.10)";
  const radius = buttonSize / 2;
  return (
    <View
      style={{
        width: buttonSize,
        height: buttonSize,
        borderRadius: radius,
        overflow: "hidden",
        backgroundColor: containerColor,
      }}
    >
      <Pressable
        accessibilityLabel={props.accessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{
          disabled: Boolean(props.disabled),
          ...(props.selected !== undefined ? { selected: props.selected } : {}),
        }}
        android_ripple={{ color: rippleColor, borderless: false, radius }}
        disabled={Boolean(props.disabled)}
        onPress={props.onPress}
        style={{
          width: buttonSize,
          height: buttonSize,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <SymbolView
          name={props.icon === "ellipsis" ? { ios: "ellipsis", android: "more_vert" } : props.icon}
          size={iconSize * (props.iconScale ?? 1)}
          tintColorClassName={iconTint}
          type="monochrome"
        />
      </Pressable>
    </View>
  );
}

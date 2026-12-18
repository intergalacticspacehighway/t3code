import type { FloatingActionButtonProps } from "./FloatingActionButton.types";
import { Pressable, Text } from "react-native";
import { useAndroidControlSizing } from "./useAndroidControlSizing";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { useScaledTextRole } from "../../features/settings/appearance/useScaledTextRole";
import { SymbolView } from "./AppSymbol";

export function FloatingActionButton(props: FloatingActionButtonProps) {
  const { themeVariables: colors } = useAppearancePreferences();
  const typography = useScaledTextRole("footnote");
  const { scale, iconSize: standardIconSize, fabSize, largeFabSize } = useAndroidControlSizing();
  const buttonSize = props.variant === "large" ? largeFabSize : fabSize;
  const primary = props.tone === "primary";
  const containerColor = colors[primary ? "--color-primary" : "--color-secondary"];
  const contentColor =
    colors[primary ? "--color-primary-foreground" : "--color-secondary-foreground"];
  const iconSize = props.variant === "large" ? Math.round(36 * scale) : standardIconSize;
  const extended = props.variant === "extended" && props.expanded !== false;
  return (
    <Pressable
      accessible
      accessibilityRole="button"
      accessibilityLabel={props.label}
      android_ripple={{ foreground: true }}
      onPress={props.onPress}
      className={props.className}
      style={[
        {
          height: buttonSize,
          minWidth: buttonSize,
          width: extended ? undefined : buttonSize,
          paddingHorizontal: extended ? 16 : 0,
          borderRadius: props.variant === "large" ? 28 : 16,
          backgroundColor: containerColor,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: extended ? 10 : 0,
          elevation: 6,
          overflow: "hidden",
        },
        props.style,
      ]}
    >
      <SymbolView name={props.icon} size={iconSize} tintColor={contentColor} />
      {extended ? (
        <Text numberOfLines={1} style={{ color: contentColor, ...typography, fontWeight: "500" }}>
          {props.label}
        </Text>
      ) : null}
    </Pressable>
  );
}

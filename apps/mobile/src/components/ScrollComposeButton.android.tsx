import { useGT } from "gt-react-native";
import { Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useAndroidControlSizing } from "./ui/useAndroidControlSizing";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { resolveScaledTextRole } from "../lib/appearancePreferences";
import { SymbolView } from "./ui/AppSymbol";

/** Pure React Native Material 3 extended/collapsed FAB, avoiding Jetpack Compose startup cost on Home. */
export function ScrollComposeButton(props: {
  readonly expanded: boolean;
  readonly onPress: () => void;
  readonly size?: number;
  readonly className?: string;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const gt = useGT();
  const { appearance, themeVariables: colors } = useAppearancePreferences();
  const typography = resolveScaledTextRole("footnote", appearance.baseFontSize);
  const { iconSize, fabSize: scaledFabSize } = useAndroidControlSizing();
  const fabSize = props.size ?? scaledFabSize;
  const radius = Math.round(16 * (fabSize / 56));
  const bg = colors["--color-primary"];
  const fg = colors["--color-primary-foreground"];
  return (
    <View
      pointerEvents="box-none"
      className={props.className}
      style={[{ left: 20 }, props.style, { height: fabSize }]}
    >
      <Pressable
        onPress={props.onPress}
        accessibilityRole="button"
        accessibilityLabel={gt`New thread`}
        android_ripple={{ foreground: true }}
        style={{
          position: "absolute",
          right: 0,
          top: 0,
          bottom: 0,
          height: fabSize,
          width: props.expanded ? undefined : fabSize,
          minWidth: fabSize,
          paddingHorizontal: props.expanded ? 16 : 0,
          borderRadius: radius,
          backgroundColor: bg,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: props.expanded ? 10 : 0,
          elevation: 6,
          overflow: "hidden",
        }}
      >
        <SymbolView name="square.and.pencil" size={iconSize} tintColor={fg} />
        {props.expanded ? (
          <Text
            numberOfLines={1}
            style={{
              color: fg,
              fontSize: typography.fontSize,
              lineHeight: typography.lineHeight,
              fontWeight: "500",
            }}
          >
            {gt`New thread`}
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
}

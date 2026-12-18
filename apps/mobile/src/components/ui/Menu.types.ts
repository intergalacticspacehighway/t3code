import type { MenuAction, MenuView } from "@react-native-menu/menu";
import type { ComponentProps, ReactNode } from "react";
import type { AccessibilityProps } from "react-native";

export type MenuProps = Omit<ComponentProps<typeof MenuView>, "children" | "themeVariant" | "actions"> &
  Pick<AccessibilityProps, "accessible" | "accessibilityLabel" | "accessibilityRole"> & {
    readonly actions?: readonly MenuAction[];
    readonly getActions?: () => readonly MenuAction[];
    readonly children: ReactNode;
    readonly className?: string;
  };

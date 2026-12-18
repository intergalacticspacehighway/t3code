import * as SplashScreen from "expo-splash-screen";
import { Platform } from "react-native";

// index.ts imports this first: React Native's first content would otherwise auto-hide the splash
// before Home holds it for its cached rows.
void SplashScreen.preventAutoHideAsync().catch(() => {});
// The iOS splash shows the welcome art; Home fades in under it rather than cutting. Welcome
// covers the splash with an identical first frame, so the fade is invisible there.
if (Platform.OS === "ios") SplashScreen.setOptions({ fade: true, duration: 250 });
// Home holds the splash until its rows are laid out, so removing it without a fade shows the
// finished screen at once instead of fading it in.
else SplashScreen.setOptions({ fade: false });

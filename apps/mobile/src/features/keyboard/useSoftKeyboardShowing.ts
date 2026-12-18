import { useSyncExternalStore } from "react";
import { KeyboardController } from "react-native-keyboard-controller/src/module";
import { KeyboardEvents } from "react-native-keyboard-controller/src/bindings";

// `useKeyboardState` only flips on willShow and didHide. This follows the will-events, so a
// layout that makes room for the keyboard gives it back as soon as the keyboard starts hiding.
let keyboardShowing = KeyboardController.isVisible();
let keyboardHeight = KeyboardController.state()?.height ?? 0;
function subscribeKeyboardShowing(onChange: () => void) {
  keyboardShowing = KeyboardController.isVisible();
  const willShow = KeyboardEvents.addListener("keyboardWillShow", (event) => {
    keyboardShowing = true;
    keyboardHeight = event.height ?? 0;
    onChange();
  });
  const willHide = KeyboardEvents.addListener("keyboardWillHide", () => {
    keyboardShowing = false;
    keyboardHeight = 0;
    onChange();
  });
  return () => {
    willShow.remove();
    willHide.remove();
  };
}
const getKeyboardShowing = () => keyboardShowing;
const getKeyboardHeight = () => keyboardHeight;

export function useSoftKeyboardShowing() {
  return useSyncExternalStore(subscribeKeyboardShowing, getKeyboardShowing);
}

export function useSoftKeyboardHeight() {
  return useSyncExternalStore(subscribeKeyboardShowing, getKeyboardHeight);
}

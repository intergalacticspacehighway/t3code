import { useEffect, type ReactNode } from "react";

import { cloudAccountService, deactivateCloudRelayAccount } from "./cloudAccountService";
import { resolveCloudPublicConfig } from "./publicConfig";

const cloudConfig = resolveCloudPublicConfig();
// Build-time constant: null when this build has no cloud config.
const publishableKey = cloudConfig.relay.url ? cloudConfig.clerk.publishableKey : null;

let clerkAttached = false;
export function ensureClerkAttached() {
  if (clerkAttached) return;
  clerkAttached = true;
  if (publishableKey) {
    const { getClerkInstance } = require("@clerk/expo") as typeof import("@clerk/expo");
    const { resourceCache } =
      require("@clerk/expo/resource-cache") as typeof import("@clerk/expo/resource-cache");
    cloudAccountService.attach(
      getClerkInstance({ publishableKey, __experimental_resourceCache: resourceCache }),
    );
  } else {
    deactivateCloudRelayAccount();
  }
}

export function ClerkBootstrap() {
  useEffect(() => {
    ensureClerkAttached();
  }, []);
  return null;
}

export function CloudAuthProvider(props: { readonly children: ReactNode }) {
  if (!publishableKey) {
    return props.children;
  }

  ensureClerkAttached();
  const { ClerkProvider } = require("@clerk/expo") as typeof import("@clerk/expo");
  const { resourceCache } =
    require("@clerk/expo/resource-cache") as typeof import("@clerk/expo/resource-cache");
  const { tokenCache } =
    require("@clerk/expo/token-cache") as typeof import("@clerk/expo/token-cache");

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      tokenCache={tokenCache}
      __experimental_resourceCache={resourceCache}
    >
      {props.children}
    </ClerkProvider>
  );
}

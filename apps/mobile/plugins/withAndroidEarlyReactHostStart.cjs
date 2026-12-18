const { withMainApplication } = require("expo/config-plugins");

// Starts React Native from Application.onCreate (react-native#60061) so the JS bundle loads while
// Android creates the activity, instead of after MainActivity asks for the host.
const START_CALL = "reactHost.start()";
const LIFECYCLE_CALL = "ApplicationLifecycleDispatcher.onApplicationCreate(this)";

module.exports = function withAndroidEarlyReactHostStart(config) {
  return withMainApplication(config, (nextConfig) => {
    const source = nextConfig.modResults.contents;
    if (source.includes(START_CALL)) return nextConfig;
    if (!source.includes(LIFECYCLE_CALL)) {
      throw new Error(`withAndroidEarlyReactHostStart: ${LIFECYCLE_CALL} not found in MainApplication`);
    }
    nextConfig.modResults.contents = source.replace(
      LIFECYCLE_CALL,
      `${LIFECYCLE_CALL}\n    ${START_CALL}`,
    );
    return nextConfig;
  });
};

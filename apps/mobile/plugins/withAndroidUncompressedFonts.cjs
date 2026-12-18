const { withAppBuildGradle } = require("expo/config-plugins");

// MainApplication registers the bundled fonts at launch. Compressed fonts are inflated on the main
// thread there (about 18 ms for MesloLGS NF on a Pixel 9a); stored fonts are a plain copy.
const NO_COMPRESS = "noCompress += ['ttf', 'otf']";

module.exports = function withAndroidUncompressedFonts(config) {
  return withAppBuildGradle(config, (nextConfig) => {
    const gradle = nextConfig.modResults.contents;
    if (gradle.includes(NO_COMPRESS)) return nextConfig;
    nextConfig.modResults.contents = gradle.replace(
      /androidResources \{\n/,
      (match) => `${match}        ${NO_COMPRESS}\n`,
    );
    return nextConfig;
  });
};

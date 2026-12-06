// web-ext configuration (https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/)
// Dev-only files are excluded from `web-ext lint` and `web-ext build` packages.
export default {
  ignoreFiles: [
    "scripts",
    "scripts/**",
    "screenshots",
    "screenshots/**",
    "tests",
    "tests/**",
    "canary",
    "canary/**",
    "build",
    "build/**",
    ".github",
    ".github/**",
    "dist",
    "dist/**",
    "README.md",
    "PRIVACY.md",
    "REVIEWER_NOTES.md",
    "AGENTS.md",
    "web-ext-config.mjs",
    "web-ext-artifacts",
    "web-ext-artifacts/**",
  ],
};

abi <abi/4.0>,
include <tunables/global>

# electron-builder's own profile (Ubuntu 24.04 and later: user namespaces for
# Chromium's and the web view's sandbox), for the real program behind the
# launcher too (scripts/linux-launcher.js): shroudly-bin in the Electron
# builds, lib/shroudly in the Tauri build.
profile "${executable}" "/opt/${sanitizedProductName}/{${executable},${executable}-bin,lib/${executable}}" flags=(unconfined) {
  userns,

  # Site-specific additions and overrides. See local/README for details.
  include if exists <local/${executable}>
}

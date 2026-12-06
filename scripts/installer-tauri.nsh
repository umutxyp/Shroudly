; The Windows 10 and 11 installer of the Tauri build (electron-builder-tauri.js):
; the same installer script, with Microsoft Edge WebView2 installed where it
; is missing (installer.nsh, customInstall). SHROUDLY_WV2_SETUP, Microsoft's
; installer for it, is fetched and checked by scripts/fetch-webview2.js.
!define SHROUDLY_TAURI
!ifndef SHROUDLY_WV2_SETUP
  !define SHROUDLY_WV2_SETUP "${__FILEDIR__}\..\tauri\webview2\MicrosoftEdgeWebview2Setup.exe"
!endif
!include "${__FILEDIR__}\installer.nsh"

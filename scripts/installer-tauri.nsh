; The Windows 10 and 11 installer of the Tauri build (electron-builder-tauri.js):
; the same installer script, with Microsoft Edge WebView2 installed where it
; is missing (installer.nsh, customInstall; webview2-install.ps1 downloads
; Microsoft's installer and checks its signature).
!define SHROUDLY_TAURI
!include "${__FILEDIR__}\installer.nsh"

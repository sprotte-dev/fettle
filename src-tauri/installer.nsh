; What the installer for Windows does in addition to the template of Tauri.

; Instead of a text about other apps and restarting the computer.
!define MUI_WELCOMEPAGE_TEXT "This installs Fettle for your user account.$\r$\n$\r$\nClick Next to continue."

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    ; The name and the picture for notifications, see `register` in src/notifications/windows.rs.
    DeleteRegKey HKCU "Software\Classes\AppUserModelId\${BUNDLEID}"

    ; The Jira login is not in the folder with the data, see crates/fettle-core/src/credentials.rs.
    ; The 1 is CRED_TYPE_GENERIC.
    ${If} $DeleteAppDataCheckboxState = 1
      System::Call 'advapi32::CredDeleteW(w "jira.${BUNDLEID}", i 1, i 0)'

      ; If Fettle was still open, WebView2 needs a moment to let go of its files.
      ${For} $R0 1 40
        ${IfNot} ${FileExists} "$LOCALAPPDATA\${BUNDLEID}\*.*"
          ${Break}
        ${EndIf}
        Sleep 250
        RMDir /r "$LOCALAPPDATA\${BUNDLEID}"
      ${Next}
    ${EndIf}
    ; Only when it is empty. The first try comes too early if Fettle was still open.
    RMDir "$INSTDIR"
  ${EndIf}
!macroend

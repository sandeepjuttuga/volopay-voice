; Yap used to be called "Volopay Voice". Remove that copy first so the two don't
; end up side by side. Settings and sign-in are kept (they live under the app id).
!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Volopay Voice" "InstallLocation"
  StrCmp $0 "" yap_no_old_copy
    IfFileExists "$0\uninstall.exe" 0 yap_no_old_copy
      ExecWait '"$0\uninstall.exe" /S _?=$0'
      Delete "$0\uninstall.exe"
      RMDir "$0"
  yap_no_old_copy:
!macroend

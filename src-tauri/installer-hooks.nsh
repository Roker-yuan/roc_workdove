!define LEGACY_LOCATION_KEY "Software\workdove\WorkDove"
!define LEGACY_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\WorkDove"

Var LegacyInstallDir

!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $LegacyInstallDir HKCU "${LEGACY_LOCATION_KEY}" ""
  ReadRegStr $R0 HKCU "${LEGACY_UNINSTALL_KEY}" "MainBinaryName"
  ${If} $LegacyInstallDir != ""
  ${AndIf} $R0 == "${MAINBINARYNAME}.exe"
  ${AndIf} ${FileExists} "$LegacyInstallDir\${MAINBINARYNAME}.exe"
    ; Reuse the installed location unless the user selected another directory.
    ${If} $INSTDIR == "$LOCALAPPDATA\${PRODUCTNAME}"
    ${AndIf} $CmdLineInstallDir == ""
      StrCpy $INSTDIR $LegacyInstallDir
      SetOutPath $INSTDIR
    ${EndIf}
  ${Else}
    StrCpy $LegacyInstallDir ""
  ${EndIf}
!macroend

!macro RenameWorkDoveShortcut folder
  !insertmacro IsShortcutTarget "${folder}\WorkDove.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $R0
  ${If} $R0 == 1
    ${If} ${FileExists} "${folder}\${PRODUCTNAME}.lnk"
      Delete "${folder}\WorkDove.lnk"
    ${Else}
      Rename "${folder}\WorkDove.lnk" "${folder}\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; The new uninstaller and registry entries are in place before removing the old registration.
  ${If} $LegacyInstallDir != ""
  ${AndIf} $LegacyInstallDir == $INSTDIR
    !insertmacro RenameWorkDoveShortcut "$SMPROGRAMS"
    !insertmacro RenameWorkDoveShortcut "$DESKTOP"
    DeleteRegKey HKCU "${LEGACY_UNINSTALL_KEY}"
    DeleteRegKey HKCU "${LEGACY_LOCATION_KEY}"
  ${EndIf}
!macroend

Unicode true
Name "Zoop Lab"
OutFile "../release/zoop-lab/Zoop-Lab-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\Zoop Lab"
RequestExecutionLevel user
SetCompressor /SOLID lzma
Icon "../build/icon.ico"
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
Section
  SetShellVarContext current
  SetRegView 64
  IfFileExists "$INSTDIR\*.*" exists
  Call RequireWebView2
  SetOutPath "$INSTDIR"
  File "target\x86_64-pc-windows-gnullvm\release\zoop.exe"
  File "target\x86_64-pc-windows-gnullvm\release\WebView2Loader.dll"
  File "bin\agent-desktop-win32-x64.exe"
  File "bin\PairkitePoint.exe"
  File "..\skills\pairkite\SKILL.md"
  File "..\LICENSE"
  File "..\THIRD_PARTY_NOTICES.md"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Zoop Lab.lnk" "$INSTDIR\zoop.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ZoopLab" "DisplayName" "Zoop Lab"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ZoopLab" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  Goto done
  exists:
  MessageBox MB_OK "Remove the previous Zoop Lab installation first." /SD IDOK
  SetErrorLevel 1
  Abort
  done:
SectionEnd
Function DetectWebView2
  SetRegView 32
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  SetRegView 64
  StrCmp $0 "0.0.0.0" user
  StrCmp $0 "" user done
  user:
    ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    StrCmp $0 "0.0.0.0" 0 done
    StrCpy $0 ""
  done:
FunctionEnd
Function RequireWebView2
  Call DetectWebView2
  StrCmp $0 "" 0 ready
!ifdef ZOOP_WEBVIEW2
  InitPluginsDir
  File "/oname=$PLUGINSDIR\WebView2.exe" "${ZOOP_WEBVIEW2}"
  ExecWait '"$PLUGINSDIR\WebView2.exe" /silent /install' $1
  Delete "$PLUGINSDIR\WebView2.exe"
  Call DetectWebView2
  StrCmp $0 "" 0 ready
!endif
  MessageBox MB_OK "Microsoft Edge WebView2 Runtime is required. Install the verified x64 offline runtime and retry." /SD IDOK
  SetErrorLevel 2
  Abort
  ready:
FunctionEnd
Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  Delete "$INSTDIR\zoop.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\agent-desktop-win32-x64.exe"
  Delete "$INSTDIR\PairkitePoint.exe"
  Delete "$INSTDIR\SKILL.md"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\THIRD_PARTY_NOTICES.md"
  Delete "$SMPROGRAMS\Zoop Lab.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ZoopLab"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd

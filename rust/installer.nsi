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

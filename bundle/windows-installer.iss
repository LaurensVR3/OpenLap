; windows-installer.iss — Inno Setup script for the folder scripts\build_app.py makes
;
; Files written by an installer do not carry the Mark-of-the-Web tag that
; Windows puts on files extracted from a downloaded zip.
;
; Build:
;   iscc /DMyAppVersion=1.0.0 bundle\windows-installer.iss
;
; Output: dist\installer\OpenLap-Setup-<version>.exe

#define MyAppName "OpenLap"
#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif
#define MyAppPublisher "OpenLap"
#define MyAppURL "https://github.com/LaurensVR3/OpenLap"
#define MyAppExeName "OpenLap.exe"
#ifndef SourceDir
  #define SourceDir "..\dist\app"
#endif

[Setup]
; Fixed AppId so upgrades replace the previous install instead of side-by-side installing.
AppId={{9F2B6C2E-9C7E-4B7B-9C7B-3E7B9C1F2A11}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}/issues
AppUpdatesURL={#MyAppURL}/releases
; Per-user install by default: no UAC prompt, no admin rights required.
DefaultDirName={autopf}\OpenLap
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
DefaultGroupName=OpenLap
DisableProgramGroupPage=yes
OutputDir=..\dist\installer
OutputBaseFilename=OpenLap-Setup-{#MyAppVersion}
SetupIconFile=..\src-tauri\icons\icon.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
LicenseFile=..\LICENSE
UninstallDisplayIcon={app}\{#MyAppExeName}
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
; OpenLap.exe + resources\backend\...
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\OpenLap"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Uninstall OpenLap"; Filename: "{uninstallexe}"
Name: "{autodesktop}\OpenLap"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,OpenLap}"; Flags: nowait postinstall skipifsilent

[InstallDelete]
; Upgrading from 0.x: its Python build is replaced by the Tauri app and its
; backend (resources\backend). Settings in %USERPROFILE%\.openlap stay.
Type: filesandordirs; Name: "{app}\_internal"
Type: filesandordirs; Name: "{app}\resources\backend"

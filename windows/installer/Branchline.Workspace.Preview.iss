; R6 only: independent user-level installer.
; R6-specific AppId and profile; no preview or production upgrades.
; NEVER overwrite or migrate the legacy production Branchline Workspace install.
#ifndef AppSource
  #error AppSource is required (publish output)
#endif
#ifndef OutputDir
  #error OutputDir is required (CI artifacts)
#endif

#define AppVersion "0.6.0-test.1"

[Setup]
AppId={{A146DB5B-5117-45A5-A962-E9E1C9CDBB64}
AppName=Branchline Workspace R6
AppVersion={#AppVersion}
AppVerName=Branchline Workspace R6 {#AppVersion}
AppPublisher=Branchline
DefaultDirName={localappdata}\Programs\Branchline Workspace R6
DefaultGroupName=Branchline Workspace R6
UninstallDisplayIcon={app}\Branchline.Workspace.R6.exe
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
OutputDir={#OutputDir}
OutputBaseFilename=Branchline-Workspace-R6-Setup-x64
VersionInfoProductName=Branchline Workspace R6
VersionInfoVersion=0.6.0.1

[Files]
Source: "{#AppSource}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Branchline Workspace R6"; Filename: "{app}\Branchline.Workspace.R6.exe"

[Run]
Filename: "{app}\Branchline.Workspace.R6.exe"; Description: "Launch Branchline Workspace R6"; Flags: nowait postinstall skipifsilent

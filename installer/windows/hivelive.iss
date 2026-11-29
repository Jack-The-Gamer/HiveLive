; HiveLive's Windows installer (Inno Setup 6). Built by `pnpm package --installer` (scripts/package.mjs), which
; passes the packaged build's folder and version:
;   ISCC /DSourceDir=<dist\hivelive-<version>-windows-x64> /DAppVersion=<version> /DOutputDir=<dist> hivelive.iss
;
; Installs for the current user only (no admin prompt) into %LOCALAPPDATA%\Programs\HiveLive. HiveLive itself
; keeps its data in %LOCALAPPDATA%\HiveLive, which uninstalling leaves alone.
;   - Start menu "HiveLive": starts it in the background if it isn't running, and opens it in the browser.
;   - Start menu "Stop HiveLive": shuts it down cleanly.
;   - Startup (optional, on by default): starts it in the background at sign-in.
; Updating installs over the top: the running HiveLive is stopped first, and the old app files are replaced.
; When HiveLive updates itself (addendum 4) it runs this with /VERYSILENT /RELAUNCH=1, which starts it again after.

#ifndef SourceDir
  #error Pass /DSourceDir=<the packaged build's folder>
#endif
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef OutputDir
  #define OutputDir "."
#endif

[Setup]
; Never change AppId: it's how Windows knows a newer installer is the same app.
AppId={{FFAE5CBE-1D53-4B26-AB98-D91DFC0C1CC5}
AppName=HiveLive
AppVersion={#AppVersion}
AppVerName=HiveLive {#AppVersion}
AppPublisher=HiveLive
AppPublisherURL=https://github.com/Jack-The-Gamer/HiveLive
PrivilegesRequired=lowest
DefaultDirName={autopf}\HiveLive
DisableProgramGroupPage=yes
DisableDirPage=auto
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir={#OutputDir}
OutputBaseFilename=hivelive-{#AppVersion}-windows-x64-setup
SetupIconFile={#SourceDir}\hivelive.ico
UninstallDisplayIcon={app}\hivelive.ico
UninstallDisplayName=HiveLive
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
; The running HiveLive is stopped by PrepareToInstall below, not by closing windows.
CloseApplications=no

[Tasks]
Name: "autostart"; Description: "Start HiveLive when I sign in (it runs in the background)"
Name: "desktopicon"; Description: "Add a desktop shortcut"; Flags: unchecked

[InstallDelete]
; An update replaces the app wholesale, so files a newer version dropped don't linger.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\web"
Type: filesandordirs; Name: "{app}\ffmpeg"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\HiveLive"; Filename: "{app}\node.exe"; Parameters: """{app}\app\src\main.js"" --background --open"; WorkingDir: "{app}\app"; IconFilename: "{app}\hivelive.ico"; Comment: "Open HiveLive in your browser (starting it if needed)"; Flags: runminimized
Name: "{autoprograms}\Stop HiveLive"; Filename: "{app}\node.exe"; Parameters: """{app}\app\src\main.js"" --stop"; WorkingDir: "{app}\app"; IconFilename: "{app}\hivelive.ico"; Comment: "Stop HiveLive running in the background"; Flags: runminimized
Name: "{autodesktop}\HiveLive"; Filename: "{app}\node.exe"; Parameters: """{app}\app\src\main.js"" --background --open"; WorkingDir: "{app}\app"; IconFilename: "{app}\hivelive.ico"; Tasks: desktopicon; Flags: runminimized
Name: "{userstartup}\HiveLive"; Filename: "{app}\node.exe"; Parameters: """{app}\app\src\main.js"" --background"; WorkingDir: "{app}\app"; IconFilename: "{app}\hivelive.ico"; Tasks: autostart; Flags: runminimized

[Run]
Filename: "{app}\node.exe"; Parameters: """{app}\app\src\main.js"" --background --open"; WorkingDir: "{app}\app"; Description: "Start HiveLive and open it"; Flags: postinstall nowait runminimized skipifsilent
; An update from inside HiveLive: start it again in the background (the browser that asked reloads by itself).
Filename: "{app}\node.exe"; Parameters: """{app}\app\src\main.js"" --background"; WorkingDir: "{app}\app"; Flags: nowait runhidden; Check: RelaunchAfterUpdate

[UninstallRun]
Filename: "{app}\node.exe"; Parameters: """{app}\app\src\main.js"" --stop"; WorkingDir: "{app}\app"; Flags: runhidden waituntilterminated; RunOnceId: "StopHiveLive"

[Messages]
FinishedLabel=HiveLive is installed. It opens in your browser at http://localhost:8080; the first visit creates the admin account. Your data is kept in %LOCALAPPDATA%\HiveLive.

[Code]
// HiveLive ran this installer to update itself (/RELAUNCH=1, silent): start it again when done.
function RelaunchAfterUpdate: Boolean;
begin
  Result := WizardSilent and (ExpandConstant('{param:relaunch|0}') = '1');
end;

// An update: stop the HiveLive that's running from this folder (cleanly) before its files are replaced.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  if FileExists(ExpandConstant('{app}\node.exe')) and FileExists(ExpandConstant('{app}\app\src\main.js')) then
    Exec(ExpandConstant('{app}\node.exe'), '"' + ExpandConstant('{app}\app\src\main.js') + '" --stop', ExpandConstant('{app}\app'), SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

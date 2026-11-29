/**
 * The tray icon for an installed HiveLive (addendum 2, decision 4): the same amber hexagon as the app icon.
 * Open shows HiveLive in the browser. Stop asks this process to shut down, the same as --stop.
 * Windows only. The icon is a 32-bit BMP .ico (apps/server/assets): Windows Forms cannot load the PNG .ico
 * the installers use. Linux and macOS still open HiveLive from their menu entry or app.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Whether this process should put an icon in the tray. A checkout and Docker stay without one. */
export function shouldShowTray(opts: { packaged: boolean; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = { packaged: false }): boolean {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  if (platform !== "win32") return false;
  if (env.HIVELIVE_TRAY === "0") return false;
  if (env.HIVELIVE_TRAY === "1") return true;
  return opts.packaged;
}

/** The icon file shipped beside the server, kept when the package compiles TypeScript to JavaScript. */
export function trayIconFile(here = fileURLToPath(import.meta.url)): string {
  return join(dirname(here), "..", "assets", "hivelive.ico");
}

const SCRIPT = `
param([Parameter(Mandatory)][string]$Icon, [Parameter(Mandatory)][string]$Url)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = New-Object System.Drawing.Icon $Icon
$notify.Text = 'HiveLive'
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = New-Object System.Windows.Forms.ToolStripMenuItem 'Open HiveLive'
$stopItem = New-Object System.Windows.Forms.ToolStripMenuItem 'Stop HiveLive'
[void]$menu.Items.Add($open)
[void]$menu.Items.Add($stopItem)
$notify.ContextMenuStrip = $menu

$open.Add_Click({ Start-Process $Url })
$notify.Add_MouseUp({
  param($sender, $event)
  if ($event.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Start-Process $Url }
})
$stopItem.Add_Click({
  [Console]::Out.WriteLine('stop')
  [Console]::Out.Flush()
})

# Closing our stdin (the server shutting down) takes the icon down.
$rs = [runspacefactory]::CreateRunspace()
$rs.Open()
$ps = [powershell]::Create()
$ps.Runspace = $rs
[void]$ps.AddScript({
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $stream = [Console]::OpenStandardInput()
    $buf = New-Object byte[] 16
    while ($stream.Read($buf, 0, $buf.Length) -gt 0) {}
  } catch {}
  [System.Windows.Forms.Application]::Exit()
})
[void]$ps.BeginInvoke()

[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()
[System.Windows.Forms.Application]::Run()
$notify.Visible = $false
$notify.Dispose()
`.trim();

export interface Tray {
  /** Resolves once the icon is in the tray, or rejects if the helper exits first. */
  ready: Promise<void>;
  close(): void;
}

/**
 * Shows the tray icon. Returns null where there is nothing to show, or the icon file is missing.
 * A failure here never stops HiveLive: the shortcuts still open and stop it.
 */
export function startTray(opts: { url: string; show: boolean; onStop: () => void; log?: (message: string) => void }): Tray | null {
  if (!opts.show) return null;
  const icon = trayIconFile();
  const log = opts.log ?? ((message: string) => console.error(message));
  if (!existsSync(icon)) {
    log(`Tray icon skipped: ${icon} is missing.`);
    return null;
  }
  const script = join(tmpdir(), `hivelive-tray-${process.pid}.ps1`);
  writeFileSync(script, SCRIPT, "utf8");
  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script, icon, opts.url],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  let settled = false;
  let buf = "";
  const ready = new Promise<void>((resolve, reject) => {
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      reject(new Error(message));
    };
    child.once("error", (err) => fail(err.message));
    child.once("exit", (code) => fail(`Tray icon exited (${code ?? "unknown"}).`));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buf += chunk;
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
        if (line === "ready" && !settled) {
          settled = true;
          resolve();
        } else if (line === "stop") opts.onStop();
      }
    });
  });
  // The promise is observed: a tray that never appears is logged, and the server carries on.
  ready.catch((err: Error) => log(`Tray icon didn't start: ${err.message}`));
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    const text = chunk.trim();
    if (text) log(`Tray icon: ${text}`);
  });
  return { ready, close: () => closeTray(child, script) };
}

function closeTray(child: ChildProcess, script: string): void {
  try {
    child.stdin?.end();
  } catch {
    // Already gone.
  }
  const kill = setTimeout(() => child.kill(), 1500);
  child.once("exit", () => {
    clearTimeout(kill);
    rmSync(script, { force: true });
  });
}

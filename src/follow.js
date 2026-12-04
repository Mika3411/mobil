// Suit la fenêtre de scrcpy (Windows) pour garder la barre de boutons collée à son bord.
// Un PowerShell caché lit la position de la fenêtre toutes les 100 ms et n'écrit que les changements :
// « x y largeur hauteur réduite premierPlan » (en pixels physiques).
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const CSHARP = `
using System; using System.Runtime.InteropServices; using System.Text;
public static class MobilWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  public static IntPtr Find(uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid) return true;
      StringBuilder sb = new StringBuilder(64); GetClassName(h, sb, 64);
      if (!sb.ToString().StartsWith("SDL")) return true;
      found = h; return false;
    }, IntPtr.Zero);
    return found;
  }
}`;

function script(scrcpyPid, toolbarHwnd, parentPid) {
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
${CSHARP}
'@
[void][MobilWin]::SetProcessDpiAwarenessContext([IntPtr](-4))
$tb = [IntPtr]${toolbarHwnd}
$h = [IntPtr]::Zero; $last = ''; $n = 0
while ($true) {
  $n++
  if ($n % 20 -eq 0) {
    if (-not (Get-Process -Id ${scrcpyPid} -ErrorAction SilentlyContinue)) { break }
    if (-not (Get-Process -Id ${parentPid} -ErrorAction SilentlyContinue)) { break }
  }
  if ($h -eq [IntPtr]::Zero -or -not [MobilWin]::IsWindow($h)) { $h = [MobilWin]::Find(${scrcpyPid}) }
  if ($h -ne [IntPtr]::Zero) {
    $r = New-Object MobilWin+RECT
    [void][MobilWin]::DwmGetWindowAttribute($h, 9, [ref]$r, 16)
    $fg = [MobilWin]::GetForegroundWindow()
    $f = 0; if ($fg -eq $h -or $fg -eq $tb) { $f = 1 }
    $m = 0; if ([MobilWin]::IsIconic($h)) { $m = 1 }
    $line = "$($r.L) $($r.T) $($r.R - $r.L) $($r.B - $r.T) $m $f"
    if ($line -ne $last) { [Console]::Out.WriteLine($line); [Console]::Out.Flush(); $last = $line }
  }
  Start-Sleep -Milliseconds 100
}
`;
}

function parseLine(line) {
  const p = line.trim().split(/\s+/).map(Number);
  if (p.length !== 6 || p.some(n => !Number.isFinite(n))) return null;
  return { x: p[0], y: p[1], width: p[2], height: p[3], minimized: p[4] === 1, foreground: p[5] === 1 };
}

/** Émet 'rect' à chaque déplacement, redimensionnement, réduction ou changement de premier plan. */
/**
 * Même suivi sur macOS, en JavaScript pour l'automatisation (JXA) : CGWindowListCopyWindowInfo donne la
 * position de la fenêtre de scrcpy en points (comme Electron), sans demander d'autorisation ; une fenêtre
 * présente mais pas affichée est réduite ; le premier plan vient de NSWorkspace.
 */
function macScript(scrcpyPid, parentPid) {
  return `
ObjC.import('CoreGraphics'); ObjC.import('AppKit'); ObjC.import('Foundation');
var target = ${Number(scrcpyPid)}, parent = ${Number(parentPid)}, last = '';
var out = $.NSFileHandle.fileHandleWithStandardOutput;
function write(s) { out.writeData($(s + '\\n').dataUsingEncoding($.NSUTF8StringEncoding)); }
function alive(pid) { return !$.NSRunningApplication.runningApplicationWithProcessIdentifier(pid).isNil(); }
var n = 0;
while (true) {
  n++;
  if (n % 20 === 0 && (!alive(target) || !alive(parent))) break;
  var list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0))) || [];
  var w = null;
  for (var i = 0; i < list.length; i++) {
    var it = list[i];
    if (it.kCGWindowOwnerPID === target && it.kCGWindowLayer === 0 && it.kCGWindowBounds && it.kCGWindowBounds.Width > 50) { w = it; break; }
  }
  if (w) {
    var b = w.kCGWindowBounds;
    var front = $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    var line = Math.round(b.X) + ' ' + Math.round(b.Y) + ' ' + Math.round(b.Width) + ' ' + Math.round(b.Height) + ' ' +
      (w.kCGWindowIsOnscreen ? 0 : 1) + ' ' + ((front === target || front === parent) ? 1 : 0);
    if (line !== last) { write(line); last = line; }
  }
  delay(0.15);
}
`;
}

function followWindow(scrcpyPid, toolbarHwnd) {
  const ev = new EventEmitter();
  if (!scrcpyPid || (process.platform !== 'win32' && process.platform !== 'darwin')) { ev.stop = () => {}; return ev; }
  const ps = process.platform === 'darwin'
    ? spawn('osascript', ['-l', 'JavaScript', '-e', macScript(scrcpyPid, process.pid)])
    : spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
      Buffer.from(script(scrcpyPid, toolbarHwnd || 0, process.pid), 'utf16le').toString('base64')], { windowsHide: true });
  let buf = '';
  ps.stdout.on('data', d => {
    buf += d.toString();
    const lines = buf.split(/\r?\n/); buf = lines.pop();
    for (const l of lines) { const r = parseLine(l); if (r) ev.emit('rect', r); }
  });
  ps.stderr.on('data', d => ev.emit('log', d.toString()));
  ps.on('error', err => ev.emit('log', err.message));
  ev.stop = () => { try { ps.kill(); } catch { /* déjà fini */ } };
  return ev;
}

module.exports = { followWindow, parseLine, script, macScript };

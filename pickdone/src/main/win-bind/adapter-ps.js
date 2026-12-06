/** T7 win-bind adapter — the PowerShell/C# side of the resident probe process.
 *
 *  Field-probing (task ask) established the hard constraints baked in here:
 *   - WindowFromPoint returns the INNERMOST child window → GetAncestor(GA_ROOT) is mandatory;
 *   - PowerShell ScriptBlocks CANNOT be passed as EnumWindows callback args
 *     (MethodArgumentConversionInvalidCast) → the whole enumeration runs inside a C# delegate;
 *   - powershell.exe -NoProfile cold start ≈1.7-1.8s + Add-Type ≈0.7s → resident child is the
 *     only acceptable shape (one-shot would cost ~2.5s per query);
 *   - koffi/ffi is excluded (new npm dependency; package.json is a dirty-file no-go).
 *
 *  Wire protocol (one JSON object per line, auto-incremented ids echoed back):
 *    request : {"id":1,"op":"ping"} | {"id":2,"op":"probe"} | {"id":3,"op":"enum"}
 *              | {"id":4,"op":"activate","hwnd":723854}
 *              | {"id":5,"op":"page","hwnd":723854}                      (what a browser window shows)
 *              | {"id":6,"op":"selecttab","hwnd":723854,"index":2,"name":"X"}
 *    response: {"id":1,"ok":true,"result":...} | {"id":1,"ok":false,"error":"..."}
 *  All responses are written by [Console]::Out.WriteLine (no ScriptBlock callbacks); the boot
 *  "pong" doubles as the compile-done barrier — Add-Type runs before the loop starts, so the
 *  first acknowledged query is already hot.
 *
 *  Quoting discipline (the reason this file looks unusual): the C# source travels inside a JS
 *  template literal. To keep every layer auditable, the C# side avoids backslash escapes in
 *  JSON string literals entirely — placeholders 'X' are swapped for the DQ char literal ('"'
 *  needs no escaping inside C# single quotes), and the ONLY backslashes left in C# are the four
 *  char literals '\\' '\n' '\r' '\t'. The PowerShell side uses single-quoted literal strings,
 *  which need no quote escaping at all. Physical pixel coordinates NEVER leave this process
 *  (the renderer passes zero args to winBindIdentify — frozen contract). */
'use strict'

const CSHARP_SOURCE = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace WinBind {
  public static class Native {
    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X; public int Y; }

    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool FlashWindow(IntPtr hWnd, bool bInvert);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

    const uint GA_ROOT = 2;
    const int SW_RESTORE = 9;
    const int VK_LBUTTON = 0x01;
    const byte VK_MENU = 0x12;
    const uint KEYEVENTF_KEYUP = 0x2;
    const int TITLE_CAP = 512;
    const char DQ = '"';
    const char BS = '\\\\';
    const char NL = '\\n';
    const char CR = '\\r';
    const char TB = '\\t';

    static string JsonStr (string s) {
      if (s == null) s = "";
      StringBuilder sb = new StringBuilder(s.Length + 8);
      foreach (char c in s) {
        if (c == DQ || c == BS) { sb.Append(BS); sb.Append(c); }
        else if (c == NL) sb.Append(BS).Append('n');
        else if (c == CR) sb.Append(BS).Append('r');
        else if (c == TB) sb.Append(BS).Append('t');
        else if (c < ' ') sb.Append(BS).Append('u').Append(((int)c).ToString("x4"));
        else sb.Append(c);
      }
      return DQ + sb.ToString() + DQ;
    }

    static string TitleOf (IntPtr h) {
      StringBuilder sb = new StringBuilder(TITLE_CAP + 1);
      int n = GetWindowTextW(h, sb, TITLE_CAP + 1);
      return n > 0 ? sb.ToString(0, Math.Min(n, TITLE_CAP)) : "";
    }

    public static string PingJson () { return "{XokX:true,XresultX:XpongX}".Replace('X', DQ); }

    public static string ProbeJson () {
      try {
        POINT pt;
        if (!GetCursorPos(out pt)) return "{XokX:true,XresultX:{XrawX:null,XbuttonDownX:null}}".Replace('X', DQ);
        IntPtr child = WindowFromPoint(pt);
        IntPtr root = child == IntPtr.Zero ? IntPtr.Zero : GetAncestor(child, GA_ROOT);
        if (root == IntPtr.Zero) return "{XokX:true,XresultX:{XrawX:null,XbuttonDownX:false}}".Replace('X', DQ);
        uint pid;
        GetWindowThreadProcessId(root, out pid);
        bool down = (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0;
        string head = ("{XhwndX:" + root.ToInt64() + ",XpidX:" + pid + ",XtitleX:").Replace('X', DQ);
        string json = head + JsonStr(TitleOf(root)) + ",XbuttonDownX:".Replace('X', DQ) + (down ? "true" : "false");
        return "{XokX:true,XresultX:".Replace('X', DQ) + json + "}}";
      } catch (Exception e) {
        return "{XokX:false,XerrorX:".Replace('X', DQ) + JsonStr(e.Message) + "}";
      }
    }

    public static string EnumJson () {
      try {
        List<string> rows = new List<string>();
        EnumWindows(delegate (IntPtr h, IntPtr l) {
          if (!IsWindowVisible(h)) return true;
          uint pid;
          GetWindowThreadProcessId(h, out pid);
          if (pid == 0) return true;
          rows.Add(("{XhwndX:" + h.ToInt64() + ",XpidX:" + pid + ",XtitleX:").Replace('X', DQ) + JsonStr(TitleOf(h)) + "}");
          return true;
        }, IntPtr.Zero);
        StringBuilder sb = new StringBuilder();
        sb.Append("{XokX:true,XresultX:[".Replace('X', DQ));
        for (int i = 0; i < rows.Count; i++) { if (i > 0) sb.Append(','); sb.Append(rows[i]); }
        sb.Append("]}");
        return sb.ToString();
      } catch (Exception e) {
        return "{XokX:false,XerrorX:".Replace('X', DQ) + JsonStr(e.Message) + "}";
      }
    }

    public static string ActivateJson (long hwnd64) {
      try {
        IntPtr h = new IntPtr(hwnd64);
        bool wasIconic = IsIconic(h);
        bool set = false;
        bool fgNow = false;
        int attempts = 0;
        // [QA r1 #2/#5] plain SetForegroundWindow is DENIED for a background process without
        // OS foreground rights (the resident PS child never received input), and it can race
        // SW_RESTORE's async completion on minimized windows. Bounded escalation: every attempt
        // first lets a pending restore finish (poll IsIconic), then tries the switch — attempt 1
        // plain, attempts 2+ attach into the CURRENT foreground thread's input queue and spoof a
        // single ALT press (classic idiom that satisfies the foreground lock). FlashWindow stays
        // the final degrade; worst case ~0.9s, far under the adapter's 5s query timeout.
        while (!fgNow && attempts < 3) {
          attempts++;
          if (IsIconic(h)) {
            ShowWindow(h, SW_RESTORE);
            for (int i = 0; i < 25 && IsIconic(h); i++) Thread.Sleep(10);
          }
          if (attempts == 1) {
            set = SetForegroundWindow(h);
          } else {
            IntPtr fg = GetForegroundWindow();
            uint fgPid;
            uint fgThread = GetWindowThreadProcessId(fg, out fgPid);
            uint myThread = GetCurrentThreadId();
            bool attached = false;
            bool altDown = false;
            try {
              attached = fgThread != 0 && fgThread != myThread && AttachThreadInput(myThread, fgThread, true);
              altDown = true;
              keybd_event(VK_MENU, 0, 0, UIntPtr.Zero);
              set = SetForegroundWindow(h);
            } finally {
              try {
                if (altDown) keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
              } finally {
                if (attached) {
                  if (!AttachThreadInput(myThread, fgThread, false)) {
                    throw new InvalidOperationException("AttachThreadInput detach failed");
                  }
                }
              }
            }
          }
          fgNow = GetForegroundWindow() == h;
          if (!fgNow) Thread.Sleep(30);
        }
        bool flashed = false;
        if (!fgNow) flashed = FlashWindow(h, true);
        return ("{XokX:true,XresultX:{XwasIconicX:" + (wasIconic ? "true" : "false")
          + ",XsetForegroundX:" + (set ? "true" : "false")
          + ",XforegroundNowX:" + (fgNow ? "true" : "false")
          + ",XflashedX:" + (flashed ? "true" : "false")
          + ",XattemptsX:" + attempts + "}}").Replace('X', DQ);
      } catch (Exception e) {
        return "{XokX:false,XerrorX:".Replace('X', DQ) + JsonStr(e.Message) + "}";
      }
    }

    // ---- Page level (workspace, 2026-12-06): the browser's own chrome tree through UI Automation ----
    // Chromium keeps its accessibility tree off until a UIA client asks, then turns the whole thing
    // on lazily (measured: Edge ~1s, Chrome ~5s on the first query, tens of ms after). The walk
    // stays on CHILDREN and never enters a Document node, so the page content is not read: only the
    // toolbar and the tab strip are. Field-probed shapes (Edge 159 / Chrome 159):
    //   Window > BrowserRootView > NonClientView > TopContainerOverlayView > BrowserView >
    //   TopContainerView > Tab(标签页栏) > Group(LocationBarView) > Edit(OmniboxViewViews)
    // and, beside it, the tab strip's TabItem rows (name = page title + what the browser appends).
    const int CT_EDIT = 50004;
    const int CT_TABITEM = 50019;
    const int CT_DOCUMENT = 50030;
    // The omnibox name is the UI language's; the class name is stable across them.
    static bool IsUrlBarName (string n) {
      return n == "Address and search bar" || n == "地址和搜索栏" || n == "地址和搜索列" || n == "搜索或输入地址" || n == "Search or enter address";
    }

    static bool SameTab (string a, string b) {
      if (a == null || b == null) return false;
      if (a.Length < 4 || b.Length < 4) return a == b;
      return a.StartsWith(b) || b.StartsWith(a);
    }

    static void WalkChrome (IntPtr h, List<string> edits, List<string> tabs, List<bool> selected, List<System.Windows.Automation.AutomationElement> tabEls) {
      edits.Clear(); tabs.Clear(); selected.Clear(); tabEls.Clear();
      System.Windows.Automation.AutomationElement root = System.Windows.Automation.AutomationElement.FromHandle(h);
      System.Collections.Queue queue = new System.Collections.Queue();
      queue.Enqueue(new object[] { root, 0 });
      int n = 0;
      while (queue.Count > 0 && n < 600) {
        object[] item = (object[])queue.Dequeue();
        int depth = (int)item[1];
        System.Windows.Automation.AutomationElementCollection kids = ((System.Windows.Automation.AutomationElement)item[0]).FindAll(System.Windows.Automation.TreeScope.Children, System.Windows.Automation.Condition.TrueCondition);
        foreach (System.Windows.Automation.AutomationElement k in kids) {
          if (++n > 600) break;
          int ct = -1;
          string name = "";
          string cls = "";
          string val = null;
          bool sel = false;
          try {
            ct = k.Current.ControlType.Id;
            name = k.Current.Name;
            if (name == null) name = "";
            cls = k.Current.ClassName;
            if (cls == null) cls = "";
            object p = null;
            if (ct == CT_EDIT && k.TryGetCurrentPattern(System.Windows.Automation.ValuePattern.Pattern, out p)) val = ((System.Windows.Automation.ValuePattern)p).Current.Value;
            if (ct == CT_TABITEM && k.TryGetCurrentPattern(System.Windows.Automation.SelectionItemPattern.Pattern, out p)) sel = ((System.Windows.Automation.SelectionItemPattern)p).Current.IsSelected;
          } catch { continue; }
          if (ct == CT_EDIT && val != null && (cls == "OmniboxViewViews" || IsUrlBarName(name))) edits.Add(val);
          if (ct == CT_TABITEM) { tabs.Add(name); selected.Add(sel); tabEls.Add(k); }
          if (depth < 12 && ct != CT_DOCUMENT) queue.Enqueue(new object[] { k, depth + 1 });
        }
      }
    }

    // What a browser window shows right now: the address bar text and the tab strip.
    public static string PageJson (long hwnd64) {
      try {
        List<string> edits = new List<string>(); List<string> tabs = new List<string>(); List<bool> sel = new List<bool>(); List<System.Windows.Automation.AutomationElement> tabEls = new List<System.Windows.Automation.AutomationElement>();
        Stopwatch sw = Stopwatch.StartNew();
        do {
          WalkChrome(new IntPtr(hwnd64), edits, tabs, sel, tabEls);
          if (edits.Count > 0) break;
          Thread.Sleep(200);
        } while (sw.ElapsedMilliseconds < 6000);
        StringBuilder sb = new StringBuilder("{XokX:true,XresultX:{XurlTextX:".Replace('X', DQ));
        sb.Append(JsonStr(edits.Count > 0 ? edits[0] : ""));
        sb.Append(",XtabsX:[".Replace('X', DQ));
        for (int i = 0; i < tabs.Count; i++) {
          if (i > 0) sb.Append(',');
          sb.Append("{XnameX:".Replace('X', DQ)).Append(JsonStr(tabs[i])).Append(",XselectedX:".Replace('X', DQ)).Append(sel[i] ? "true" : "false").Append('}');
        }
        sb.Append("]}}");
        return sb.ToString();
      } catch (Exception e) {
        return "{XokX:false,XerrorX:".Replace('X', DQ) + JsonStr(e.Message) + "}";
      }
    }

    // Select one tab of a browser window. index is the row's place in the strip as the caller
    // last read it and name what it was called then; the name decides when the strip has moved.
    public static string SelectTabJson (long hwnd64, int index, string name) {
      try {
        List<string> edits = new List<string>(); List<string> tabs = new List<string>(); List<bool> sel = new List<bool>(); List<System.Windows.Automation.AutomationElement> tabEls = new List<System.Windows.Automation.AutomationElement>();
        Stopwatch sw = Stopwatch.StartNew();
        do {
          WalkChrome(new IntPtr(hwnd64), edits, tabs, sel, tabEls);
          if (tabs.Count > 0) break;
          Thread.Sleep(200);
        } while (sw.ElapsedMilliseconds < 3000);
        int pick = -1;
        // The browser appends live text to a tab's name (Edge: "Title - 内存使用量 - 120 MB"), so
        // names are compared the way the matcher does: one starts with the other.
        if (index >= 0 && index < tabs.Count && SameTab(tabs[index], name)) pick = index;
        if (pick < 0 && name != null) { for (int i = 0; i < tabs.Count; i++) { if (SameTab(tabs[i], name)) { pick = i; break; } } }
        if (pick < 0) return "{XokX:false,XerrorX:Xtab not foundX}".Replace('X', DQ);
        object p = null;
        if (!tabEls[pick].TryGetCurrentPattern(System.Windows.Automation.SelectionItemPattern.Pattern, out p)) return "{XokX:false,XerrorX:Xtab cannot be selectedX}".Replace('X', DQ);
        ((System.Windows.Automation.SelectionItemPattern)p).Select();
        Thread.Sleep(150);
        return ("{XokX:true,XresultX:{XindexX:" + pick + "}}").Replace('X', DQ);
      } catch (Exception e) {
        return "{XokX:false,XerrorX:".Replace('X', DQ) + JsonStr(e.Message) + "}";
      }
    }
  }
}
`

const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
try { [Console]::InputEncoding = [System.Text.Encoding]::UTF8 } catch {}
Add-Type -TypeDefinition @'
__CSHARP__
'@ -ReferencedAssemblies 'UIAutomationClient', 'UIAutomationTypes'

function Resolve-Proc ([int]$procId) {
  $pn = ''; $exe = ''
  try {
    $p = Get-Process -Id $procId -ErrorAction Stop
    $pn = [string]$p.ProcessName
    try { $exe = [string]$p.MainModule.FileName } catch { $exe = '' }
  } catch {}
  return @{ pn = $pn; exe = $exe }
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $id = 0
  try {
    $req = $line | ConvertFrom-Json
    $id = [int]$req.id
    $op = [string]$req.op
    switch ($op) {
      'ping' {
        $r = [WinBind.Native]::PingJson()
      }
      'probe' {
        $res = ([WinBind.Native]::ProbeJson() | ConvertFrom-Json).result
        if ($res.hwnd -gt 0) {
          $proc = Resolve-Proc ([int]$res.pid)
          $raw = [pscustomobject]@{ hwnd = [int64]$res.hwnd; pid = [int]$res.pid; processName = $proc.pn; execPath = $proc.exe; title = [string]$res.title }
          $bd = 'false'; if ([bool]$res.buttonDown) { $bd = 'true' }
          $r = '{"ok":true,"result":{"raw":' + (ConvertTo-Json -InputObject $raw -Compress -Depth 4) + ',"buttonDown":' + $bd + '}}'
        } else {
          $bd = 'false'; if ($null -ne $res.buttonDown -and [bool]$res.buttonDown) { $bd = 'true' }
          $r = '{"ok":true,"result":{"raw":null,"buttonDown":' + $bd + '}}'
        }
      }
      'enum' {
        $wins = ([WinBind.Native]::EnumJson() | ConvertFrom-Json).result
        $out = @()
        if ($wins) {
          foreach ($w in $wins) {
            $proc = Resolve-Proc ([int]$w.pid)
            $out += [pscustomobject]@{ hwnd = [int64]$w.hwnd; pid = [int]$w.pid; processName = $proc.pn; execPath = $proc.exe; title = [string]$w.title }
          }
        }
        if ($out.Count -eq 0) { $r = '{"ok":true,"result":[]}' }
        else { $r = '{"ok":true,"result":' + (ConvertTo-Json -InputObject $out -Compress -Depth 4) + '}' }
      }
      'activate' {
        $r = [WinBind.Native]::ActivateJson([int64]$req.hwnd)
      }
      'page' {
        $r = [WinBind.Native]::PageJson([int64]$req.hwnd)
      }
      'selecttab' {
        $r = [WinBind.Native]::SelectTabJson([int64]$req.hwnd, [int]$req.index, [string]$req.name)
      }
      default { $r = '{"ok":false,"error":"unknown op"}' }
    }
  } catch {
    # W73-F2 #2: a multi-line exception message used to split the newline-framed wire protocol —
    # the response never parsed, the caller burned its 5s timeout and the respawn budget.
    # Strip CR/LF/TAB along with backslash/quote before string-concatenating into the JSON line.
    $msg = [string]$_.Exception.Message -replace '[\\\\"]', ' ' -replace '[\\r\\n\\t]', ' '
    $r = '{"ok":false,"error":"' + $msg + '"}'
  }
  $body = [string]$r
  if ($body.StartsWith('{') -and $body.EndsWith('}')) { $body = $body.Substring(1, $body.Length - 2) }
  [Console]::Out.WriteLine('{"id":' + $id + ',' + $body + '}')
}
`

/** The whole probe script (PowerShell host + embedded C# source). */
function buildPsScript () { return PS_SCRIPT.replace('__CSHARP__', CSHARP_SOURCE) }

/** Build the spawn argv for the resident probe process.
 *  With a scriptFile the process runs that file (-File): the script outgrew the command line —
 *  Windows caps a command line at 32767 characters and the base64 of a UTF-16 script is 2.7x its
 *  length, so the page-level additions (2026-12-06) made the spawn fail with ENAMETOOLONG.
 *  Without one it travels base64 (UTF-16LE, -EncodedCommand), for the QA debug tools; that form
 *  only fits while the script stays under ~12000 characters.
 *  Either way no quoting layer touches the embedded C# source. */
function buildPsCommand (powershellPath, scriptFile) {
  const script = buildPsScript()
  const base = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']
  if (scriptFile) return { cmd: powershellPath || 'powershell.exe', args: base.concat(['-File', scriptFile]), script }
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return { cmd: powershellPath || 'powershell.exe', args: base.concat(['-EncodedCommand', encoded]), script }
}

module.exports = { buildPsCommand, buildPsScript, PS_SCRIPT, CSHARP_SOURCE }

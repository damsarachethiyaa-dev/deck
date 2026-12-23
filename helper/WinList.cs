// Open windows + the window in front, pushed the moment Windows reports a change (WinEvent hooks).
using System.Runtime.InteropServices;
using System.Text;

namespace DeckHelper;

static class WinList {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc proc, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern bool GetMessage(out MSG m, IntPtr h, uint min, uint max);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG m);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG m);
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint msg; public IntPtr w, l; public uint time; public int x, y; }
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int f, StringBuilder s, ref int n);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetApplicationUserModelId(IntPtr h, ref int n, StringBuilder s);
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr h, ref Guid iid, out IPropertyStore ps);

  public class Win { public long h { get; set; } public string title { get; set; } public string exe { get; set; } public string aumid { get; set; } public int pid { get; set; } }

  static readonly Dictionary<uint, (string exe, string aumid, DateTime at)> procCache = new();
  static readonly object emitGate = new();
  static List<Win> current = new();
  static string lastJson = "", lastFg = "";
  static Timer debounce;
  static WinEventProc hookProc;   // keep the delegate alive

  public static List<Win> Current { get { lock (procCache) return current; } }

  public static void Start() {
    debounce = new Timer(_ => Emit(false), null, Timeout.Infinite, Timeout.Infinite);
    var t = new Thread(() => {
      hookProc = OnEvent;
      const uint OUT = 0x0000 | 0x0002;   // WINEVENT_OUTOFCONTEXT | SKIPOWNPROCESS
      SetWinEventHook(0x0003, 0x0003, IntPtr.Zero, hookProc, 0, 0, OUT);   // foreground
      SetWinEventHook(0x0016, 0x0017, IntPtr.Zero, hookProc, 0, 0, OUT);   // minimize start/end
      SetWinEventHook(0x8000, 0x8003, IntPtr.Zero, hookProc, 0, 0, OUT);   // create/destroy/show/hide
      SetWinEventHook(0x800C, 0x800C, IntPtr.Zero, hookProc, 0, 0, OUT);   // title changed
      SetWinEventHook(0x8017, 0x8018, IntPtr.Zero, hookProc, 0, 0, OUT);   // cloaked / uncloaked
      Emit(true); EmitForeground();
      while (GetMessage(out var m, IntPtr.Zero, 0, 0)) { TranslateMessage(ref m); DispatchMessage(ref m); }
    }) { IsBackground = true, Name = "winevents" };
    t.SetApartmentState(ApartmentState.STA);
    t.Start();
  }

  static void OnEvent(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) {
    if (ev == 0x0003) { EmitForeground(); debounce.Change(120, Timeout.Infinite); return; }
    if (idObject != 0 || idChild != 0 || hwnd == IntPtr.Zero) return;   // only whole windows
    if (GetAncestor(hwnd, 2) != hwnd) return;                             // only top-level windows, not every child control
    if (ev == 0x800C) {                                                   // title change: only matters for windows we list
      long h = hwnd.ToInt64(); bool known; lock (procCache) known = current.Any(w => w.h == h);
      if (!known) return;
      debounce.Change(400, Timeout.Infinite); return;
    }
    if ((ev == 0x8002 || ev == 0x8000) && !IsWindowVisible(hwnd)) return; // created/shown but still invisible
    debounce.Change(150, Timeout.Infinite);
  }

  static void EmitForeground() {
    var h = GetForegroundWindow();
    var sb = new StringBuilder(256);
    uint pid = 0;
    if (h != IntPtr.Zero) { GetClassName(h, sb, 256); GetWindowThreadProcessId(h, out pid); }
    var key = $"{h}|{sb}|{pid}";
    if (key == lastFg) return; lastFg = key;
    Out.Send(new Dictionary<string, object> { ["type"] = "fg", ["h"] = h.ToInt64(), ["cls"] = sb.ToString(), ["pid"] = (int)pid });
  }

  static (string, string) ProcInfo(uint pid) {
    var now = DateTime.UtcNow;
    lock (procCache) { if (procCache.TryGetValue(pid, out var r) && (now - r.at).TotalSeconds < 15) return (r.exe, r.aumid); }
    string exe = null, aumid = null;
    var hp = OpenProcess(0x1000, false, pid);
    if (hp != IntPtr.Zero) {
      var sb = new StringBuilder(1024); int n = sb.Capacity; if (QueryFullProcessImageName(hp, 0, sb, ref n)) exe = sb.ToString();
      var sa = new StringBuilder(512); int m = sa.Capacity; if (GetApplicationUserModelId(hp, ref m, sa) == 0) aumid = sa.ToString();
      CloseHandle(hp);
    }
    lock (procCache) { if (procCache.Count > 600) procCache.Clear(); procCache[pid] = (exe, aumid, now); }
    return (exe, aumid);
  }

  public static string ExeOf(uint pid) => ProcInfo(pid).Item1;

  static string WindowAumid(IntPtr h) {
    var iid = typeof(IPropertyStore).GUID;
    if (SHGetPropertyStoreForWindow(h, ref iid, out var ps) != 0 || ps == null) return null;
    try {
      var k = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
      if (ps.GetValue(ref k, out var v) == 0) { var s = v.GetString(); v.Clear(); return s; }
      return null;
    } finally { Marshal.ReleaseComObject(ps); }
  }

  static List<Win> Enumerate() {
    var list = new List<Win>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;              // visible, not owned
      int ex = GetWindowLong(h, -20); if ((ex & 0x80) != 0 && (ex & 0x40000) == 0) return true;  // tool windows
      if (DwmGetWindowAttribute(h, 14, out int cloaked, 4) == 0 && cloaked != 0) return true;
      int len = GetWindowTextLength(h); if (len == 0) return true;
      var sb = new StringBuilder(len + 1); GetWindowText(h, sb, sb.Capacity);
      GetWindowThreadProcessId(h, out uint pid);
      var (exe, paumid) = ProcInfo(pid);
      list.Add(new Win { h = h.ToInt64(), title = sb.ToString(), exe = exe, aumid = WindowAumid(h) ?? paumid, pid = (int)pid });
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static void Emit(bool force) {
    lock (emitGate) {
      try {
        var list = Enumerate();
        var json = Out.Json(list);
        lock (procCache) current = list;
        if (!force && json == lastJson) return;
        lastJson = json;
        Out.Send(new Dictionary<string, object> { ["type"] = "windows", ["list"] = list });
        Media.WindowsChanged();
      } catch (Exception e) { Out.Log("windows: " + e.Message); }
    }
  }

  public static void Focus(long hw) {
    var h = new IntPtr(hw);
    if (h == IntPtr.Zero) return;
    if (IsIconic(h)) ShowWindow(h, 9);
    var fg = GetForegroundWindow();
    uint curTid = GetCurrentThreadId();
    uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out _) : 0;
    uint targetTid = GetWindowThreadProcessId(h, out _);
    bool attachedFg = fgTid != 0 && fgTid != curTid && AttachThreadInput(curTid, fgTid, true);
    bool attachedTarget = targetTid != 0 && targetTid != curTid && targetTid != fgTid && AttachThreadInput(curTid, targetTid, true);
    try {
      BringWindowToTop(h);
      SetForegroundWindow(h);
    } finally {
      if (attachedTarget) AttachThreadInput(curTid, targetTid, false);
      if (attachedFg) AttachThreadInput(curTid, fgTid, false);
    }
  }
  public static void Close(long hw) => PostMessage(new IntPtr(hw), 0x0010, IntPtr.Zero, IntPtr.Zero);
  public static void Bottom(long hw) => SetWindowPos(new IntPtr(hw), new IntPtr(1), 0, 0, 0, 0, 0x0013);
  public static void Unminimize(long hw) { var h = new IntPtr(hw); ShowWindow(h, 4); SetWindowPos(h, new IntPtr(1), 0, 0, 0, 0, 0x0013); }
}

// ---------- shared COM bits ----------
[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPropertyStore {
  [PreserveSig] int GetCount(out uint c);
  [PreserveSig] int GetAt(uint i, out PROPERTYKEY k);
  [PreserveSig] int GetValue(ref PROPERTYKEY k, out PROPVARIANT v);
  [PreserveSig] int SetValue(ref PROPERTYKEY k, ref PROPVARIANT v);
  [PreserveSig] int Commit();
}
[StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public uint pid; }
[StructLayout(LayoutKind.Sequential)]
struct PROPVARIANT {
  public ushort vt; ushort r1, r2, r3; public IntPtr p; IntPtr p2;
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT v);
  public string GetString() => vt == 31 ? Marshal.PtrToStringUni(p) : null;
  public void Clear() => PropVariantClear(ref this);
}

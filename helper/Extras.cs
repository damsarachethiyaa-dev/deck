// Wi-Fi / Bluetooth radios, system stats, file search and power commands.
using System.Runtime.InteropServices;
using Windows.Devices.Radios;

namespace DeckHelper;

static class Radios {
  static Radio wifi, bt;
  static string last = "";
  static readonly object gate = new();
  public static void Start() {
    Task.Run(async () => {
      try {
        await Radio.RequestAccessAsync();
        foreach (var r in await Radio.GetRadiosAsync()) {
          if (r.Kind == RadioKind.WiFi && wifi == null) wifi = r;
          if (r.Kind == RadioKind.Bluetooth && bt == null) bt = r;
          r.StateChanged += (s, e) => Emit();
        }
        Emit(true);
      } catch (Exception e) { Out.Log("radios: " + e.Message); }
    });
  }
  public static void Emit(bool force = false) {
    lock (gate) {
      var o = new Dictionary<string, object> { ["type"] = "radios",
        ["wifi"] = wifi == null ? null : wifi.State.ToString(), ["bluetooth"] = bt == null ? null : bt.State.ToString() };
      var j = Out.Json(o); if (!force && j == last) return; last = j; Out.Send(o);
    }
  }
  public static void Set(string which, bool on) {
    var r = which == "wifi" ? wifi : which == "bluetooth" ? bt : null; if (r == null) return;
    Task.Run(async () => {
      var res = await r.SetStateAsync(on ? RadioState.On : RadioState.Off);
      if (res != RadioAccessStatus.Allowed) Out.Send(new Dictionary<string, object> { ["type"] = "notice", ["text"] = $"Windows didn't allow changing {which} ({res})." });
      Emit();
    });
  }
}

static class SysInfo {
  [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
  [StructLayout(LayoutKind.Sequential)] struct MEMSTATUS { public uint len, load; public ulong total, avail, totalPage, availPage, totalVirt, availVirt, availExt; }
  [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref MEMSTATUS m);
  [StructLayout(LayoutKind.Sequential)] struct POWERSTATUS { public byte ac, flag, percent, saver; public int life, full; }
  [DllImport("kernel32.dll")] static extern bool GetSystemPowerStatus(out POWERSTATUS p);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern int PdhOpenQuery(string src, IntPtr user, out IntPtr q);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern int PdhAddEnglishCounter(IntPtr q, string path, IntPtr user, out IntPtr c);
  [DllImport("pdh.dll")] static extern int PdhCollectQueryData(IntPtr q);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern int PdhGetFormattedCounterArray(IntPtr c, uint fmt, ref uint size, out uint count, IntPtr buf);

  static volatile bool on;
  static Thread worker;
  static readonly object startGate = new();
  public static void Start() { }
  public static void Enable(bool v) {
    on = v;
    if (v) {
      lock (startGate) {
        if (worker == null) { worker = new Thread(Loop) { IsBackground = true, Name = "sys" }; worker.Start(); }
      }
    }
  }

  static void Loop() {
    IntPtr q = IntPtr.Zero, gpu = IntPtr.Zero;
    try { if (PdhOpenQuery(null, IntPtr.Zero, out q) == 0) PdhAddEnglishCounter(q, @"\GPU Engine(*engtype_3D)\Utilization Percentage", IntPtr.Zero, out gpu); } catch { }
    GetSystemTimes(out long i0, out long k0, out long u0);
    if (q != IntPtr.Zero) PdhCollectQueryData(q);
    bool wasOn = on;
    while (true) {
      Thread.Sleep(wasOn ? 1500 : 300);
      if (!on) { wasOn = false; continue; }
      if (!wasOn) {
        // Fresh baseline when resuming from hidden so CPU/GPU don't average over the entire idle span.
        GetSystemTimes(out i0, out k0, out u0);
        if (q != IntPtr.Zero) PdhCollectQueryData(q);
        wasOn = true;
        Thread.Sleep(350);
        if (!on) { wasOn = false; continue; }
      }
      GetSystemTimes(out long i1, out long k1, out long u1);
      long idle = i1 - i0, total = (k1 - k0) + (u1 - u0); i0 = i1; k0 = k1; u0 = u1;
      double cpu = total > 0 ? Math.Clamp(Math.Round(100.0 * (total - idle) / total, 1), 0, 100) : 0;
      var m = new MEMSTATUS { len = (uint)Marshal.SizeOf<MEMSTATUS>() }; GlobalMemoryStatusEx(ref m);
      double? gpuPct = null;
      if (gpu != IntPtr.Zero && PdhCollectQueryData(q) == 0) gpuPct = ReadSum(gpu);
      GetSystemPowerStatus(out var ps);
      object battery = (ps.flag & 128) != 0 || ps.percent == 255 ? null : new { pct = (int)ps.percent, charging = ps.ac == 1 };
      Out.Send(new Dictionary<string, object> { ["type"] = "sys", ["cpu"] = cpu, ["gpu"] = gpuPct,
        ["ramUsed"] = Math.Round((m.total - m.avail) / 1073741824.0, 1), ["ramTotal"] = Math.Round(m.total / 1073741824.0, 1), ["ram"] = (int)m.load,
        ["battery"] = battery });
    }
  }

  // PDH_FMT_COUNTERVALUE_ITEM_W { wchar* name; PDH_FMT_COUNTERVALUE { DWORD status; double value } } — 24 bytes on x64
  static double ReadSum(IntPtr c) {
    uint size = 0;
    PdhGetFormattedCounterArray(c, 0x200, ref size, out uint count, IntPtr.Zero);
    if (size == 0 || size > 10_000_000) return 0;
    var buf = Marshal.AllocHGlobal((int)size);
    try {
      if (PdhGetFormattedCounterArray(c, 0x200, ref size, out count, buf) != 0) return 0;
      double sum = 0;
      for (int i = 0; i < count; i++) {
        var item = buf + i * 24;
        uint status = (uint)Marshal.ReadInt32(item + 8);
        if (status > 1) continue;   // PDH_CSTATUS_VALID_DATA (0) or PDH_CSTATUS_NEW_DATA (1)
        double val = Marshal.PtrToStructure<double>(item + 16);
        if (double.IsFinite(val) && val > 0) sum += val;
      }
      return Math.Round(Math.Clamp(sum, 0, 100), 1);
    } finally { Marshal.FreeHGlobal(buf); }
  }
}

// Files from the Windows Search index (what Explorer's search uses): fast, no disk crawling.
static class Files {
  static int latest;
  public static void Search(string id, string query) {
    int mine = Interlocked.Increment(ref latest);
    var t = new Thread(() => {
      var list = new List<object>();
      dynamic conn = null, rs = null;
      try {
        var q = query.Replace("'", "''").Replace("%", "").Replace("[", "").Replace("]", "").Replace("_", "").Replace("\"", "").Replace("\r", "").Replace("\n", "");
        if (q.Trim().Length < 2) { Send(id, list); return; }
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).Replace('\\', '/');
        conn = Activator.CreateInstance(Type.GetTypeFromProgID("ADODB.Connection"));
        conn.Open("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';");
        string sql = "SELECT TOP 8 System.ItemPathDisplay, System.ItemNameDisplay, System.ItemTypeText, System.DateModified FROM SystemIndex " +
                     $"WHERE SCOPE='file:{home}' AND System.FileName LIKE '%{q}%' AND System.Kind <> 'folder' ORDER BY System.Search.Rank DESC, System.DateModified DESC";
        rs = conn.Execute(sql, out object _);
        while (!rs.EOF && mine == Volatile.Read(ref latest)) {
          string p = rs.Fields.Item(0).Value as string;
          string n = rs.Fields.Item(1).Value as string;
          string k = rs.Fields.Item(2).Value as string;
          if (!string.IsNullOrEmpty(p)) list.Add(new { path = p, name = n ?? Path.GetFileName(p), kind = k });
          rs.MoveNext();
        }
      } catch (Exception e) { Out.Log("files: " + e.Message); }
      finally {
        if (rs != null) { try { rs.Close(); } catch { } if (Marshal.IsComObject(rs)) try { Marshal.ReleaseComObject(rs); } catch { } }
        if (conn != null) { try { conn.Close(); } catch { } if (Marshal.IsComObject(conn)) try { Marshal.ReleaseComObject(conn); } catch { } }
      }
      if (mine == Volatile.Read(ref latest)) Send(id, list);
    }) { IsBackground = true };
    t.SetApartmentState(ApartmentState.STA);
    t.Start();
  }
  static void Send(string id, List<object> list) => Out.Send(new Dictionary<string, object> { ["type"] = "files", ["id"] = id, ["list"] = list });
}

static class Power {
  [DllImport("user32.dll")] static extern bool LockWorkStation();
  [DllImport("powrprof.dll")] static extern bool SetSuspendState(bool hibernate, bool force, bool disableWake);
  // Deck asks the user to confirm restart/shutdown before sending these.
  public static void Do(string what) {
    switch (what) {
      case "lock": LockWorkStation(); break;
      case "sleep": SetSuspendState(false, false, false); break;
      case "restart": System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("shutdown.exe", "/r /t 0") { CreateNoWindow = true, UseShellExecute = false }); break;
      case "shutdown": System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("shutdown.exe", "/s /t 0") { CreateNoWindow = true, UseShellExecute = false }); break;
    }
  }
}

// Core Audio: per-app volume (grouped by the app that owns the audio), master volume, output devices.
using System.Runtime.InteropServices;

namespace DeckHelper;

static class Audio {
  static IMMDeviceEnumerator en;
  static string lastJson = "";
  static readonly object gate = new();
  static Guid ctx = Guid.Empty;
  static readonly string winDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows);

  public static void Start() {
    var t = new Thread(() => {
      try { en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCo(); } catch (Exception e) { Out.Log("audio: " + e.Message); return; }
      while (true) { Emit(false); Thread.Sleep(2500); }   // sessions come and go with apps; a calm poll is plenty
    }) { IsBackground = true, Name = "audio" };
    t.SetApartmentState(ApartmentState.MTA);
    t.Start();
  }

  class AppVol { public string host { get; set; } public float vol { get; set; } public bool muted { get; set; } public bool active { get; set; } }
  class Dev { public string id { get; set; } public string name { get; set; } public bool on { get; set; } }

  static void Release(object o) { if (o != null && Marshal.IsComObject(o)) try { Marshal.ReleaseComObject(o); } catch { } }

  static IMMDevice DefaultOut() {
    if (en == null) return null;
    try { en.GetDefaultAudioEndpoint(0 /*render*/, 1 /*multimedia*/, out var d); return d; } catch { return null; }
  }

  // Run an action against every active audio session on every output device, releasing COM objects cleanly.
  static void ForEachSession(Action<string, ISimpleAudioVolume, IAudioSessionControl2> visit) {
    if (en == null) return;
    var map = Proc.ParentMap();
    IMMDeviceCollection col = null;
    try {
      en.EnumAudioEndpoints(0, 1, out col);
      col.GetCount(out uint nd);
      for (uint di = 0; di < nd; di++) {
        IMMDevice dev = null; IAudioSessionManager2 mgr = null; IAudioSessionEnumerator list = null;
        try {
          col.Item(di, out dev);
          var iid = typeof(IAudioSessionManager2).GUID;
          dev.Activate(ref iid, 23, IntPtr.Zero, out object o);
          mgr = (IAudioSessionManager2)o;
          mgr.GetSessionEnumerator(out list);
          list.GetCount(out int n);
          for (int i = 0; i < n; i++) {
            IAudioSessionControl2 ctl = null;
            try {
              list.GetSession(i, out ctl);
              if (ctl.IsSystemSoundsSession() == 0) continue;          // S_OK means it IS the system sounds session
              ctl.GetProcessId(out uint pid); if (pid == 0) continue;
              var host = Proc.TopApp(pid, map); if (host == null) continue;
              if (host.StartsWith(winDir, StringComparison.OrdinalIgnoreCase) || Path.GetFileName(host).Contains("Svc", StringComparison.OrdinalIgnoreCase)) continue;
              if (ctl is ISimpleAudioVolume vol) visit(host, vol, ctl);
            } catch { } finally { Release(ctl); }
          }
        } catch { } finally { Release(list); Release(mgr); Release(dev); }
      }
    } catch { } finally { Release(col); }
  }

  public static void Emit(bool force) {
    if (en == null) return;
    lock (gate) {
      try {
        var groups = new Dictionary<string, AppVol>(StringComparer.OrdinalIgnoreCase);
        ForEachSession((host, vol, ctl) => {
          vol.GetMasterVolume(out float v); vol.GetMute(out bool m); ctl.GetState(out int st);
          if (!groups.TryGetValue(host, out var g)) groups[host] = g = new AppVol { host = host, vol = v, muted = m };
          else g.muted &= m;
          g.vol = Math.Max(g.vol, v); g.active |= st == 1;
        });
        float mv = 0; bool mm = true;
        var ep = MasterEndpoint();
        if (ep != null) {
          try { ep.GetMasterVolumeLevelScalar(out mv); ep.GetMute(out mm); } finally { Release(ep); }
        }
        var devs = Devices();
        var obj = new Dictionary<string, object> { ["type"] = "audio", ["master"] = new { vol = Math.Round(mv, 3), muted = mm },
          ["apps"] = groups.Values.Select(g => new { g.host, vol = Math.Round(g.vol, 3), g.muted, g.active }).ToList(), ["devices"] = devs };
        var json = Out.Json(obj);
        if (!force && json == lastJson) return;
        lastJson = json; Out.Send(obj);
      } catch (Exception e) { Out.Log("audio emit: " + e.Message); }
    }
  }

  static IAudioEndpointVolume MasterEndpoint() {
    var dev = DefaultOut(); if (dev == null) return null;
    try {
      var iid = typeof(IAudioEndpointVolume).GUID;
      dev.Activate(ref iid, 23, IntPtr.Zero, out object o);
      return (IAudioEndpointVolume)o;
    } catch { return null; } finally { Release(dev); }
  }

  static List<Dev> Devices() {
    var res = new List<Dev>();
    if (en == null) return res;
    IMMDeviceCollection col = null;
    IMMDevice defDev = null;
    try {
      en.EnumAudioEndpoints(0, 1 /*active*/, out col);
      col.GetCount(out uint n);
      string defId = null;
      defDev = DefaultOut();
      if (defDev != null) try { defDev.GetId(out defId); } catch { }
      for (uint i = 0; i < n; i++) {
        IMMDevice d = null; IPropertyStore ps = null;
        try {
          col.Item(i, out d); d.GetId(out string id);
          d.OpenPropertyStore(0, out ps);
          var k = new PROPERTYKEY { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };   // PKEY_Device_FriendlyName
          string name = id; if (ps.GetValue(ref k, out var v) == 0) { name = v.GetString() ?? id; v.Clear(); }
          res.Add(new Dev { id = id, name = name, on = id == defId });
        } catch { } finally { Release(ps); Release(d); }
      }
    } catch { } finally { Release(defDev); Release(col); }
    return res;
  }

  public static void SetAppVolume(string host, float v) {
    if (en == null || string.IsNullOrWhiteSpace(host)) return;
    lock (gate) { ForEachSession((h, vol, _) => { if (Same(h, host)) vol.SetMasterVolume(Math.Clamp(v, 0, 1), ref ctx); }); }
    Emit(false);
  }
  public static void SetAppMute(string host, bool m) {
    if (en == null || string.IsNullOrWhiteSpace(host)) return;
    lock (gate) { ForEachSession((h, vol, _) => { if (Same(h, host)) vol.SetMute(m, ref ctx); }); }
    Emit(false);
  }
  static bool Same(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase) ||
    string.Equals(Path.GetFileName(a), b, StringComparison.OrdinalIgnoreCase);
  public static void SetMaster(float v) {
    lock (gate) { var ep = MasterEndpoint(); if (ep == null) return; try { ep.SetMasterVolumeLevelScalar(Math.Clamp(v, 0, 1), ref ctx); } finally { Release(ep); } }
    Emit(false);
  }
  public static void SetMasterMute(bool m) {
    lock (gate) { var ep = MasterEndpoint(); if (ep == null) return; try { ep.SetMute(m, ref ctx); } finally { Release(ep); } }
    Emit(false);
  }

  // Switch the default output (speakers ↔ headset) for every role, like the Windows sound flyout does.
  public static void SetDefaultOutput(string id) {
    if (string.IsNullOrWhiteSpace(id)) return;
    IPolicyConfig pc = null;
    try {
      pc = (IPolicyConfig)new PolicyConfigCo();
      for (int role = 0; role < 3; role++) pc.SetDefaultEndpoint(id, role);
    } catch (Exception e) { Out.Log("audio output: " + e.Message); } finally { Release(pc); }
    Thread.Sleep(150); Emit(true);
  }
}

// ---------- Core Audio COM ----------
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCo { }
[ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")] class PolicyConfigCo { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  void EnumAudioEndpoints(int flow, int stateMask, out IMMDeviceCollection devices);
  void GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
  void GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
  void RegisterEndpointNotificationCallback(IntPtr client);
  void UnregisterEndpointNotificationCallback(IntPtr client);
}
[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection { void GetCount(out uint n); void Item(uint i, out IMMDevice d); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  void Activate(ref Guid iid, int clsCtx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  void OpenPropertyStore(int access, out IPropertyStore ps);
  void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
  void GetState(out int state);
}
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 {
  void GetAudioSessionControl(IntPtr g, int flags, out IntPtr ctl);
  void GetSimpleAudioVolume(IntPtr g, int flags, out IntPtr vol);
  void GetSessionEnumerator(out IAudioSessionEnumerator e);
  void RegisterSessionNotification(IntPtr n); void UnregisterSessionNotification(IntPtr n);
  void RegisterDuckNotification(IntPtr id, IntPtr n); void UnregisterDuckNotification(IntPtr n);
}
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator { void GetCount(out int n); void GetSession(int i, out IAudioSessionControl2 s); }
[ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 {
  void GetState(out int state);
  void GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string n); void SetDisplayName(string n, ref Guid c);
  void GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string p); void SetIconPath(string p, ref Guid c);
  void GetGroupingParam(out Guid g); void SetGroupingParam(ref Guid g, ref Guid c);
  void RegisterAudioSessionNotification(IntPtr n); void UnregisterAudioSessionNotification(IntPtr n);
  void GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string s);
  void GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string s);
  void GetProcessId(out uint pid);
  [PreserveSig] int IsSystemSoundsSession();
  void SetDuckingPreference(bool optOut);
}
[ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISimpleAudioVolume {
  void SetMasterVolume(float v, ref Guid c); void GetMasterVolume(out float v);
  void SetMute(bool m, ref Guid c); void GetMute(out bool m);
}
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  void RegisterControlChangeNotify(IntPtr n); void UnregisterControlChangeNotify(IntPtr n);
  void GetChannelCount(out uint n);
  void SetMasterVolumeLevel(float db, ref Guid c); void SetMasterVolumeLevelScalar(float v, ref Guid c);
  void GetMasterVolumeLevel(out float db); void GetMasterVolumeLevelScalar(out float v);
  void SetChannelVolumeLevel(uint ch, float db, ref Guid c); void SetChannelVolumeLevelScalar(uint ch, float v, ref Guid c);
  void GetChannelVolumeLevel(uint ch, out float db); void GetChannelVolumeLevelScalar(uint ch, out float v);
  void SetMute(bool m, ref Guid c); void GetMute(out bool m);
}
// Undocumented but long-stable interface Windows' own sound settings use to change the default device.
[ComImport, Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPolicyConfig {
  [PreserveSig] int GetMixFormat(); [PreserveSig] int GetDeviceFormat(); [PreserveSig] int ResetDeviceFormat(); [PreserveSig] int SetDeviceFormat();
  [PreserveSig] int GetProcessingPeriod(); [PreserveSig] int SetProcessingPeriod(); [PreserveSig] int GetShareMode(); [PreserveSig] int SetShareMode();
  [PreserveSig] int GetPropertyValue(); [PreserveSig] int SetPropertyValue();
  [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
  [PreserveSig] int SetEndpointVisibility();
}

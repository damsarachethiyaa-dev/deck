// Every media session Windows knows about (browser tabs, Spotify, players), pushed on change.
using System.Diagnostics;
using System.Runtime.InteropServices;
using Windows.Media.Control;
using Windows.Storage.Streams;

namespace DeckHelper;

static class Media {
  static GlobalSystemMediaTransportControlsSessionManager mgr;
  static readonly object gate = new();
  static readonly object emitGate = new();
  static readonly Dictionary<string, Art> arts = new();         // track key -> artwork
  static readonly HashSet<GlobalSystemMediaTransportControlsSession> hooked = new();
  static readonly Dictionary<string, (string host, DateTime at)> hostOf = new();   // "msedgewebview2.exe" -> host app exe
  static Timer debounce;
  static string lastJson = "", lastArtSig = "";
  class Art { public string data; public DateTime until; public DateTime seen; public bool reading; }

  public static void Start() {
    debounce = new Timer(_ => Emit(), null, Timeout.Infinite, Timeout.Infinite);
    Task.Run(async () => {
      try {
        mgr = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
        mgr.SessionsChanged += (s, e) => { HookAll(); Poke(); };
        mgr.CurrentSessionChanged += (s, e) => Poke();
        HookAll(); Poke();
        // timelines from browsers don't always fire events: a slow safety refresh while something plays
        while (true) { await Task.Delay(3000); if (AnyPlaying()) Poke(); }
      } catch (Exception e) { Out.Log("media: " + e.Message); }
    });
  }

  static bool AnyPlaying() {
    try { return mgr.GetSessions().Any(s => s.GetPlaybackInfo()?.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing); } catch { return false; }
  }

  static void HookAll() {
    var active = mgr.GetSessions().ToList();
    var activeSet = new HashSet<GlobalSystemMediaTransportControlsSession>(active);
    lock (gate) hooked.IntersectWith(activeSet);   // prune closed sessions so they don't leak
    foreach (var s in active) {
      lock (gate) { if (!hooked.Add(s)) continue; }
      s.MediaPropertiesChanged += (a, b) => { ArtSoon(); Poke(); };
      s.PlaybackInfoChanged += (a, b) => Poke();
      s.TimelinePropertiesChanged += (a, b) => Poke();
    }
  }

  // Windows often swaps or delays the thumbnail after a track change: re-check cleanly.
  static void ArtSoon() {
    lock (gate) foreach (var a in arts.Values) a.until = DateTime.Now.AddSeconds(15);
    _ = Task.Delay(1200).ContinueWith(_ => Poke());
    _ = Task.Delay(3500).ContinueWith(_ => Poke());
    _ = Task.Delay(7000).ContinueWith(_ => Poke());
  }

  public static void Poke() => debounce?.Change(90, Timeout.Infinite);
  public static void Refresh() { lock (emitGate) { lastJson = ""; lastArtSig = ""; } Poke(); }
  public static void WindowsChanged() { if (mgr != null) Poke(); }   // the "where is it playing" window may have changed

  static void Emit() {
    if (mgr == null) return;
    lock (emitGate) {
      try {
        var sessions = mgr.GetSessions().ToList();
        var cur = mgr.GetCurrentSession();
        var list = new List<Dictionary<string, object>>();
        for (int i = 0; i < sessions.Count; i++) list.Add(Info(sessions[i], i, cur != null && sessions[i].SourceAppUserModelId == cur.SourceAppUserModelId));
        lock (gate) foreach (var k in arts.Where(kv => (DateTime.Now - kv.Value.seen).TotalSeconds > 60).Select(kv => kv.Key).ToList()) arts.Remove(k);

        var json = Out.Json(list);
        var artSig = string.Join("|", list.Select(o => o["key"] + ":" + (Art_(o["key"] as string)?.Length ?? 0)));
        if (json == lastJson && artSig == lastArtSig) return;
        lastJson = json; lastArtSig = artSig;
        foreach (var o in list) o["art"] = Art_(o["key"] as string);
        Out.Send(new Dictionary<string, object> { ["type"] = "media", ["sessions"] = list });
      } catch (Exception e) { Out.Log("media emit: " + e.Message); }
    }
  }
  static string Art_(string key) { lock (gate) return arts.TryGetValue(key, out var a) ? a.data : null; }

  static Dictionary<string, object> Info(GlobalSystemMediaTransportControlsSession s, int idx, bool current) {
    GlobalSystemMediaTransportControlsSessionMediaProperties p = null;
    try { var t = s.TryGetMediaPropertiesAsync().AsTask(); if (t.Wait(2000)) p = t.Result; } catch { }
    var info = s.GetPlaybackInfo(); var tl = s.GetTimelineProperties(); var c = info?.Controls;
    string src = s.SourceAppUserModelId;
    string title = p?.Title ?? "", artist = p?.Artist ?? "";
    string key = $"{src}|{title}|{artist}";

    // artwork (read in the background; re-read for a few seconds after a change)
    Art art; bool shouldRead = false;
    lock (gate) {
      if (!arts.TryGetValue(key, out art)) { art = new Art { until = DateTime.Now.AddSeconds(15) }; arts[key] = art; }
      art.seen = DateTime.Now;
      if (p?.Thumbnail != null && !art.reading && (art.data == null || DateTime.Now < art.until)) {
        art.reading = true; shouldRead = true;
      }
    }
    if (shouldRead) {
      var thumb = p.Thumbnail;
      Task.Run(async () => {
        try {
          var d = await ReadArt(thumb);
          bool changed = false;
          lock (gate) { if (d != null && d != art.data) { art.data = d; changed = true; } }
          if (changed) Poke();
        } catch { }
        finally { lock (gate) art.reading = false; }
      });
    }

    string host = null;
    if (src != null && src.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) host = HostOf(src);

    // a window whose title holds the track title tells us where it's playing (browser tab, player)
    WinList.Win win = null;
    if (title.Length > 2) {
      var curWins = WinList.Current;
      win = curWins.FirstOrDefault(w => w.title != null && w.title.Contains(title, StringComparison.OrdinalIgnoreCase));
      if (win == null && title.Length > 14) {
        var prefix = title[..14];
        win = curWins.FirstOrDefault(w => w.title != null && w.title.Contains(prefix, StringComparison.OrdinalIgnoreCase));
      }
    }

    double pos = tl != null ? Math.Max(0, tl.Position.TotalSeconds) : 0;
    double dur = tl != null ? Math.Max(0, (tl.EndTime - tl.StartTime).TotalSeconds) : 0;
    long upd = tl != null ? tl.LastUpdatedTime.ToUnixTimeMilliseconds() : 0;

    return new Dictionary<string, object> {
      ["idx"] = idx, ["current"] = current, ["source"] = src, ["host"] = host,
      ["winH"] = win?.h, ["winTitle"] = win?.title, ["winExe"] = win?.exe, ["winAumid"] = win?.aumid,
      ["title"] = title, ["artist"] = artist, ["album"] = p?.AlbumTitle ?? "", ["albumArtist"] = p?.AlbumArtist ?? "",
      ["genres"] = p?.Genres?.ToArray() ?? Array.Empty<string>(), ["trackNo"] = p?.TrackNumber ?? 0,
      ["ptype"] = p?.PlaybackType?.ToString() ?? info?.PlaybackType?.ToString() ?? "",
      ["status"] = info?.PlaybackStatus.ToString() ?? "Closed",
      ["position"] = pos, ["duration"] = dur,
      ["updated"] = upd,
      ["canPrev"] = c?.IsPreviousEnabled ?? false, ["canNext"] = c?.IsNextEnabled ?? false,
      ["canToggle"] = c?.IsPlayPauseToggleEnabled ?? false, ["canSeek"] = c?.IsPlaybackPositionEnabled ?? false,
      ["canShuffle"] = c?.IsShuffleEnabled ?? false, ["canRepeat"] = c?.IsRepeatEnabled ?? false,
      ["shuffle"] = info?.IsShuffleActive ?? false, ["repeat"] = info?.AutoRepeatMode?.ToString() ?? "None",
      ["key"] = key,
    };
  }

  static async Task<string> ReadArt(IRandomAccessStreamReference thumb) {
    using var stream = await thumb.OpenReadAsync();
    if (stream.Size == 0 || stream.Size > 10_000_000) return null;
    using var reader = new DataReader(stream.GetInputStreamAt(0));
    uint n = await reader.LoadAsync((uint)stream.Size);
    var bytes = new byte[n]; reader.ReadBytes(bytes);
    var type = string.IsNullOrEmpty(stream.ContentType) ? "image/png" : stream.ContentType;
    return $"data:{type};base64,{Convert.ToBase64String(bytes)}";
  }

  static readonly HashSet<string> skipHosts = new(StringComparer.OrdinalIgnoreCase) {
    "EpicGamesLauncher.exe", "EpicWebHelper.exe", "Widgets.exe", "WidgetService.exe", "SearchHost.exe",
    "StartMenuExperienceHost.exe", "LockApp.exe", "OneDrive.exe", "LegionSpace.exe", "SteelSeriesGG.exe",
    "SteelSeriesGGClient.exe", "XboxPcApp.exe", "PhoneExperienceHost.exe", "ms-teams.exe", "Antigravity.exe",
  };
  static readonly HashSet<string> preferHosts = new(StringComparer.OrdinalIgnoreCase) {
    "Vireo.exe", "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "zen.exe", "opera.exe", "vivaldi.exe", "Spotify.exe",
  };
  // msedgewebview2.exe / chrome-style sources: walk up parent processes to the app that hosts them
  static string HostOf(string exeName) {
    lock (gate) if (hostOf.TryGetValue(exeName, out var h) && h.host != null && (DateTime.Now - h.at).TotalSeconds < 30) return h.host;
    string found = null;
    try {
      var parents = Proc.ParentMap();
      var name = Path.GetFileNameWithoutExtension(exeName);
      var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
      foreach (var pr in Process.GetProcessesByName(name)) {
        using (pr) {
          uint cur = (uint)pr.Id; int guard = 0;
          while (guard++ < 12 && parents.TryGetValue(cur, out var par) && par.parent != 0) {
            cur = par.parent;
            if (!parents.TryGetValue(cur, out var pp)) break;
            if (!pp.name.Equals(exeName, StringComparison.OrdinalIgnoreCase)) {
              var path = WinList.ExeOf(cur);
              if (path != null) {
                var fn = Path.GetFileName(path);
                if (!skipHosts.Contains(fn)) counts[path] = counts.GetValueOrDefault(path) + (preferHosts.Contains(fn) ? 10 : 1);
              }
              break;
            }
          }
        }
      }
      found = counts.OrderByDescending(kv => kv.Value).Select(kv => kv.Key).FirstOrDefault();
    } catch { }
    lock (gate) hostOf[exeName] = (found, DateTime.Now);
    return found;
  }

  [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  const byte VK_MEDIA_NEXT_TRACK = 0xB0, VK_MEDIA_PREV_TRACK = 0xB1, VK_MEDIA_PLAY_PAUSE = 0xB3;
  static void SendMediaKey(byte vk) {
    try { keybd_event(vk, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 2 /*KEYEVENTF_KEYUP*/, UIntPtr.Zero); } catch { }
  }

  // None → List (repeat all) → Track (repeat one) → None
  static Windows.Media.MediaPlaybackAutoRepeatMode NextRepeat(Windows.Media.MediaPlaybackAutoRepeatMode? m) =>
    m == Windows.Media.MediaPlaybackAutoRepeatMode.None || m == null ? Windows.Media.MediaPlaybackAutoRepeatMode.List
    : m == Windows.Media.MediaPlaybackAutoRepeatMode.List ? Windows.Media.MediaPlaybackAutoRepeatMode.Track : Windows.Media.MediaPlaybackAutoRepeatMode.None;
  public static void Control(string what, int idx, double secs) {
    var sessions = mgr?.GetSessions(); if (sessions == null || idx < 0 || idx >= sessions.Count) return;
    var s = sessions[idx];
    Task.Run(async () => {
      try {
        var info = s.GetPlaybackInfo();
        var tl = s.GetTimelineProperties();
        double pos = tl != null ? Math.Max(0, tl.Position.TotalSeconds) : 0;
        double dur = tl != null ? Math.Max(0, (tl.EndTime - tl.StartTime).TotalSeconds) : 0;
        switch (what) {
          case "toggle": {
            bool ok = await s.TryTogglePlayPauseAsync();
            if (!ok) {
              ok = info?.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing
                ? await s.TryPauseAsync() : await s.TryPlayAsync();
            }
            if (!ok) SendMediaKey(VK_MEDIA_PLAY_PAUSE);
            break;
          }
          case "next": {
            bool ok = await s.TrySkipNextAsync();
            if (!ok) {
              if (dur > 0 && (info?.Controls?.IsPlaybackPositionEnabled ?? false))
                await s.TryChangePlaybackPositionAsync((long)(Math.Min(Math.Max(0, dur - 1), pos + 10) * 10_000_000));
              else SendMediaKey(VK_MEDIA_NEXT_TRACK);
            }
            break;
          }
          case "prev": {
            bool canPrev = info?.Controls?.IsPreviousEnabled ?? false;
            bool ok = canPrev && await s.TrySkipPreviousAsync();
            if (!ok) {
              if (dur > 0 && (info?.Controls?.IsPlaybackPositionEnabled ?? false)) {
                double target = pos > 3.5 ? Math.Max(0, pos - 10) : 0;
                await s.TryChangePlaybackPositionAsync((long)(target * 10_000_000));
              } else {
                ok = await s.TrySkipPreviousAsync();
                if (!ok) SendMediaKey(VK_MEDIA_PREV_TRACK);
              }
            }
            break;
          }
          case "seek": await s.TryChangePlaybackPositionAsync((long)(Math.Max(0, secs) * 10_000_000)); break;
          case "shuffle": await s.TryChangeShuffleActiveAsync(!(info?.IsShuffleActive ?? false)); break;
          case "repeat": await s.TryChangeAutoRepeatModeAsync(NextRepeat(info?.AutoRepeatMode)); break;
        }
        Poke();
      } catch (Exception e) { Out.Log("media ctrl: " + e.Message); }
    });
  }
}

// process tree helpers (shared with Audio)
static class Proc {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32 { public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID; public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile; }
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32First(IntPtr h, ref PROCESSENTRY32 e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32Next(IntPtr h, ref PROCESSENTRY32 e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  static Dictionary<uint, (uint parent, string name)> cached; static DateTime cachedAt;
  public static Dictionary<uint, (uint parent, string name)> ParentMap() {
    lock (typeof(Proc)) { if (cached != null && (DateTime.Now - cachedAt).TotalSeconds < 5) return cached; }
    var map = new Dictionary<uint, (uint, string)>();
    var snap = CreateToolhelp32Snapshot(2, 0);
    if (snap != IntPtr.Zero && snap != new IntPtr(-1)) {
      var e = new PROCESSENTRY32 { dwSize = (uint)Marshal.SizeOf<PROCESSENTRY32>() };
      if (Process32First(snap, ref e)) do { map[e.th32ProcessID] = (e.th32ParentProcessID, e.szExeFile); } while (Process32Next(snap, ref e));
      CloseHandle(snap);
    }
    lock (typeof(Proc)) { cached = map; cachedAt = DateTime.Now; }
    return map;
  }
  // The app a process belongs to: climb past helper copies of itself (chrome.exe → chrome.exe),
  // and past web-view processes to the app hosting them (msedgewebview2.exe → Vireo.exe).
  public static string TopApp(uint pid, Dictionary<uint, (uint parent, string name)> map) {
    if (!map.TryGetValue(pid, out var me)) return WinList.ExeOf(pid);
    uint cur = pid; int guard = 0;
    while (guard++ < 16 && map.TryGetValue(cur, out var node) && map.TryGetValue(node.parent, out var par) && par.name.Equals(me.name, StringComparison.OrdinalIgnoreCase)) cur = node.parent;
    if (me.name.Equals("msedgewebview2.exe", StringComparison.OrdinalIgnoreCase) && map.TryGetValue(cur, out var top) && map.ContainsKey(top.parent))
      return WinList.ExeOf(top.parent) ?? WinList.ExeOf(cur);
    return WinList.ExeOf(cur) ?? WinList.ExeOf(pid);
  }
}

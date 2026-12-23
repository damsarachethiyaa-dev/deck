// Deck helper: one small native process for everything Deck needs from Windows.
//   DeckHelper scan <cacheDir>   -> prints one JSON object: installed apps (+ icons) and the signed-in user
//   DeckHelper live              -> streams JSON lines (windows, foreground, media, audio, radios, sys, files)
//                                   and takes commands on stdin (see Commands below)
// Event-driven: Windows tells us when windows, focus or media change, so it idles at ~0% CPU.
using System.Text.Json;

namespace DeckHelper;

static class Out {
  static readonly object gate = new();
  static readonly JsonSerializerOptions opts = new() { DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.Never };
  public static void Send(object o) {
    var line = JsonSerializer.Serialize(o, opts);
    lock (gate) { Console.Out.WriteLine(line); Console.Out.Flush(); }
  }
  public static string Json(object o) => JsonSerializer.Serialize(o, opts);
  public static void Log(string msg) { lock (gate) { Console.Error.WriteLine(msg); } }
}

static class Program {
  [STAThread]
  static int Main(string[] args) {
    Console.OutputEncoding = System.Text.Encoding.UTF8;
    Console.InputEncoding = System.Text.Encoding.UTF8;
    try {
      if (args.Length >= 2 && args[0] == "scan") { Scan.Run(args[1]); return 0; }
      if (args.Length >= 1 && args[0] == "live") { Live(); return 0; }
      Console.Error.WriteLine("usage: DeckHelper scan <cacheDir> | live");
      return 2;
    } catch (Exception e) { Out.Log("fatal: " + e); return 1; }
  }

  static void Live() {
    WinList.Start();                 // window list + foreground (WinEvent hooks on their own thread)
    Media.Start();                   // media sessions (GSMTC events)
    Audio.Start();                   // per-app volume, output devices
    Radios.Start();                  // Wi-Fi / Bluetooth
    SysInfo.Start();                 // CPU / GPU / RAM / battery (only while Deck asks for it)
    AudioVis.Start();                // real WASAPI bass visualizer (only while Deck is visible & playing)

    string line;
    while ((line = Console.In.ReadLine()) != null) {
      try { Command(line.Trim()); } catch (Exception e) { Out.Log("cmd failed: " + line + " :: " + e.Message); }
    }
    Environment.Exit(0);             // Deck closed our stdin: we're done
  }

  // ---------- Commands ----------
  static void Command(string line) {
    if (line.Length == 0) return;
    var sp = line.IndexOf(' ');
    var cmd = sp < 0 ? line : line[..sp];
    var rest = sp < 0 ? "" : line[(sp + 1)..];
    string[] a = rest.Split(' ', StringSplitOptions.RemoveEmptyEntries);
    switch (cmd) {
      case "focus": if (a.Length >= 1 && long.TryParse(a[0], out var fh)) WinList.Focus(fh); break;
      case "close": if (a.Length >= 1 && long.TryParse(a[0], out var ch)) WinList.Close(ch); break;
      case "bottom": if (a.Length >= 1 && long.TryParse(a[0], out var bh)) WinList.Bottom(bh); break;
      case "unmin": if (a.Length >= 1 && long.TryParse(a[0], out var uh)) WinList.Unminimize(uh); break;
      case "toggle": case "next": case "prev": case "shuffle": case "repeat":
        if (a.Length >= 1 && int.TryParse(a[0], out var mi)) Media.Control(cmd, mi, 0); break;
      case "seek":
        if (a.Length >= 2 && int.TryParse(a[0], out var si) && double.TryParse(a[1], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var secs))
          Media.Control("seek", si, secs); break;
      case "vol": {
        int lsp = rest.LastIndexOf(' ');
        if (lsp > 0 && float.TryParse(rest[(lsp + 1)..], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var v))
          Audio.SetAppVolume(rest[..lsp].Trim(), v);
        break;
      }
      case "mute": {
        int lsp = rest.LastIndexOf(' ');
        if (lsp > 0) Audio.SetAppMute(rest[..lsp].Trim(), rest[(lsp + 1)..].Trim() == "1");
        break;
      }
      case "mastervol":
        if (a.Length >= 1 && float.TryParse(a[0], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var mv))
          Audio.SetMaster(mv); break;
      case "mastermute": if (a.Length >= 1) Audio.SetMasterMute(a[0] == "1"); break;
      case "output": if (rest.Length > 0) Audio.SetDefaultOutput(rest.Trim()); break;
      case "radio": if (a.Length >= 2) Radios.Set(a[0], a[1] == "1"); break;
      case "sys": SysInfo.Enable(a.Length > 0 && a[0] == "on"); break;
      case "vis": AudioVis.Enable(a.Length > 0 && a[0] == "on"); break;
      case "files": { var sp2 = rest.IndexOf(' '); if (sp2 > 0) Files.Search(rest[..sp2], rest[(sp2 + 1)..]); break; }
      case "power": if (a.Length >= 1) Power.Do(a[0]); break;
      case "refresh": WinList.Emit(true); Media.Refresh(); Audio.Emit(true); Radios.Emit(true); break;
    }
  }
}

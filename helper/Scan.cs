// Installed apps (Start menu "All apps", desktop + Store), their real icons, and the signed-in user.
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace DeckHelper;

static class Scan {
  static readonly Regex skipName = new(@"\b(uninstall|uninstaller|readme|read me|release notes|license|documentation|help|manual|website|changelog|what's new)\b", RegexOptions.IgnoreCase);
  static readonly Regex skipId = new(@"\.(txt|html?|url|chm|pdf|md|rtf|log|ini)$|^https?://", RegexOptions.IgnoreCase);

  public static void Run(string cache) {
    Directory.CreateDirectory(Path.Combine(cache, "icons"));
    var apps = new List<object>();
    dynamic shell = null, folder = null, items = null;
    try {
      shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
      folder = shell.NameSpace("shell:AppsFolder");
      items = folder?.Items();
      if (items != null) {
        foreach (dynamic item in items) {
          try {
            string name = item.Name as string, id = item.Path as string;
            if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(id) || skipName.IsMatch(name) || skipId.IsMatch(id)) continue;
            string target = null; try { target = item.ExtendedProperty("System.Link.TargetParsingPath") as string; } catch { }
            string exe = target != null && Regex.IsMatch(target, @"^[a-z]:\\.+\.exe$", RegexOptions.IgnoreCase) ? target : null;
            if (exe != null && !File.Exists(exe)) continue;                                // broken shortcut: the program is gone
            var file = Path.Combine(cache, "icons", "v2_" + Hash(id) + ".png");
            if (!File.Exists(file) || new FileInfo(file).Length == 0) Icon.Save("shell:AppsFolder\\" + id, file, 128);
            bool has = File.Exists(file) && new FileInfo(file).Length > 0;
            apps.Add(new { id, name, exe, target, icon = has ? file : null, fill = has ? Math.Round(Icon.Fill(file), 2) : 0 });
          } catch { }
          finally { if (item != null && Marshal.IsComObject(item)) try { Marshal.ReleaseComObject(item); } catch { } }
        }
      }
    } finally {
      if (items != null && Marshal.IsComObject(items)) try { Marshal.ReleaseComObject(items); } catch { }
      if (folder != null && Marshal.IsComObject(folder)) try { Marshal.ReleaseComObject(folder); } catch { }
      if (shell != null && Marshal.IsComObject(shell)) try { Marshal.ReleaseComObject(shell); } catch { }
    }
    Console.Out.Write(Out.Json(new { user = User(cache), apps = apps.OrderBy(a => ((dynamic)a).name as string, StringComparer.OrdinalIgnoreCase).ToList() }));
  }

  static string Hash(string s) => Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(s)))[..16].ToLowerInvariant();

  [DllImport("netapi32.dll", CharSet = CharSet.Unicode)] static extern int NetUserGetInfo(string server, string user, int level, out IntPtr buf);
  [DllImport("netapi32.dll")] static extern int NetApiBufferFree(IntPtr buf);
  static object User(string cache) {
    string name = Environment.UserName, email = null, avatar = null;
    try {   // USER_INFO_10 { name, comment, usr_comment, full_name }: four string pointers
      if (NetUserGetInfo(null, Environment.UserName, 10, out var buf) == 0 && buf != IntPtr.Zero) {
        try {
          var full = Marshal.PtrToStringUni(Marshal.ReadIntPtr(buf, IntPtr.Size * 3));
          if (!string.IsNullOrWhiteSpace(full)) name = full;
        } finally { NetApiBufferFree(buf); }
      }
    } catch { }
    try { using var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\IdentityCRL\UserExtendedProperties"); email = k?.GetSubKeyNames().FirstOrDefault(); } catch { }
    try {
      var sid = System.Security.Principal.WindowsIdentity.GetCurrent().User.Value;
      using var k = Registry.LocalMachine.OpenSubKey($@"SOFTWARE\Microsoft\Windows\CurrentVersion\AccountPicture\Users\{sid}");
      foreach (var v in new[] { "Image448", "Image240", "Image192", "Image96" }) {
        if (k?.GetValue(v) is string p && File.Exists(p)) { avatar = Path.Combine(cache, "avatar" + Path.GetExtension(p)); File.Copy(p, avatar, true); break; }
      }
    } catch { }
    return new { name, email, avatar };
  }
}

static class Icon {
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr phbm); }
  [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAP { public int bmType, bmWidth, bmHeight, bmWidthBytes; public ushort bmPlanes, bmBitsPixel; public IntPtr bmBits; }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
  [DllImport("gdi32.dll")] static extern int GetObject(IntPtr h, int c, ref BITMAP bm);

  public static bool Save(string parse, string outPath, int px) {
    var iid = typeof(IShellItemImageFactory).GUID;
    if (SHCreateItemFromParsingName(parse, IntPtr.Zero, ref iid, out var f) != 0 || f == null) return false;
    IntPtr hb = IntPtr.Zero;
    try {
      if (f.GetImage(new SIZE { cx = px, cy = px }, 0x5 /* ICONONLY | BIGGERSIZEOK */, out hb) != 0 || hb == IntPtr.Zero) return false;
      var bm = new BITMAP(); GetObject(hb, Marshal.SizeOf<BITMAP>(), ref bm);
      if (bm.bmBits == IntPtr.Zero || bm.bmBitsPixel != 32 || bm.bmWidth <= 0 || bm.bmHeight == 0) return false;
      int h = Math.Abs(bm.bmHeight);
      using var src = new Bitmap(bm.bmWidth, h, bm.bmWidthBytes, PixelFormat.Format32bppPArgb, bm.bmBits);
      using var copy = new Bitmap(bm.bmWidth, h, PixelFormat.Format32bppArgb);
      using (var g = Graphics.FromImage(copy)) g.DrawImage(src, 0, 0, bm.bmWidth, h);
      if (bm.bmHeight > 0) copy.RotateFlip(RotateFlipType.RotateNoneFlipY);   // bottom-up DIB
      using var clean = UnframeAndFit(copy, px);
      clean.Save(outPath, ImageFormat.Png);
      return true;
    } catch { return false; }
    finally {
      if (hb != IntPtr.Zero) DeleteObject(hb);
      if (Marshal.IsComObject(f)) try { Marshal.ReleaseComObject(f); } catch { }
    }
  }

  // Windows renders small classic icons (32/48px) centered inside a 128px box with a thin faint grey border.
  // Detect that framing, strip the faint outer border, crop tightly to the actual icon, and cleanly upscale.
  static Bitmap UnframeAndFit(Bitmap bmp, int targetPx) {
    int w = bmp.Width, h = bmp.Height;
    if (w < 16 || h < 16) return (Bitmap)bmp.Clone();
    var d = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    byte[] px;
    int stride = d.Stride;
    try {
      px = new byte[stride * h];
      Marshal.Copy(d.Scan0, px, 0, px.Length);
    } finally { bmp.UnlockBits(d); }

    // Find tight bounding box ignoring faint outer border ring (outer 6px where alpha < 160 or very faint grey)
    int margin = Math.Max(4, w / 16);
    int x0 = w, y0 = h, x1 = -1, y1 = -1;
    // First check inner region (excluding thin Windows box border along the outer 6px edge)
    int ix0 = w, iy0 = h, ix1 = -1, iy1 = -1;
    for (int y = margin; y < h - margin; y++) {
      for (int x = margin; x < w - margin; x++) {
        if (px[y * stride + x * 4 + 3] > 45) {
          if (x < ix0) ix0 = x; if (x > ix1) ix1 = x;
          if (y < iy0) iy0 = y; if (y > iy1) iy1 = y;
        }
      }
    }
    int innerW = ix1 >= ix0 ? ix1 - ix0 + 1 : 0;
    int innerH = iy1 >= iy0 ? iy1 - iy0 + 1 : 0;
    int innerSpan = Math.Max(innerW, innerH);
    bool framedSmall = innerSpan > 8 && innerSpan < (int)(w * 0.72) && ix0 > margin + 6 && iy0 > margin + 6 && ix1 < w - margin - 6 && iy1 < h - margin - 6;

    if (!framedSmall) {
      // Normal full-size icon: check if it simply has generous transparent padding without a box frame
      for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
          if (px[y * stride + x * 4 + 3] > 45) {
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
      }
      int fullSpan = x1 >= x0 ? Math.Max(x1 - x0 + 1, y1 - y0 + 1) : 0;
      if (fullSpan == 0 || fullSpan >= (int)(w * 0.78)) return (Bitmap)bmp.Clone();
      ix0 = x0; iy0 = y0; ix1 = x1; iy1 = y1;
      innerW = ix1 - ix0 + 1; innerH = iy1 - iy0 + 1; innerSpan = fullSpan;
    }

    // Crop cleanly to the real icon and scale smoothly to fill ~86% of the target square
    var dst = new Bitmap(targetPx, targetPx, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(dst)) {
      g.Clear(Color.Transparent);
      g.CompositingQuality = System.Drawing.Drawing2D.CompositingQuality.HighQuality;
      g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
      g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.HighQuality;
      g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
      double scale = (targetPx * 0.86) / innerSpan;
      int dw = Math.Max(1, (int)Math.Round(innerW * scale));
      int dh = Math.Max(1, (int)Math.Round(innerH * scale));
      int dx = (targetPx - dw) / 2, dy = (targetPx - dh) / 2;
      g.DrawImage(bmp, new Rectangle(dx, dy, dw, dh), new Rectangle(ix0, iy0, innerW, innerH), GraphicsUnit.Pixel);
    }
    return dst;
  }

  // How much of the canvas is really drawn (0..1); old low-res icons sit small in a faint frame.
  public static double Fill(string path) {
    try {
      using var b = new Bitmap(path);
      if (b.Width <= 0 || b.Height <= 0) return 0;
      var d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      byte[] px;
      try {
        px = new byte[d.Stride * b.Height];
        Marshal.Copy(d.Scan0, px, 0, px.Length);
      } finally { b.UnlockBits(d); }
      int x0 = b.Width, y0 = b.Height, x1 = -1, y1 = -1;
      for (int y = 0; y < b.Height; y++) for (int x = 0; x < b.Width; x++)
        if (px[y * d.Stride + x * 4 + 3] > 80) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      return x1 < 0 ? 0 : Math.Max(x1 - x0 + 1, y1 - y0 + 1) / (double)b.Width;
    } catch { return 0; }
  }
}

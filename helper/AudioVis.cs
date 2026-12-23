// Real-time WASAPI loopback bass analyzer: automatically locks onto whichever render endpoint
// actually has live audio (works seamlessly with SteelSeries Sonar Media/Gaming, speakers, headsets),
// runs 5 zero-allocation biquad bandpass filters focused on sub-bass & bass (35-420 Hz), and streams
// smooth auto-gained bass levels at ~30fps ONLY while enabled ("vis on"). Idles at 0% CPU when off.
using System.Runtime.InteropServices;

namespace DeckHelper;

static class AudioVis {
  static readonly ManualResetEventSlim wake = new(false);
  static volatile bool enabled;
  static readonly Guid IID_IAudioClient = new("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
  static readonly Guid IID_IAudioCaptureClient = new("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
  static readonly Guid IID_IAudioMeterInformation = new("C02216F6-8C67-4B5B-9D00-D008E73E0064");
  static readonly Guid KSDATAFORMAT_SUBTYPE_IEEE_FLOAT = new("00000003-0000-0010-8000-00AA00389B71");
  static readonly Guid KSDATAFORMAT_SUBTYPE_PCM = new("00000001-0000-0010-8000-00AA00389B71");

  const int AUDCLNT_SHAREMODE_SHARED = 0;
  const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
  const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
  const int AUDCLNT_E_DEVICE_INVALIDATED = unchecked((int)0x88890004);

  public static void Start() {
    var t = new Thread(Run) { IsBackground = true, Name = "audiovis" };
    t.SetApartmentState(ApartmentState.MTA);
    t.Start();
  }

  public static void Enable(bool on) {
    enabled = on;
    if (on) wake.Set();
    else wake.Reset();
  }

  static void Release(object o) { if (o != null && Marshal.IsComObject(o)) try { Marshal.ReleaseComObject(o); } catch { } }

  // 2nd-order biquad bandpass filter (RBJ Audio EQ Cookbook, constant 0 dB peak gain).
  struct Biquad {
    public float b0, b1, b2, a1, a2, z1, z2;
    public void SetBandpass(float fs, float fc, float q) {
      fc = Math.Clamp(fc, 20f, fs * 0.45f);
      double w0 = 2.0 * Math.PI * fc / fs;
      double cosw = Math.Cos(w0), sinw = Math.Sin(w0);
      double alpha = sinw / (2.0 * q);
      double a0 = 1.0 + alpha;
      b0 = (float)(alpha / a0);
      b1 = 0f;
      b2 = (float)(-alpha / a0);
      a1 = (float)((-2.0 * cosw) / a0);
      a2 = (float)((1.0 - alpha) / a0);
      z1 = 0f; z2 = 0f;
    }
    public float Process(float x) {
      float y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      if (!float.IsFinite(y)) { z1 = 0f; z2 = 0f; return 0f; }
      return y;
    }
  }

  static void Run() {
    IMMDeviceEnumerator en = null;
    try { en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCo(); } catch (Exception e) { Out.Log("vis enum: " + e.Message); return; }

    while (true) {
      if (!enabled) { wake.Wait(); continue; }
      try {
        CaptureLoop(en);
      } catch (Exception e) {
        Out.Log("vis: " + e.Message);
        Thread.Sleep(500);
      }
    }
  }

  // Pick whichever active render endpoint actually has live audio right now (handles SteelSeries Sonar Media/Gaming, etc.).
  static string PickBestDeviceId(IMMDeviceEnumerator en) {
    string defId = null;
    IMMDevice defDev = null;
    try {
      en.GetDefaultAudioEndpoint(0 /*eRender*/, 1 /*eMultimedia*/, out defDev);
      defDev?.GetId(out defId);
    } catch { } finally { Release(defDev); }

    string bestPeakId = null;
    float bestPeak = 0.0005f;
    string bestSessionId = null;

    IMMDeviceCollection col = null;
    try {
      en.EnumAudioEndpoints(0 /*eRender*/, 1 /*active*/, out col);
      col.GetCount(out uint n);
      for (uint i = 0; i < n; i++) {
        IMMDevice d = null;
        IAudioMeterInformation meter = null;
        IAudioSessionManager2 mgr = null;
        IAudioSessionEnumerator list = null;
        try {
          col.Item(i, out d);
          d.GetId(out string id);
          try {
            var miid = IID_IAudioMeterInformation;
            d.Activate(ref miid, 23, IntPtr.Zero, out object mo);
            meter = (IAudioMeterInformation)mo;
            if (meter.GetPeakValue(out float pk) == 0 && pk > bestPeak) {
              bestPeak = pk;
              bestPeakId = id;
            }
          } catch { }
          if (bestSessionId == null) {
            try {
              var siid = typeof(IAudioSessionManager2).GUID;
              d.Activate(ref siid, 23, IntPtr.Zero, out object so);
              mgr = (IAudioSessionManager2)so;
              mgr.GetSessionEnumerator(out list);
              list.GetCount(out int sc);
              for (int j = 0; j < sc; j++) {
                IAudioSessionControl2 ctl = null;
                try {
                  list.GetSession(j, out ctl);
                  if (ctl.IsSystemSoundsSession() == 0) continue;
                  ctl.GetState(out int st);
                  if (st == 1) { bestSessionId = id; break; }
                } catch { } finally { Release(ctl); }
              }
            } catch { }
          }
        } catch { } finally { Release(list); Release(mgr); Release(meter); Release(d); }
      }
    } catch { } finally { Release(col); }

    return bestPeakId ?? bestSessionId ?? defId;
  }

  static void CaptureLoop(IMMDeviceEnumerator en) {
    IMMDevice dev = null;
    IAudioClient client = null;
    IAudioCaptureClient cap = null;
    IntPtr fmtPtr = IntPtr.Zero;
    bool started = false;

    try {
      string devId = PickBestDeviceId(en);
      if (devId != null) {
        try { en.GetDevice(devId, out dev); } catch { dev = null; }
      }
      if (dev == null) {
        en.GetDefaultAudioEndpoint(0 /*eRender*/, 1 /*eMultimedia*/, out dev);
        dev?.GetId(out devId);
      }
      if (dev == null) { Thread.Sleep(400); return; }

      Guid clientIid = IID_IAudioClient;
      dev.Activate(ref clientIid, 23, IntPtr.Zero, out object clientObj);
      client = (IAudioClient)clientObj;

      int hr = client.GetMixFormat(out fmtPtr);
      if (hr < 0 || fmtPtr == IntPtr.Zero) { Out.Log($"vis GetMixFormat hr=0x{hr:X8}"); Thread.Sleep(400); return; }

      ushort formatTag = (ushort)Marshal.ReadInt16(fmtPtr, 0);
      ushort channels = (ushort)Marshal.ReadInt16(fmtPtr, 2);
      int sampleRate = Marshal.ReadInt32(fmtPtr, 4);
      ushort bitsPerSample = (ushort)Marshal.ReadInt16(fmtPtr, 14);
      bool isFloat = formatTag == 3;
      bool isPcm16 = formatTag == 1 && bitsPerSample == 16;
      if (formatTag == 0xFFFE) {
        byte[] gbytes = new byte[16];
        Marshal.Copy(IntPtr.Add(fmtPtr, 24), gbytes, 0, 16);
        var sub = new Guid(gbytes);
        isFloat = sub == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
        isPcm16 = sub == KSDATAFORMAT_SUBTYPE_PCM && bitsPerSample == 16;
      }
      if ((!isFloat && !isPcm16) || channels == 0 || sampleRate < 8000) {
        Out.Log($"vis unsupported fmt tag={formatTag} ch={channels} sr={sampleRate} bits={bitsPerSample}");
        Thread.Sleep(1000);
        return;
      }

      // 100 ms shared-mode loopback buffer
      hr = client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 1_000_000, 0, fmtPtr, IntPtr.Zero);
      if (hr < 0) { Out.Log($"vis Initialize hr=0x{hr:X8} tag={formatTag} ch={channels} sr={sampleRate} bits={bitsPerSample}"); Thread.Sleep(400); return; }

      Guid capIid = IID_IAudioCaptureClient;
      hr = client.GetService(ref capIid, out object capObj);
      if (hr < 0 || capObj == null) { Out.Log($"vis GetService hr=0x{hr:X8}"); Thread.Sleep(400); return; }
      cap = (IAudioCaptureClient)capObj;

      hr = client.Start();
      if (hr < 0) { Out.Log($"vis Start hr=0x{hr:X8}"); Thread.Sleep(400); return; }
      started = true;

      // 5 bass-centric frequency bands (ordered symmetrically for visual wave:
      // [upper-bass 210Hz, kick 88Hz, sub-bass 52Hz, punch-bass 135Hz, low-mid 340Hz])
      float[] freqs = { 210f, 88f, 52f, 135f, 340f };
      float[] qs    = { 1.35f, 1.25f, 1.15f, 1.3f, 1.45f };
      var filters = new Biquad[5];
      for (int i = 0; i < 5; i++) filters[i].SetBandpass(sampleRate, freqs[i], qs[i]);

      float[] smooth = new float[5];
      float[] accSq = new float[5];
      float[] agc = { 0.012f, 0.012f, 0.012f, 0.012f, 0.012f };
      float bassEnv = 0f, bassAvg = 0.015f, bassSmooth = 0f;
      int totalSamples = 0;
      long lastEmit = Environment.TickCount64;
      long lastSignalAt = lastEmit;
      long lastDevCheck = lastEmit;
      bool sentIdleZero = false;

      float[] floatBuf = new float[8192];
      short[] shortBuf = new short[8192];

      while (enabled) {
        Thread.Sleep(16);

        long now = Environment.TickCount64;
        // If current device has been silent for 1.2s, check if audio moved to another endpoint (e.g. Sonar Media vs Gaming)
        if (now - lastDevCheck > 1200 && now - lastSignalAt > 1200) {
          lastDevCheck = now;
          var bestId = PickBestDeviceId(en);
          if (bestId != null && bestId != devId) break;
        }

        // Drain all available loopback packets
        bool broken = false;
        int packets = 0;
        while (packets++ < 32) {
          hr = cap.GetNextPacketSize(out uint packetFrames);
          if (hr == AUDCLNT_E_DEVICE_INVALIDATED || hr < 0) {
            if (hr != AUDCLNT_E_DEVICE_INVALIDATED) Out.Log($"vis GetNextPacketSize hr=0x{hr:X8}");
            broken = true; break;
          }
          if (packetFrames == 0) break;

          hr = cap.GetBuffer(out IntPtr dataPtr, out uint frames, out uint flags, out _, out _);
          if (hr == AUDCLNT_E_DEVICE_INVALIDATED || hr < 0) {
            if (hr != AUDCLNT_E_DEVICE_INVALIDATED) Out.Log($"vis GetBuffer hr=0x{hr:X8}");
            broken = true; break;
          }
          if (frames == 0) { cap.ReleaseBuffer(0); break; }

          try {
            if (frames > 0) {
              if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || dataPtr == IntPtr.Zero) {
                totalSamples += (int)frames;
              } else {
                int count = (int)(frames * channels);
                if (isFloat) {
                  if (floatBuf.Length < count) floatBuf = new float[count];
                  Marshal.Copy(dataPtr, floatBuf, 0, count);
                  for (int f = 0; f < frames; f++) {
                    int idx = f * channels;
                    // Keep full stereo L/R energy on 7.1 virtual devices (e.g. SteelSeries Sonar) + include LFE/center
                    float mono = channels == 1 ? floatBuf[idx] : (floatBuf[idx] + floatBuf[idx + 1]) * 0.5f;
                    if (channels >= 4) mono += floatBuf[idx + 2] * 0.35f + floatBuf[idx + 3] * 0.7f;
                    for (int b = 0; b < 5; b++) {
                      float y = filters[b].Process(mono);
                      accSq[b] += y * y;
                    }
                  }
                } else {
                  if (shortBuf.Length < count) shortBuf = new short[count];
                  Marshal.Copy(dataPtr, shortBuf, 0, count);
                  for (int f = 0; f < frames; f++) {
                    int idx = f * channels;
                    float mono = channels == 1 ? shortBuf[idx] * (1f / 32768f) : (shortBuf[idx] + shortBuf[idx + 1]) * (0.5f / 32768f);
                    if (channels >= 4) mono += (shortBuf[idx + 2] * 0.35f + shortBuf[idx + 3] * 0.7f) * (1f / 32768f);
                    for (int b = 0; b < 5; b++) {
                      float y = filters[b].Process(mono);
                      accSq[b] += y * y;
                    }
                  }
                }
                totalSamples += (int)frames;
              }
            }
          } finally {
            cap.ReleaseBuffer(frames);
          }
        }
        if (broken) break;

        // Emit at ~30fps (every ~33ms)
        if (now - lastEmit < 32) continue;
        lastEmit = now;

        float maxVal = 0f;
        int n = Math.Max(1, totalSamples);
        for (int b = 0; b < 5; b++) {
          float rms = MathF.Sqrt(accSq[b] / n);
          accSq[b] = 0f;
          // Auto-gain normalization: fast rise on loud hits, gentle decay so both quiet & loud tracks hit crisply
          if (rms > agc[b]) agc[b] = agc[b] * 0.62f + rms * 0.38f;
          else agc[b] = Math.Max(0.0025f, agc[b] * 0.99f);

          float norm = rms <= 0.00025f ? 0f : Math.Clamp(rms / Math.Max(0.0025f, agc[b] * 1.05f), 0f, 1f);
          norm = MathF.Pow(norm, 1.15f);
          float alpha = norm > smooth[b] ? 0.72f : 0.25f;
          smooth[b] += (norm - smooth[b]) * alpha;
          if (smooth[b] < 0.015f) smooth[b] = 0f;
          if (smooth[b] > maxVal) maxVal = smooth[b];
        }
        totalSamples = 0;

        // Dedicated bass punch metric (weighted sub-bass + kick + punch-bass + transient onset)
        float rawBass = smooth[2] * 0.44f + smooth[1] * 0.36f + smooth[3] * 0.20f;
        bassAvg = bassAvg * 0.94f + rawBass * 0.06f;
        float transient = Math.Max(0f, rawBass - bassAvg) * 1.45f;
        float targetBass = Math.Clamp(rawBass * 0.78f + transient, 0f, 1f);
        bassEnv += (targetBass - bassEnv) * (targetBass > bassEnv ? 0.72f : 0.24f);
        bassSmooth = bassEnv < 0.015f ? 0f : bassEnv;

        if (maxVal > 0f || bassSmooth > 0f) {
          lastSignalAt = now;
          sentIdleZero = false;
        } else {
          if (sentIdleZero) continue;
          sentIdleZero = true;
        }

        Out.Send(new {
          type = "vis",
          bass = Math.Round(bassSmooth, 3),
          b = new[] {
            Math.Round(smooth[0], 3),
            Math.Round(smooth[1], 3),
            Math.Round(smooth[2], 3),
            Math.Round(smooth[3], 3),
            Math.Round(smooth[4], 3),
          },
        });
      }
    } finally {
      if (started && client != null) try { client.Stop(); } catch { }
      if (fmtPtr != IntPtr.Zero) Marshal.FreeCoTaskMem(fmtPtr);
      Release(cap);
      Release(client);
      Release(dev);
    }
  }
}

// ---------- WASAPI COM ----------
[ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioClient {
  [PreserveSig] int Initialize(int shareMode, uint streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr audioSessionGuid);
  [PreserveSig] int GetBufferSize(out uint pNumBufferFrames);
  [PreserveSig] int GetStreamLatency(out long phnsLatency);
  [PreserveSig] int GetCurrentPadding(out uint pNumPaddingFrames);
  [PreserveSig] int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
  [PreserveSig] int GetMixFormat(out IntPtr ppDeviceFormat);
  [PreserveSig] int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
  [PreserveSig] int Start();
  [PreserveSig] int Stop();
  [PreserveSig] int Reset();
  [PreserveSig] int SetEventHandle(IntPtr eventHandle);
  [PreserveSig] int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
}

[ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioCaptureClient {
  [PreserveSig] int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
  [PreserveSig] int ReleaseBuffer(uint numFramesRead);
  [PreserveSig] int GetNextPacketSize(out uint pNumFramesInNextPacket);
}

[ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioMeterInformation {
  [PreserveSig] int GetPeakValue(out float pfPeak);
  [PreserveSig] int GetMeteringChannelCount(out uint pnChannelCount);
  [PreserveSig] int GetChannelsPeakValues(uint u32ChannelCount, IntPtr afPeakValues);
  [PreserveSig] int QueryHardwareSupport(out uint pdwHardwareSupportMask);
}

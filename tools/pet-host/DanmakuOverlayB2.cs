// DanmakuOverlayB2.cs -- Plan B2 danmaku renderer.
//
// Architecture (validated by tools/pet-host/probe/DcompProbe.cs, stage 0):
//   Win32 window (WS_EX_LAYERED | WS_EX_TRANSPARENT | TOOLWINDOW | NOACTIVATE | TOPMOST)
//     -> D3D11 device
//     -> DXGI composition swap chain (B8G8R8A8, premultiplied alpha)
//     -> DirectComposition target/visual (content = swap chain)
//     -> Direct2D device context (draws text bitmaps + effect particles)
//     -> Present(1, 0)
//
// Text is pre-rendered ONCE per danmaku into a 32bpp premultiplied GDI+ bitmap
// (4-way black shadow + main colored text), then every frame is just DrawBitmap
// - this avoids both the WPF layout/animation pipeline (the old stutter) and the
// GDI+ font alpha bug (we never draw GDI+ text directly into a layered window).
//
// The window is WS_EX_LAYERED + WS_EX_TRANSPARENT: Microsoft documents that a
// layered window with WS_EX_TRANSPARENT passes ALL mouse messages to the windows
// underneath -> identical to the pet being closed, which is exactly the goal.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Threading;
using SharpDX;
using SharpDX.Direct2D1;
using SharpDX.Direct3D;
using SharpDX.Direct3D11;
using SharpDX.DXGI;
using SharpDX.DirectComposition;
using SharpDX.Mathematics.Interop;
using D2D = SharpDX.Direct2D1;
using D3D = SharpDX.Direct3D11;
using DXGI = SharpDX.DXGI;
using DComp = SharpDX.DirectComposition;

public static class DanmakuOverlayB2
{
    // master switch: set false to fall back to the old WPF renderer
    public static bool Enabled = true;
    /// <summary>Last init error (shown by PetHost's trace log).</summary>
    public static string LastError = "";
    /// <summary>Optional logger wired by PetHost (trace.txt).</summary>
    public static Action<string> Logger;
    /// <summary>Debug: draw a red box to prove the DComp window is visible.</summary>
    public static bool DebugBox = false;

    // ---------- Win32 ----------
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WNDCLASSEX
    {
        public uint cbSize;
        public uint style;
        public IntPtr lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string lpszMenuName;
        public string lpszClassName;
        public IntPtr hIconSm;
    }

    delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    static WndProcDelegate _wndProc;

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern ushort RegisterClassEx(ref WNDCLASSEX wc);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateWindowEx(int exStyle, string className, string windowName,
        int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    [DllImport("user32.dll")]
    static extern IntPtr DefWindowProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern bool DestroyWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")]
    static extern bool SetLayeredWindowAttributes(IntPtr hWnd, uint colorKey, byte alpha, uint flags);
    [DllImport("user32.dll")]
    static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();
    [DllImport("winmm.dll")]
    static extern uint timeBeginPeriod(uint ms);

    const int WS_EX_LAYERED = 0x00080000;
    const int WS_EX_TRANSPARENT = 0x00000020;
    const int WS_EX_TOOLWINDOW = 0x00000080;
    const int WS_EX_NOACTIVATE = 0x08000000;
    const int WS_EX_TOPMOST = 0x00000008;
    const int WS_POPUP = unchecked((int)0x80000000);
    const int SW_SHOW = 5;
    const int SW_HIDE = 0;
    const uint LWA_ALPHA = 0x2;
    const uint SWP_NOSIZE = 0x0001, SWP_NOMOVE = 0x0002, SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010;

    // ---------- state ----------
    static IntPtr _hwnd = IntPtr.Zero;
    static int _screenW = 1920, _screenH = 1080;
    static double _pxPerDip = 1.0;
    static D3D.Device _device;
    static DXGI.SwapChain1 _swapChain;
    static DComp.Device _dcomp;
    static DComp.Target _dcompTarget;
    static DComp.Visual _dcompVisual;
    static D2D.Factory1 _d2dFactory;
    static D2D.Device _d2dDevice;
    static D2D.DeviceContext _d2dContext;
    static D2D.Bitmap1 _targetBitmap;
    static D2D.SolidColorBrush _whiteBrush;
    static Stopwatch _clock;
    static bool _ready;

    static readonly List<B2Item> _items = new List<B2Item>();
    static readonly List<B2Effect> _effects = new List<B2Effect>();
    static readonly Dictionary<int, System.Drawing.Font> _fontCache = new Dictionary<int, System.Drawing.Font>();
    static readonly Dictionary<uint, D2D.SolidColorBrush> _brushCache = new Dictionary<uint, D2D.SolidColorBrush>();
    static readonly Random _rng = new Random();

    /* 🔴 2026-11-15 主人「流动卡顿」根治：渲染挪到**独立线程**。
     *   旧泵是 WPF DispatcherTimer(16ms)，跟桌宠动画/WebView 回调挤同一个 UI 线程，
     *   tick 一抖位置就顿一下；而且 Present(1) 等 vblank 的时机跟 tick 无关 ⇒ 节奏乱。
     *   现在：UI 线程只往 ConcurrentQueue 塞任务（Add/Effect/Clear 全部瞬时返回），
     *   渲染线程循环「取任务 → 画一帧 → Present(1)」，Present 自己锁 vblank ⇒ 稳定 60fps。
     *   D2D 单线程工厂 ⇒ 所有 D3D/D2D/DComp 对象只许渲染线程碰，天然无锁。 */
    class B2Job
    {
        public int Kind;            // 1=add 2=effect 3=clear 4=clear-kind
        public string Text, ColorHex, Form, Density;
        public string ItemKind;     // movie / game / say / ...（按来源清屏用）
        public double FontSize, DurationMs, HoldMs, Intensity;
        public double MaxWidth;     // DIP：屏幕适配后的最大文字宽度（0 = 不限）
        public int Slot;
    }
    static readonly ConcurrentQueue<B2Job> _jobs = new ConcurrentQueue<B2Job>();
    static volatile bool _running;
    static Thread _renderThread;
    static bool _lastFrameEmpty;

    /* 🔴 2026-11-15 重叠根治：轨道几何**固定**，不再按每条弹幕自己的字高算。
     *   旧 LaneY 用 textH*1.35 当行高 ⇒ 大字号弹幕行高变大 ⇒ laneCount 变小 ⇒
     *   slot%laneCount 回绕到别的槽 ⇒ 两条弹幕画在同一行上（主人看到的叠字）。
     *   现在行高 = 屏高/laneCount（PetHost 用同一个 DanmakuLaneCount() 算出，
     *   经 SetLaneCount 传进来，两边永远一致）。 */
    static int _laneCount = 12;

    class B2Item
    {
        public D2D.Bitmap Bitmap;
        public float W, H;
        public string Form;
        public string ItemKind;     // movie / game / say / ...
        public double StartMs;
        public double DurationMs;
        public double HoldMs;
        public int Slot;
        public float PopX, PopY;
        public float LastX, LastY, LastOpacity;
    }

    class B2Particle
    {
        public float X, Y, VX, VY, Size, Alpha;
        public uint Color;
    }

    class B2Effect
    {
        public string Type;
        public double StartMs;
        public double DurationMs;
        public List<B2Particle> Particles = new List<B2Particle>();
    }

    // ---------- public API ----------

    /// <summary>Create the overlay window and all graphics resources. Call on the UI thread.</summary>
    public static void Init(int width, int height, double pxPerDip)
    {
        if (_hwnd != IntPtr.Zero) { EnsureTopmost(); return; }
        if (!Enabled) return;
        try { SetProcessDPIAware(); } catch { }
        try { timeBeginPeriod(1); } catch { }

        _pxPerDip = pxPerDip > 0.1 ? pxPerDip : 1.0;
        _screenW = Math.Max(320, width);
        _screenH = Math.Max(240, height);
        if (Logger != null) Logger("init " + _screenW + "x" + _screenH + " pxPerDip=" + _pxPerDip.ToString("0.00"));

        _wndProc = WndProc;
        var wc = new WNDCLASSEX();
        wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
        wc.lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_wndProc);
        wc.hInstance = GetModuleHandle(null);
        wc.lpszClassName = "DanmakuOverlayB2Wnd";
        ushort atom = RegisterClassEx(ref wc);
        if (atom == 0) { LastError = "RegisterClassEx err=" + Marshal.GetLastWin32Error(); return; }

        int exStyle = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST;
        _hwnd = CreateWindowEx(exStyle, "DanmakuOverlayB2Wnd", "DanmakuOverlayB2", WS_POPUP,
            0, 0, _screenW, _screenH, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero);
        if (_hwnd == IntPtr.Zero) { LastError = "CreateWindowEx err=" + Marshal.GetLastWin32Error(); return; }
        SetLayeredWindowAttributes(_hwnd, 0, 255, LWA_ALPHA);
        ShowWindow(_hwnd, SW_SHOW);

        try
        {
            _device = new D3D.Device(DriverType.Hardware, D3D.DeviceCreationFlags.BgraSupport);
            using (var dxgiDevice = _device.QueryInterface<DXGI.Device>())
            using (var factory = dxgiDevice.Adapter.GetParent<DXGI.Factory2>())
            {
                var desc = new SwapChainDescription1();
                desc.Width = _screenW;
                desc.Height = _screenH;
                desc.Format = DXGI.Format.B8G8R8A8_UNorm;
                desc.SampleDescription = new SampleDescription(1, 0);
                desc.Usage = DXGI.Usage.RenderTargetOutput;
                desc.BufferCount = 2;
                desc.SwapEffect = DXGI.SwapEffect.FlipSequential;
                desc.AlphaMode = DXGI.AlphaMode.Premultiplied;
                _swapChain = new DXGI.SwapChain1(factory, _device, ref desc);

                _dcomp = new DComp.Device(dxgiDevice);
                _dcompTarget = DComp.Target.FromHwnd(_dcomp, _hwnd, true);
                _dcompVisual = new DComp.Visual(_dcomp);
                _dcompVisual.Content = _swapChain;
                _dcompTarget.Root = _dcompVisual;
                _dcomp.Commit();

                _d2dFactory = new D2D.Factory1();
                _d2dDevice = new D2D.Device(_d2dFactory, dxgiDevice);
                _d2dContext = new D2D.DeviceContext(_d2dDevice, D2D.DeviceContextOptions.None);
                using (var surface = _swapChain.GetBackBuffer<DXGI.Surface>(0))
                {
                    _targetBitmap = new D2D.Bitmap1(_d2dContext, surface, new D2D.BitmapProperties1(
                        new D2D.PixelFormat(DXGI.Format.B8G8R8A8_UNorm, D2D.AlphaMode.Premultiplied),
                        96, 96, D2D.BitmapOptions.Target | D2D.BitmapOptions.CannotDraw));
                }
                _d2dContext.Target = _targetBitmap;
                _whiteBrush = new D2D.SolidColorBrush(_d2dContext, new RawColor4(1, 1, 1, 1));
                _clock = Stopwatch.StartNew();
                _ready = true;
            }
        }
        catch (Exception ex)
        {
            _ready = false;
            LastError = "init EXC: " + ex.Message;
        }
    }

    /// <summary>屏幕/DPI/任务栏变化时更新覆盖层尺寸（不重建窗口，只 resize swap chain）。
    /// 线程安全：调用方是 UI 线程；渲染线程只读 _screenW/_screenH。</summary>
    public static void UpdateScreen(int width, int height, double pxPerDip)
    {
        int w = Math.Max(320, width);
        int h = Math.Max(240, height);
        double k = pxPerDip > 0.1 ? pxPerDip : 1.0;
        bool changed = w != _screenW || h != _screenH || Math.Abs(k - _pxPerDip) > 0.01;
        _pxPerDip = k;
        _screenW = w;
        _screenH = h;
        if (!changed) return;
        if (_hwnd != IntPtr.Zero)
        {
            try { SetWindowPos(_hwnd, IntPtr.Zero, 0, 0, w, h, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE); } catch { }
        }
        if (!_ready || _swapChain == null || _d2dContext == null) return;
        try
        {
            _ready = false;
            try { _d2dContext.Target = null; } catch { }
            SafeDispose(ref _targetBitmap);
            _swapChain.ResizeBuffers(2, w, h, DXGI.Format.B8G8R8A8_UNorm, SwapChainFlags.None);
            using (var surface = _swapChain.GetBackBuffer<DXGI.Surface>(0))
            {
                _targetBitmap = new D2D.Bitmap1(_d2dContext, surface, new D2D.BitmapProperties1(
                    new D2D.PixelFormat(DXGI.Format.B8G8R8A8_UNorm, D2D.AlphaMode.Premultiplied),
                    96, 96, D2D.BitmapOptions.Target | D2D.BitmapOptions.CannotDraw));
            }
            _d2dContext.Target = _targetBitmap;
            _ready = true;
            if (Logger != null) Logger("screen updated " + w + "x" + h + " pxPerDip=" + k.ToString("0.00"));
        }
        catch (Exception ex)
        {
            _ready = true;
            LastError = "UpdateScreen EXC: " + ex.Message;
            if (Logger != null) Logger("UpdateScreen EXC: " + ex.Message);
        }
    }

    public static void Shutdown()
    {
        try { StopRenderLoop(); } catch { }
        try { Clear(); } catch { }
        ProcessClear();   // drain synchronously: the render thread may be gone
        try { if (_dcomp != null) { if (_dcompTarget != null) _dcompTarget.Root = null; _dcomp.Commit(); } } catch { }
        SafeDispose(ref _whiteBrush);
        SafeDispose(ref _targetBitmap);
        SafeDispose(ref _d2dContext);
        SafeDispose(ref _d2dDevice);
        SafeDispose(ref _d2dFactory);
        SafeDispose(ref _dcompVisual);
        SafeDispose(ref _dcompTarget);
        SafeDispose(ref _dcomp);
        SafeDispose(ref _swapChain);
        SafeDispose(ref _device);
        if (_hwnd != IntPtr.Zero) { try { DestroyWindow(_hwnd); } catch { } _hwnd = IntPtr.Zero; }
        _ready = false;
    }

    public static void Show()
    {
        if (_hwnd == IntPtr.Zero) return;
        ShowWindow(_hwnd, SW_SHOW);
        EnsureTopmost();
    }

    public static void Hide()
    {
        if (_hwnd == IntPtr.Zero) return;
        ShowWindow(_hwnd, SW_HIDE);
    }

    public static void EnsureTopmost()
    {
        if (_hwnd == IntPtr.Zero) return;
        try { SetWindowPos(_hwnd, (IntPtr)(-1), 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE); } catch { }
    }

    /// <summary>Override the lane count (PetHost owns the geometry; both sides
    /// must agree or slots land on different rows). Call any time; read by the
    /// render thread on the next frame.</summary>
    public static void SetLaneCount(int n)
    {
        if (n >= 4 && n <= 48) _laneCount = n;
    }

    /// <summary>Start the dedicated render thread (vblank-paced). Idempotent.</summary>
    public static void StartRenderLoop()
    {
        if (!_ready || _running) return;
        _running = true;
        _lastFrameEmpty = false;
        var t = new Thread(RenderLoopProc);
        t.IsBackground = true;
        t.Name = "DanmakuB2Render";
        _renderThread = t;
        t.Start();
        if (Logger != null) Logger("render thread started");
    }

    /// <summary>Stop the render thread (overlay hidden). Idempotent, waits briefly.</summary>
    public static void StopRenderLoop()
    {
        if (!_running) return;
        _running = false;
        try { if (_renderThread != null) _renderThread.Join(800); } catch { }
        _renderThread = null;
        if (Logger != null) Logger("render thread stopped");
    }

    /// <summary>True while the dedicated render thread is running.</summary>
    public static bool RenderThreadAlive
    {
        get { return _running && _renderThread != null && _renderThread.IsAlive; }
    }

    static void RenderLoopProc()
    {
        while (_running)
        {
            try
            {
                Render();
                /* Empty frame => nothing to show; skip Present (saves GPU while
                   danmaku is sparse) but wake often enough to stay responsive. */
                if (_lastFrameEmpty && _jobs.Count == 0) Thread.Sleep(8);
            }
            catch (Exception ex)
            {
                LastError = "loop EXC: " + ex.Message;
                if (Logger != null) Logger("loop EXC: " + ex.Message);
                try { Thread.Sleep(50); } catch { }
            }
        }
    }

    /// <summary>Add one danmaku line. form = scroll|top|bottom|pop.
    /// Thread-safe: the pixel work happens on the render thread.</summary>
    public static void Add(string text, string colorHex, double fontSize, double durationMs,
        string form, double holdMs, int slot, string density, double maxWidth = 0, string itemKind = "")
    {
        if (!_ready)
        {
            if (Logger != null) Logger("add skipped (not ready): " + text);
            return;
        }
        _jobs.Enqueue(new B2Job
        {
            Kind = 1,
            Text = text,
            ColorHex = colorHex,
            FontSize = fontSize,
            DurationMs = durationMs,
            Form = form,
            HoldMs = holdMs,
            Slot = slot,
            Density = density,
            MaxWidth = maxWidth,
            ItemKind = itemKind,
        });
        /* 极端积压时丢最旧的任务，不无限吃内存（跟页面队列同一个规矩）。 */
        while (_jobs.Count > 800)
        {
            B2Job drop;
            _jobs.TryDequeue(out drop);
        }
    }

    /// <summary>Add a light effect layer (shield/ocean/blood/climb/sand). Thread-safe.</summary>
    public static void AddEffect(string type, double intensity, double durationMs)
    {
        if (!_ready) return;
        _jobs.Enqueue(new B2Job { Kind = 2, Text = type, Intensity = intensity, DurationMs = durationMs });
    }

    /// <summary>Drop every item and effect. Thread-safe (ordered in the job queue).</summary>
    public static void Clear()
    {
        if (_hwnd == IntPtr.Zero) return;
        _jobs.Enqueue(new B2Job { Kind = 3 });
    }

    /// <summary>只清指定来源（movie/game/say/...）的弹幕，不动其它来源。Thread-safe.</summary>
    public static void ClearKind(string kind)
    {
        if (_hwnd == IntPtr.Zero) return;
        if (string.IsNullOrEmpty(kind)) { Clear(); return; }
        _jobs.Enqueue(new B2Job { Kind = 4, ItemKind = kind });
    }

    /// <summary>Run the queued host jobs. Called from the render thread right before a frame.</summary>
    static void DrainJobs()
    {
        B2Job j;
        while (_jobs.TryDequeue(out j))
        {
            if (j.Kind == 3) { ProcessClear(); continue; }
            if (j.Kind == 4) { ProcessClearKind(j.ItemKind); continue; }
            if (j.Kind == 2) { ProcessEffect(j); continue; }
            if (j.Kind == 1) ProcessAdd(j);
        }
    }

    static void ProcessClear()
    {
        for (int i = 0; i < _items.Count; i++) DisposeItem(_items[i]);
        _items.Clear();
        _effects.Clear();
    }

    static void ProcessClearKind(string kind)
    {
        if (string.IsNullOrEmpty(kind)) { ProcessClear(); return; }
        for (int i = _items.Count - 1; i >= 0; i--)
        {
            var it = _items[i];
            if (it == null) { _items.RemoveAt(i); continue; }
            if (!string.Equals(it.ItemKind, kind, StringComparison.OrdinalIgnoreCase)) continue;
            DisposeItem(it);
            _items.RemoveAt(i);
        }
        /* 电影特效目前都挂在同一层；清电影时一并收掉，避免旧片特效残留。
         * 其它来源不清。 */
        if (string.Equals(kind, "movie", StringComparison.OrdinalIgnoreCase)) _effects.Clear();
    }

    static void ProcessAdd(B2Job j)
    {
        try
        {
            int w, h;
            var bmp = MakeTextBitmap(j.Text, j.ColorHex, j.FontSize, j.MaxWidth, out w, out h);
            var it = new B2Item();
            it.Bitmap = bmp;
            it.W = w;
            it.H = h;
            it.Form = string.IsNullOrEmpty(j.Form) ? "scroll" : j.Form;
            it.ItemKind = j.ItemKind ?? "";
            it.StartMs = _clock.Elapsed.TotalMilliseconds;
            it.DurationMs = Math.Max(1000, j.DurationMs);
            it.HoldMs = j.HoldMs > 0 ? j.HoldMs : Math.Max(600, j.DurationMs);
            it.Slot = j.Slot;
            if (it.Form == "pop")
            {
                int col = it.Slot % 6;
                int row = (it.Slot / 6) % 4;
                float cellW = _screenW / 6f;
                float cellH = (_screenH * 0.72f) / 4f;
                it.PopX = cellW * (col + 0.5f) + (float)(_rng.NextDouble() - 0.5) * cellW * 0.35f;
                it.PopY = _screenH * 0.12f + cellH * (row + 0.5f) + (float)(_rng.NextDouble() - 0.5) * cellH * 0.3f;
            }
            _items.Add(it);
            if (Logger != null) Logger("add ok: " + j.Text + " " + w + "x" + h + " items=" + _items.Count);
            if (_items.Count > 200)
            {
                var old = _items[0];
                _items.RemoveAt(0);
                DisposeItem(old);
            }
        }
        catch (Exception ex)
        {
            if (Logger != null) Logger("add EXC: " + ex.Message);
        }
    }

    static void ProcessEffect(B2Job j)
    {
        try
        {
            var fx = new B2Effect();
            fx.Type = string.IsNullOrEmpty(j.Text) ? "shield" : j.Text.Trim().ToLowerInvariant();
            fx.StartMs = _clock.Elapsed.TotalMilliseconds;
            fx.DurationMs = Math.Max(500, j.DurationMs);
            int count = Math.Max(20, Math.Min(120, (int)(40 + j.Intensity * 80)));
            for (int i = 0; i < count; i++)
            {
                var p = new B2Particle();
                switch (fx.Type)
                {
                    case "ocean":
                        p.X = _rng.Next(_screenW); p.Y = _screenH + _rng.Next(300);
                        p.VY = -30f - _rng.Next(70); p.Size = 2f + _rng.Next(7); p.Color = 0x3399FF;
                        break;
                    case "blood":
                        p.X = _rng.Next(_screenW); p.Y = -_rng.Next(300);
                        p.VY = 40f + _rng.Next(90); p.Size = 2f + _rng.Next(6); p.Color = 0xCC2222;
                        break;
                    case "climb":
                        p.X = _rng.Next(_screenW); p.Y = _screenH + _rng.Next(150);
                        p.VY = -50f - _rng.Next(80); p.Size = 2f + _rng.Next(6); p.Color = 0x33CC66;
                        break;
                    case "sand":
                        p.X = -_rng.Next(300); p.Y = _rng.Next(_screenH);
                        p.VX = 60f + _rng.Next(110); p.Size = 1f + _rng.Next(5); p.Color = 0xDDCC55;
                        break;
                    default: // shield
                        p.X = _rng.Next(_screenW); p.Y = _rng.Next(_screenH);
                        p.VX = (float)(_rng.NextDouble() - 0.5) * 30f;
                        p.VY = (float)(_rng.NextDouble() - 0.5) * 30f;
                        p.Size = 1f + _rng.Next(4); p.Color = 0x66CCFF;
                        break;
                }
                p.Alpha = 1f;
                fx.Particles.Add(p);
            }
            _effects.Add(fx);
        }
        catch { }
    }

    /// <summary>Render one frame: drain queued host jobs, then draw.
    /// Called by the dedicated render thread (vblank-paced via Present(1));
    /// also safe to call manually (fallback pump) when the thread is dead.</summary>
    public static void Render()
    {
        if (!_ready || _d2dContext == null) return;
        try
        {
            DrainJobs();
            double now = _clock.Elapsed.TotalMilliseconds;
            double dt = 1.0 / 60.0;
            bool anyPixel = DebugBox || _items.Count > 0 || _effects.Count > 0;
            if (!anyPixel && _lastFrameEmpty) return;   // nothing changed since the last cleared frame
            _lastFrameEmpty = !anyPixel;
            _d2dContext.BeginDraw();
            _d2dContext.Clear(new RawColor4(0, 0, 0, 0));
            if (DebugBox)
            {
                var rb = BrushOf(0xFF0000);
                if (rb != null) _d2dContext.FillRectangle(new RawRectangleF(1000, 100, 1300, 300), rb);
            }

            for (int i = _items.Count - 1; i >= 0; i--)
            {
                var it = _items[i];
                double elapsed = now - it.StartMs;
                float x = 0, y = 0, opacity = 1f, scale = 1f;
                bool dead = false;

                if (it.Form == "scroll")
                {
                    double progress = elapsed / it.DurationMs;
                    if (progress >= 1.0) { dead = true; }
                    else
                    {
                        x = (float)(_screenW - progress * (_screenW + it.W + 80));
                        y = LaneY(it.Slot, it.H);
                    }
                }
                else if (it.Form == "top" || it.Form == "bottom")
                {
                    if (elapsed >= it.HoldMs) dead = true;
                    else
                    {
                        x = Math.Max(8f, (_screenW - it.W) / 2f);
                        y = (it.Form == "top")
                            ? _screenH * (0.08f + it.Slot * 0.09f)
                            : _screenH * (0.66f + it.Slot * 0.08f);
                        y = Math.Max(8f, Math.Min(_screenH - it.H - 8f, y));
                        opacity = FadeOpacity(elapsed, it.HoldMs);
                    }
                }
                else // pop
                {
                    if (elapsed >= it.HoldMs) dead = true;
                    else
                    {
                        x = Math.Max(8f, Math.Min(_screenW - it.W - 8f, it.PopX - it.W / 2f));
                        y = Math.Max(8f, Math.Min(_screenH - it.H - 8f, it.PopY - it.H / 2f));
                        opacity = FadeOpacity(elapsed, it.HoldMs);
                        scale = PopScale(elapsed, it.HoldMs);
                    }
                }

                if (dead) { _items.RemoveAt(i); DisposeItem(it); continue; }
                if (opacity <= 0.01f) continue;

                it.LastX = x; it.LastY = y; it.LastOpacity = opacity;
                var dest = new RawRectangleF(x, y, x + it.W * scale, y + it.H * scale);
                _d2dContext.DrawBitmap(it.Bitmap, dest, opacity, D2D.BitmapInterpolationMode.Linear);
            }

            // effects
            for (int i = _effects.Count - 1; i >= 0; i--)
            {
                var fx = _effects[i];
                double elapsed = now - fx.StartMs;
                if (elapsed >= fx.DurationMs) { _effects.RemoveAt(i); continue; }
                double t = elapsed / fx.DurationMs;
                for (int j = 0; j < fx.Particles.Count; j++)
                {
                    var p = fx.Particles[j];
                    p.X += p.VX * (float)dt;
                    p.Y += p.VY * (float)dt;
                    p.Alpha = (float)(1.0 - t);
                    var brush = BrushOf(p.Color);
                    if (brush != null)
                        _d2dContext.FillEllipse(new D2D.Ellipse(new RawVector2(p.X, p.Y), p.Size, p.Size), brush);
                }
                if (fx.Type == "shield")
                {
                    var pen = BrushOf(0x66CCFF);
                    if (pen != null)
                    {
                        float a = (float)(1.0 - t);
                        _d2dContext.DrawRectangle(new RawRectangleF(2, 2, _screenW - 3, _screenH - 3), pen, 3f);
                    }
                }
            }

            _d2dContext.EndDraw();
            _swapChain.Present(1, PresentFlags.None);
            _renderFrames++;
            if (_renderFrames % 180 == 0 && Logger != null)
                Logger("render frames=" + _renderFrames + " items=" + _items.Count);
        }
        catch (Exception ex)
        {
            LastError = "render EXC: " + ex.Message;
            if (Logger != null && _renderFrames % 60 == 0) Logger("render EXC: " + ex.Message);
        }
    }

    public static bool IsReady { get { return _ready; } }
    public static int ItemCount { get { return _items.Count; } }
    static int _renderFrames = 0;

    // ---------- text bitmap ----------

    static System.Drawing.Font GetFont(int px)
    {
        System.Drawing.Font f;
        if (_fontCache.TryGetValue(px, out f)) return f;
        try { f = new System.Drawing.Font("Microsoft YaHei UI", px, System.Drawing.FontStyle.Bold, System.Drawing.GraphicsUnit.Pixel); }
        catch { f = new System.Drawing.Font("Microsoft YaHei", px, System.Drawing.FontStyle.Bold, System.Drawing.GraphicsUnit.Pixel); }
        _fontCache[px] = f;
        return f;
    }

    static System.Drawing.Color ParseColor(string hex)
    {
        try
        {
            if (!string.IsNullOrEmpty(hex))
            {
                string s = hex.Trim().TrimStart('#');
                if (s.Length == 6) return System.Drawing.Color.FromArgb(255,
                    Convert.ToInt32(s.Substring(0, 2), 16),
                    Convert.ToInt32(s.Substring(2, 2), 16),
                    Convert.ToInt32(s.Substring(4, 2), 16));
            }
        }
        catch { }
        return System.Drawing.Color.White;
    }

    /// <summary>Bilibili-style palette: mostly white, a hint of the original color.</summary>
    static System.Drawing.Color Soften(System.Drawing.Color c, double whiteRatio)
    {
        int wr = (int)Math.Round(255 * whiteRatio);
        int keep = 255 - wr;
        return System.Drawing.Color.FromArgb(255,
            wr + c.R * keep / 255,
            wr + c.G * keep / 255,
            wr + c.B * keep / 255);
    }

    const string B2_BREAK_CHARS = "，。！？；：、,.!?;:）》】」』）)]}～~ ";
    static string WrapForBitmap(string text, System.Drawing.Font font, float maxPx)
    {
        if (maxPx <= 0 || string.IsNullOrEmpty(text)) return text;
        try
        {
            var outLines = new List<string>();
            using (var measureBmp = new System.Drawing.Bitmap(1, 1))
            using (var mg = System.Drawing.Graphics.FromImage(measureBmp))
            {
                foreach (string rawLine in text.Replace("\r", "").Split('\n'))
                {
                    string line = "";
                    for (int i = 0; i < rawLine.Length; i++)
                    {
                        string next = line + rawLine[i];
                        if (line.Length == 0 || mg.MeasureString(next, font).Width <= maxPx)
                        {
                            line = next;
                            continue;
                        }
                        int at = -1;
                        for (int k = line.Length - 1; k >= 0; k--)
                        {
                            if (B2_BREAK_CHARS.IndexOf(line[k]) >= 0) { at = k; break; }
                        }
                        if (at >= 0)
                        {
                            string head = line.Substring(0, at + 1).Trim();
                            if (head.Length > 0) outLines.Add(head);
                            line = line.Substring(at + 1) + rawLine[i];
                        }
                        else
                        {
                            if (line.Trim().Length > 0) outLines.Add(line.Trim());
                            line = rawLine[i].ToString();
                        }
                        while (line.Length > 1 && mg.MeasureString(line, font).Width > maxPx)
                        {
                            int cut = line.Length - 1;
                            while (cut > 1 && mg.MeasureString(line.Substring(0, cut), font).Width > maxPx) cut--;
                            string head = line.Substring(0, cut).Trim();
                            if (head.Length > 0) outLines.Add(head);
                            line = line.Substring(cut);
                        }
                    }
                    if (line.Trim().Length > 0) outLines.Add(line.Trim());
                }
            }
            return string.Join("\n", outLines);
        }
        catch { return text; }
    }

    static D2D.Bitmap MakeTextBitmap(string text, string colorHex, double fontSize, double maxWidth, out int w, out int h)
    {
        /* fontSize is a WPF DIP value; GDI+ GraphicsUnit.Pixel is a PHYSICAL
           pixel, so multiply by the DPI scale (1.8 here).
           🔴 2026-11-15 主人「字体小」：之前多乘了个 0.70，比旧 WPF 渲染小 30%。
           现在严格 fs*pxPerDip = 跟旧渲染等大（≈ 屏高的 2.3%~2.8%，B 站全屏同比例）。 */
        int px = (int)Math.Round(Math.Max(10, Math.Min(80, fontSize)) * _pxPerDip);
        var font = GetFont(px);
        /* ⭐ 2026-11-23 屏幕适配：按真实屏幕宽度换行，长句不再画出屏幕。 */
        float maxPx = maxWidth > 0 ? (float)(maxWidth * _pxPerDip) : 0f;
        text = WrapForBitmap(text, font, maxPx);
        float tw = 40, th = px + 10;
        using (var measureBmp = new System.Drawing.Bitmap(1, 1))
        using (var mg = System.Drawing.Graphics.FromImage(measureBmp))
        {
            var size = mg.MeasureString(text, font);
            tw = size.Width;
            th = size.Height;
        }
        w = Math.Max(8, (int)Math.Ceiling(tw) + 10);
        h = Math.Max(8, (int)Math.Ceiling(th) + 8);

        using (var bmp = new System.Drawing.Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppPArgb))
        using (var g = System.Drawing.Graphics.FromImage(bmp))
        {
            g.TextRenderingHint = TextRenderingHint.AntiAlias;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(System.Drawing.Color.Transparent);
            /* 🔴 2026-11-15 主人「只有一个颜色」：恢复调用方的颜色（页面调色板/情绪色），
               描边照旧黑 —— B 站的彩色弹幕也是「彩字 + 黑边」。没传颜色才用白。 */
            var col = ParseColor(colorHex);
            /* 描边宽度随字号：B 站约 字号/22，钳在 1.2~2.4px。
               8 方向描边（4 正 + 4 斜），比 4 方向不留斜角缺口。 */
            float s = (float)Math.Max(1.2, Math.Min(2.4, px / 22.0));
            float d = s * 0.7071f;
            /* ⭐ 2026-11-25：多行文字不能再用 point 版 DrawString（默认左对齐）。
               整块 bitmap 在屏幕上是居中的，但 bitmap 内部每一行也要按最长行居中，
               否则第二行比第一行短时会贴左边，看起来就是「第二行没居中」。 */
            float textW = (float)Math.Ceiling(tw);
            float textH = (float)Math.Ceiling(th);
            using (var center = new StringFormat())
            {
                center.Alignment = StringAlignment.Center;
                center.LineAlignment = StringAlignment.Near;
                center.FormatFlags = StringFormatFlags.NoWrap;
                using (var shadow = new System.Drawing.SolidBrush(System.Drawing.Color.Black))
                {
                    g.DrawString(text, font, shadow, new System.Drawing.RectangleF(5 + s, 4, textW, textH), center);
                    g.DrawString(text, font, shadow, new System.Drawing.RectangleF(5 - s, 4, textW, textH), center);
                    g.DrawString(text, font, shadow, new System.Drawing.RectangleF(5, 4 + s, textW, textH), center);
                    g.DrawString(text, font, shadow, new System.Drawing.RectangleF(5, 4 - s, textW, textH), center);
                    g.DrawString(text, font, shadow, new System.Drawing.RectangleF(5 + d, 4 + d, textW, textH), center);
                    g.DrawString(text, font, shadow, new System.Drawing.RectangleF(5 - d, 4 + d, textW, textH), center);
                    g.DrawString(text, font, shadow, new System.Drawing.RectangleF(5 + d, 4 - d, textW, textH), center);
                    g.DrawString(text, font, shadow, new System.Drawing.RectangleF(5 - d, 4 - d, textW, textH), center);
                }
                using (var main = new System.Drawing.SolidBrush(col))
                {
                    g.DrawString(text, font, main, new System.Drawing.RectangleF(5, 4, textW, textH), center);
                }
            }

            var data = bmp.LockBits(new System.Drawing.Rectangle(0, 0, w, h),
                System.Drawing.Imaging.ImageLockMode.ReadOnly,
                System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
            try
            {
                var props = new D2D.BitmapProperties(
                    new D2D.PixelFormat(DXGI.Format.B8G8R8A8_UNorm, D2D.AlphaMode.Premultiplied), 96, 96);
                /* D2D1 Bitmap ctor copies the pixels into its own storage.
                   The Bitmap1 + DataStream path left the bitmap referencing
                   freed memory -> invisible text. */
                return new D2D.Bitmap(_d2dContext, new Size2(w, h),
                    new DataPointer(data.Scan0, data.Stride * h), data.Stride, props);
            }
            finally { bmp.UnlockBits(data); }
        }
    }

    // ---------- helpers ----------

    static float LaneY(int slot, float textH)
    {
        /* 🔴 2026-11-15 叠字根治：行高固定 = 屏高/laneCount（PetHost 单一来源，
           经 SetLaneCount 传入）。不再按每条弹幕自己的字高算行高 —— 那会让
           大字号弹幕把 laneCount 撑小、slot 回绕到别人的行上（叠字真因）。
           位图比行高一点点也没关系：超出的部分是透明边距，墨迹放得下。 */
        int lanes = Math.Max(1, _laneCount);
        if (slot >= lanes) slot = slot % lanes;
        if (slot < 0) slot = 0;
        float laneH = _screenH / (float)lanes;
        return slot * laneH + Math.Max(0, (laneH - textH) / 2f);
    }

    static float FadeOpacity(double elapsed, double holdMs)
    {
        double fadeIn = Math.Min(220, Math.Max(60, holdMs / 4.0));
        double fadeOutAt = Math.Max(fadeIn + 1, holdMs - 300);
        if (elapsed < fadeIn) return (float)(elapsed / fadeIn);
        if (elapsed < fadeOutAt) return 1f;
        if (elapsed < holdMs) return (float)(1.0 - (elapsed - fadeOutAt) / (holdMs - fadeOutAt));
        return 0f;
    }

    static float PopScale(double elapsed, double holdMs)
    {
        double inAt = Math.Min(220, Math.Max(60, holdMs / 4.0));
        double settleAt = Math.Min(380, Math.Max(inAt + 1, holdMs / 3.0));
        if (elapsed < inAt) return (float)(0.55 + (elapsed / inAt) * 0.53);
        if (elapsed < settleAt) return (float)(1.08 - ((elapsed - inAt) / (settleAt - inAt)) * 0.08);
        return 1f;
    }

    static D2D.SolidColorBrush BrushOf(uint rgb)
    {
        D2D.SolidColorBrush b;
        if (_brushCache.TryGetValue(rgb, out b)) return b;
        try
        {
            float r = ((rgb >> 16) & 0xFF) / 255f;
            float g = ((rgb >> 8) & 0xFF) / 255f;
            float bl = (rgb & 0xFF) / 255f;
            b = new D2D.SolidColorBrush(_d2dContext, new RawColor4(r, g, bl, 1f));
            _brushCache[rgb] = b;
            return b;
        }
        catch { return null; }
    }

    static void DisposeItem(B2Item it)
    {
        if (it == null) return;
        try { if (it.Bitmap != null) it.Bitmap.Dispose(); } catch { }
        it.Bitmap = null;
    }

    static void SafeDispose<T>(ref T obj) where T : class, IDisposable
    {
        try { if (obj != null) obj.Dispose(); } catch { }
        obj = null;
    }

    static IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        return DefWindowProc(hWnd, msg, wParam, lParam);
    }
}

/// <summary>
/// 弹幕屏幕适配公式的 C# 版本 —— 必须与 tools/pet-page/danmaku-fit.js 的
/// DEFAULTS / fontSizeFor / laneCountFor 保持一致。
/// 只做几何，不改弹幕形式/节奏/内容。
/// </summary>
public static class DanmakuFit
{
    public const double BaseFont = 25.0;
    public const double BaseW = 1280.0;
    public const double BaseH = 720.0;
    public const double MinFont = 16.0;
    public const double MaxFont = 34.0;
    public const int MinLanes = 6;
    public const int MaxLanes = 48;

    public static double FontSizeFor(double vw, double vh)
    {
        double w = Math.Max(1.0, vw);
        double h = Math.Max(1.0, vh);
        double scale = Math.Min(w / BaseW, h / BaseH);
        double size = Math.Round(BaseFont * Math.Sqrt(Math.Max(0.01, scale)));
        return Math.Max(MinFont, Math.Min(MaxFont, size));
    }

    public static int LaneCount(double availH, double fontSize)
    {
        double h = Math.Max(1.0, availH);
        double fs = fontSize > 0 ? fontSize : FontSizeFor(BaseW, h);
        double laneMinH = Math.Max(14.0, Math.Ceiling(fs * 1.35 + 4.0));
        int n = (int)Math.Floor(h / laneMinH);
        return Math.Max(MinLanes, Math.Min(MaxLanes, n));
    }

    public static double MaxTextWidth(double vw, double fontSize)
    {
        double lr = Math.Max(8.0, Math.Round(fontSize * 0.55));
        return Math.Max(16.0, Math.Round(Math.Max(1.0, vw) - lr * 2.0));
    }
}


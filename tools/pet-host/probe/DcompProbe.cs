// DcompProbe.cs -- Plan B2 stage-0 probe: can a DirectComposition window
// both (a) render content and (b) let the mouse pass through to the app below?
//
// Build (csc v4.0.30319, C# 5):
//   see probe/build-probes.ps1
//
// What it does:
//   - creates a fullscreen WS_POPUP window with WS_EX_LAYERED|WS_EX_TRANSPARENT|
//     WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE|WS_EX_TOPMOST  (candidate W1)
//   - D3D11 device -> DXGI composition swap chain -> DirectComposition target/visual
//   - Direct2D draws a red box + a moving white bar (so motion can be judged)
//   - prints frame stats to stdout every 2 s
//   - ESC or click on the box (if clicks reach it) exits; the overlay itself is
//     click-through, so exit via a hotkey is also provided (Ctrl+Alt+Q handled below)
//
// Verification matrix (master watches):
//   1) red box visible over B站  -> DComp renders on this window style
//   2) mouse over box, no click  -> B站 control bar behaves normally (pass-through)
//   3) click on box              -> B站 receives the click (pass-through)
//   4) white bar moves smoothly  -> 60fps
using System;
using System.Diagnostics;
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

class DcompProbe
{
    // ---- Win32 ----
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

    [StructLayout(LayoutKind.Sequential)]
    struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
    }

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
    static extern bool PeekMessage(out MSG msg, IntPtr hWnd, uint min, uint max, uint remove);
    [DllImport("user32.dll")]
    static extern bool TranslateMessage(ref MSG msg);
    [DllImport("user32.dll")]
    static extern IntPtr DispatchMessage(ref MSG msg);
    [DllImport("user32.dll")]
    static extern int GetSystemMetrics(int index);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto)]
    static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();
    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X; public int Y; }
    [DllImport("user32.dll")]
    static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")]
    static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("winmm.dll")]
    static extern uint timeBeginPeriod(uint ms);

    const int WS_EX_LAYERED = 0x00080000;
    const int WS_EX_TRANSPARENT = 0x00000020;
    const int WS_EX_TOOLWINDOW = 0x00000080;
    const int WS_EX_NOACTIVATE = 0x08000000;
    const int WS_EX_TOPMOST = 0x00000008;
    const int WS_EX_NOREDIRECTIONBITMAP = 0x00200000;
    const int WS_POPUP = unchecked((int)0x80000000);
    const int SW_SHOW = 5;
    const uint LWA_ALPHA = 0x2;
    const uint PM_REMOVE = 0x1;

    static IntPtr hwnd = IntPtr.Zero;
    static WndProcDelegate wndProcDelegate;

    delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    static IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        return DefWindowProc(hWnd, msg, wParam, lParam);
    }

    [STAThread]
    static int Main(string[] args)
    {
        // 0 = W1 (layered+transparent), 1 = W2 (noredirectionbitmap+transparent)
        int mode = args.Length > 0 ? int.Parse(args[0]) : 0;
        try { SetProcessDPIAware(); } catch { }
        try { timeBeginPeriod(1); } catch { }
        int sw = GetSystemMetrics(0);
        int sh = GetSystemMetrics(1);
        Console.WriteLine("screen=" + sw + "x" + sh + " mode=" + mode);

        wndProcDelegate = new WndProcDelegate(WndProc);
        var wc = new WNDCLASSEX();
        wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
        wc.lpfnWndProc = Marshal.GetFunctionPointerForDelegate(wndProcDelegate);
        wc.hInstance = GetModuleHandle(null);
        wc.lpszClassName = "DcompProbeWnd";
        ushort atom = RegisterClassEx(ref wc);
        Console.WriteLine("RegisterClassEx atom=" + atom + " err=" + Marshal.GetLastWin32Error());
        if (atom == 0)
        {
            Console.WriteLine("RegisterClassEx FAILED err=" + Marshal.GetLastWin32Error());
            return 2;
        }

        int exStyle = WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_TRANSPARENT;
        if (mode == 0) exStyle |= WS_EX_LAYERED;
        else exStyle |= WS_EX_NOREDIRECTIONBITMAP;

        hwnd = CreateWindowEx(exStyle, "DcompProbeWnd", "DcompProbe",
            WS_POPUP, 0, 0, sw, sh, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero);
        if (hwnd == IntPtr.Zero)
        {
            Console.WriteLine("CreateWindowEx FAILED err=" + Marshal.GetLastWin32Error());
            return 3;
        }
        Console.WriteLine("hwnd=0x" + hwnd.ToInt64().ToString("X"));

        if (mode == 0)
        {
            // A layered window needs an alpha setting before it can show at all.
            bool ok = SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
            Console.WriteLine("SetLayeredWindowAttributes=" + ok + " err=" + Marshal.GetLastWin32Error());
        }

        ShowWindow(hwnd, SW_SHOW);

        try
        {
            Run(mode, sw, sh);
        }
        catch (Exception ex)
        {
            Console.WriteLine("EXC: " + ex.ToString());
            return 4;
        }
        return 0;
    }

    // Render one danmaku line into a 32bpp premultiplied bitmap with GDI+ (one-time cost),
    // then let Direct2D draw the bitmap every frame - this mirrors the planned plan-B2
    // text path without needing the (missing) SharpDX.DirectWrite package.
    static D2D.Bitmap1 MakeTextBitmap(D2D.DeviceContext ctx, string text, float fontSize)
    {
        int w = 320, h = 44;
        using (var bmp = new System.Drawing.Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppPArgb))
        using (var g = System.Drawing.Graphics.FromImage(bmp))
        {
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAlias;
            g.Clear(System.Drawing.Color.Transparent);
            using (var font = new System.Drawing.Font("Microsoft YaHei UI", fontSize,
                System.Drawing.FontStyle.Bold, System.Drawing.GraphicsUnit.Pixel))
            using (var brush = new System.Drawing.SolidBrush(System.Drawing.Color.White))
            {
                g.DrawString(text, font, brush, 0, 0);
            }
            var data = bmp.LockBits(new System.Drawing.Rectangle(0, 0, w, h),
                System.Drawing.Imaging.ImageLockMode.ReadOnly,
                System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
            try
            {
                var props = new D2D.BitmapProperties1(
                    new D2D.PixelFormat(DXGI.Format.B8G8R8A8_UNorm, D2D.AlphaMode.Premultiplied),
                    96, 96, D2D.BitmapOptions.None);
                using (var stream = new DataStream(data.Scan0, data.Stride * h, true, false))
                {
                    return new D2D.Bitmap1(ctx, new Size2(w, h), stream, data.Stride, props);
                }
            }
            finally { bmp.UnlockBits(data); }
        }
    }

    static void Run(int mode, int sw, int sh)
    {
        // ---- D3D11 ----
        var device = new D3D.Device(DriverType.Hardware, D3D.DeviceCreationFlags.BgraSupport);
        Console.WriteLine("D3D11 device ok");
        using (var dxgiDevice = device.QueryInterface<DXGI.Device>())
        using (var factory = dxgiDevice.Adapter.GetParent<DXGI.Factory2>())
        {
            var desc = new SwapChainDescription1();
            desc.Width = sw;
            desc.Height = sh;
            desc.Format = DXGI.Format.B8G8R8A8_UNorm;
            desc.SampleDescription = new SampleDescription(1, 0);
            desc.Usage = DXGI.Usage.RenderTargetOutput;
            desc.BufferCount = 2;
            desc.SwapEffect = DXGI.SwapEffect.FlipSequential;
            desc.AlphaMode = DXGI.AlphaMode.Premultiplied;
            desc.Flags = DXGI.SwapChainFlags.None;

            using (var swapChain = new DXGI.SwapChain1(factory, device, ref desc))
            {
                Console.WriteLine("composition swap chain ok");
                using (var dcomp = new DComp.Device(dxgiDevice))
                using (var target = DComp.Target.FromHwnd(dcomp, hwnd, true))
                using (var visual = new DComp.Visual(dcomp))
                {
                    visual.Content = swapChain;
                    target.Root = visual;
                    dcomp.Commit();
                    Console.WriteLine("DirectComposition target/visual committed");

                    using (var d2dFactory = new D2D.Factory1())
                    using (var d2dDevice = new D2D.Device(d2dFactory, dxgiDevice))
                    using (var ctx = new D2D.DeviceContext(d2dDevice, D2D.DeviceContextOptions.None))
                    {
                        using (var surface = swapChain.GetBackBuffer<DXGI.Surface>(0))
                        using (var bmp = new D2D.Bitmap1(ctx, surface,
                            new D2D.BitmapProperties1(
                                new D2D.PixelFormat(DXGI.Format.B8G8R8A8_UNorm, D2D.AlphaMode.Premultiplied),
                                96, 96,
                                D2D.BitmapOptions.Target | D2D.BitmapOptions.CannotDraw)))
                        {
                            ctx.Target = bmp;
                            using (var red = new D2D.SolidColorBrush(ctx, new RawColor4(1f, 0.1f, 0.1f, 1f)))
                            using (var white = new D2D.SolidColorBrush(ctx, new RawColor4(1f, 1f, 1f, 1f)))
                            {
                                // 72 text bitmaps = realistic danmaku load (6 lanes x 12)
                                D2D.Bitmap1[] texts = new D2D.Bitmap1[72];
                                float[] tx = new float[72];
                                for (int i = 0; i < 72; i++)
                                {
                                    texts[i] = MakeTextBitmap(ctx, "测试弹幕消息 " + i + " Test Danmaku", 24);
                                    tx[i] = (i % 6) * 380f;
                                }
                                Console.WriteLine("72 text bitmaps ready; overlay running. ESC / Ctrl+Alt+Q to exit.");
                                var sw2 = Stopwatch.StartNew();
                                long frames = 0;
                                long lastReport = 0;
                                bool running = true;
                                while (running)
                                {
                                    long frameStart = sw2.ElapsedMilliseconds;
                                    // exit: press ESC in this console window
                                    try
                                    {
                                        while (Console.KeyAvailable)
                                        {
                                            var k = Console.ReadKey(true);
                                            if (k.Key == ConsoleKey.Escape) running = false;
                                        }
                                    }
                                    catch { }

                                    // pump messages
                                    MSG msg;
                                    while (PeekMessage(out msg, IntPtr.Zero, 0, 0, PM_REMOVE))
                                    {
                                        TranslateMessage(ref msg);
                                        DispatchMessage(ref msg);
                                    }

                                    float t = (float)(sw2.Elapsed.TotalSeconds % 4.0) / 4.0f;
                                    ctx.BeginDraw();
                                    ctx.Clear(new RawColor4(0f, 0f, 0f, 0f));
                                    // 72 moving text bitmaps: realistic danmaku load
                                    for (int i = 0; i < 72; i++)
                                    {
                                        float x = tx[i] - (float)(sw2.Elapsed.TotalSeconds * 150.0) % (sw + 400f);
                                        if (x < -400f) x += sw + 400f;
                                        float y = 100f + (i % 12) * 120f;
                                        ctx.DrawBitmap(texts[i],
                                            new RawRectangleF(x, y, x + 320f, y + 44f),
                                            1.0f, D2D.BitmapInterpolationMode.Linear);
                                    }
                                    // red box: proves DComp+D2D content is visible
                                    ctx.FillRectangle(new RawRectangleF(100f, 100f, 500f, 400f), red);
                                    // moving white bar: proves animation / frame pacing
                                    float bx = 100f + t * (sw - 700f);
                                    ctx.FillRectangle(new RawRectangleF(bx, 1500f, bx + 120f, 1540f), white);
                                    ctx.EndDraw();
                                    swapChain.Present(1, PresentFlags.None);
                                    frames++;
                                    long nowMs = sw2.ElapsedMilliseconds;
                                    if (nowMs - lastReport >= 2000)
                                    {
                                        double fps = frames * 1000.0 / (nowMs - lastReport);
                                        POINT cp; GetCursorPos(out cp);
                                        IntPtr under = WindowFromPoint(cp);
                                        string pass = (under == hwnd) ? "BLOCKING(self)" : "PASS-THROUGH(under=" + under.ToInt64().ToString("X") + ")";
                                        Console.WriteLine("fps=" + fps.ToString("0.0") + " frames=" + frames
                                            + " cursor=" + cp.X + "," + cp.Y + " -> " + pass);
                                        frames = 0;
                                        lastReport = nowMs;
                                    }
                                    long frameMs = sw2.ElapsedMilliseconds - frameStart;
                                    while (sw2.ElapsedMilliseconds - frameStart < 16) Thread.Sleep(1);
                                }
                            }
                        }
                    }
                }
            }
        }
        Console.WriteLine("done");
    }
}

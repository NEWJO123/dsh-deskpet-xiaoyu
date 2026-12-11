// PetHost.cs —— 桌宠宿主 v8（WebView2CompositionControl 真透明 + 原生拖动/原生菜单）
// ============================================================================
// 主人 2026-10-24 要求「背景为什么不是透明的」。查证过程与结论：
//
// 【为什么之前不透明】
//   v6 用普通 WebView2 控件 + 事后 WS_EX_LAYERED 色键：
//     · WPF 在 Show 之后会把 EX 样式刷回去 ⇒ SetLayeredWindowAttributes 恒返回 False
//     · 改 WinForms + TransparencyKey ⇒ EnsureCoreWebView2Async 抛 0x8007139F
//     · WPF AllowsTransparency=true 配普通 WebView2 ⇒ 鼠标进不了页面
//   官方唯一支持**逐像素透明**的 WPF 控件是 WebView2CompositionControl（DirectComposition，
//   windowless），旧包 1.0.2903.40 里没有这个类型，1.0.3351.48 的 lib/net462 里才有。
//
// 【实测矩阵】tools/pet-host/comp-probe/comp-probe2.log
//   normal  普通窗 + 洋红页  → 中心 #00FF00 / 四角 #FF00FF  控件渲染正常
//   layered 分层窗 + 洋红页  → 中心 #00FF00 / 四角 #FF00FF  分层窗下也渲染
//   layeredt 分层窗 + 透明页 → 中心 #00FF00 / 四角=桌面       **真透明成立**
//   且分层窗下 mousedown/mouseup/click 全部进页面（v6 那个黑洞消失）
//
// 【业界验证】同类生产实现（TokenTracker 的 PetWindow.cs，同为 WPF+CompositionControl
//   的 Windows 桌宠）用的就是这套，并补了 6 条我们没踩到的坑，v8 全部照做：
//   ① AllowExternalDrop=false —— windowless 托管下不改这个，初始化直接抛
//   ② 设 WEBVIEW2_DEFAULT_BACKGROUND_COLOR=0 + 初始化后再设 DefaultBackgroundColor=全透明
//      ——否则页面 CSS 落地前会闪一块底色
//   ③ AddScriptToExecuteOnDocumentCreatedAsync 先注入 background:transparent!important
//   ④ WS_EX_TRANSPARENT 轮询：指针在透明留白上时让点击穿到桌面（否则整个方框吃掉桌面点击）
//   �?拖动：默认宿主自绘线程跟光标（能拖出屏幕顶边）；面板可切�?Windows 原生循环（更顺，但上不去�?
//   ⑥ 右键用**原生 WPF ContextMenu**（页面内菜单会被窗口边界裁掉）
//   另外它还说明：这个透明置顶窗收不到可靠的 mouseleave ⇒ 悬停靠轮询；WS_EX_TOOLWINDOW
//   才能不进 Alt+Tab。
//
// 结构：无边框分层窗（全透明底）→ WebView2CompositionControl → tools/pet-page/index.html
// 交互：页面 postMessage('pet:drag') → 宿主原生拖动
//       页面 postMessage('menu') → 宿主弹原生右键菜单 → 点完把 act 回灌给页面执行
//       页面 postMessage('cmd:<json>') → 写 pet-cmd.json（keeper ≤10 秒应用）
//       宿主每 2 秒把 pet-window-state.json 推给页面
// ============================================================================
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Media;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

public class PetHostApp
{
    // ── P/Invoke ──
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
    // 2026-11-14 z-order rule vs taskbar (KeepAboveTaskbar): find Shell_TrayWnd.
    [DllImport("user32.dll", CharSet = CharSet.Auto)] public static extern IntPtr FindWindow(string cls, string win);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] public static extern IntPtr SetWindowLongPtr(IntPtr h, int i, IntPtr v);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [StructLayout(LayoutKind.Sequential)] public struct MARGINS { public int Left, Right, Top, Bottom; }
    [DllImport("dwmapi.dll")] public static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS margins);
    // 🔴 2026-10-26：DPI 感知必须在**任何窗口创建之前**声明才有效。
    //   SetProcessDPIAware() 调晚了就是空操作 ⇒ 进程仍是 DPI-unaware
    //   ⇒ WPF 用 DIP、Win32 返回物理像素，两套差 1.8 倍
    //   ⇒ 窗口被摆到屏幕外（x=1657 > 屏幕宽 1325）⇒ 看不见也点不到。
    //   PER_MONITOR_AWARE_V2 = -4
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
    // 🔴 2026-10-26：拿**物理像素**工作区用（DPI 感知生效后，
    //   SystemParameters.WorkArea 和 Win32 的物理像素才是同一套单位）。
    [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
    [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO
    {
        public int cbSize;
        public RECT rcMonitor;    // 整个显示器（物理像素）
        public RECT rcWork;       // 工作区（去掉任务栏，物理像素）
        public int dwFlags;
    }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("gdi32.dll")] public static extern IntPtr CreateRectRgn(int l, int t, int r, int b);
    [DllImport("gdi32.dll")] public static extern int CombineRgn(IntPtr dst, IntPtr src1, IntPtr src2, int mode);
    [DllImport("user32.dll")] public static extern int SetWindowRgn(IntPtr h, IntPtr rgn, bool redraw);
    [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
    const int RGN_DIFF = 4;
    // 🔴 2026-10-26：全屏弹幕层要**真正**点击穿透（见 DanmakuHitTest 注释）
    [DllImport("user32.dll")] public static extern IntPtr CallWindowProc(IntPtr prev, IntPtr h, uint msg, IntPtr wp, IntPtr lp);
    const int GWL_WNDPROC = -4;
    const uint WM_NCHITTEST = 0x0084;
    const int HTTRANSPARENT = -1;
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [DllImport("user32.dll")] public static extern bool ReleaseCapture();
    [DllImport("user32.dll")] public static extern IntPtr SetCapture(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr wp, IntPtr lp);
    /* �?2026-11-01 右键菜单改成 Win32 原生菜单�?
     *   点桌�?别的应用时由系统自己关闭，不再依�?WPF ContextMenu 的鼠标捕获�?*/
    [DllImport("user32.dll")] public static extern IntPtr CreatePopupMenu();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool AppendMenu(IntPtr hMenu, uint uFlags, IntPtr uIDNewItem, string lpNewItem);
    [DllImport("user32.dll")] public static extern int TrackPopupMenuEx(IntPtr hMenu, uint uFlags, int x, int y, IntPtr hWnd, IntPtr lptpm);
    [DllImport("user32.dll")] public static extern bool DestroyMenu(IntPtr hMenu);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    /* ⭐ 2026-11-10 修「只能打英文、打不了中文」用的一组 API：
       IME 是挂在**线程焦点窗口**上的，必须把焦点明确设到顶层窗（而不是让
       Chromium 的 0×0 隐藏子窗抢走）。AttachThreadInput 是绕开
       SetForegroundWindow 前台锁的标准做法。 */
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr h);
    [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    /* �?2026-11-01 自动攻略：Ctrl+Alt+G 在游戏里切换，不用切�?DSH 面板�?*/
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    const int GWL_EXSTYLE = -20;
    const long WS_EX_TRANSPARENT = 0x00000020L;
    const long WS_EX_TOOLWINDOW = 0x00000080L;
    const long WS_EX_TOPMOST = 0x00000008L;
    /// <summary>永不激活：全屏弹幕层用，保证它绝不抢任何应用的键盘焦点。</summary>
    const long WS_EX_NOACTIVATE = 0x08000000L;
    const int WM_NCLBUTTONDOWN = 0xA1;
    const int HTCAPTION = 2;
    /* �?自动攻略热键（Ctrl+Alt+G�?*/
    const int WM_HOTKEY = 0x0312;
    const int HOTKEY_GUIDE = 0xB001;
    /* Win32 原生右键菜单（TrackPopupMenuEx�?*/
    const uint MF_STRING = 0x00000000;
    const uint MF_POPUP = 0x00000010;
    const uint MF_SEPARATOR = 0x00000800;
    const uint TPM_LEFTALIGN = 0x0000;
    const uint TPM_TOPALIGN = 0x0000;
    const uint TPM_RIGHTBUTTON = 0x0002;
    const uint TPM_RETURNCMD = 0x0100;
    const uint WM_NULL = 0x0000;
    const uint MOD_ALT = 0x0001;
    const uint MOD_CONTROL = 0x0002;
    const uint VK_G = 0x47;
    const uint SWP_NOSIZE = 0x0001, SWP_NOMOVE = 0x0002, SWP_NOZORDER = 0x0004;
    const uint SWP_NOACTIVATE = 0x0010, SWP_FRAMECHANGED = 0x0020, SWP_ASYNCWINDOWPOS = 0x4000;
    /* ⭐ 2026-10-27：**整个虚拟屏幕**（所有显示器的并集）——
     *   拖动后的兜底（KeepReachable）要用它判"是不是彻底看不见了"。
     *   用虚拟屏而不是工作区：主人可能把她拖到第二块屏上，那也算看得见。 */
    const int SM_XVIRTUALSCREEN = 76;
    const int SM_YVIRTUALSCREEN = 77;
    const int SM_CXVIRTUALSCREEN = 78;
    const int SM_CYVIRTUALSCREEN = 79;

    public static bool HasOtherWindow(uint myPid)
    {
        bool found = false;
        EnumWindows((h, l) =>
        {
            StringBuilder sb = new StringBuilder(64);
            GetWindowText(h, sb, 64);
            string t = sb.ToString();
            /* 只认主宠的 WPF 窗口标题。partner 的标题是 deskpet-webview-partner，
             * 不会误伤主宠；两个 main 进程则会被这道闸挡掉第二个。 */
            if (t == "deskpet-webview")
            {
                uint p; GetWindowThreadProcessId(h, out p);
                if (p != myPid) { found = true; return false; }
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static string Home;
    public static Window Win;
    public static WebView2CompositionControl Wv;
    public static string LogFile, BootLog, StateFile, CmdFile;
    /* ⭐ 2026-11-05 双桌宠：main / partner 各起一个独立进程。
     *   文件名带 -partner 后缀互不覆盖；main 保持原名（老状态/排障脚本都兼容）。
     *   静态服务器端口本来就会从 8611..8616 里挑第一个空位，两个进程天然不冲突。 */
    public static string Instance = "main";
    public static string Suffix = "";
    public static string StateOverride = null;
    public static string PosFile;
    static System.Threading.Mutex MainMutex = null;
    static IntPtr Hwnd = IntPtr.Zero;

    /* �?2026-11-01 主人「关掉后台诊断」：
     *   这些采样本来是排障用的，但每 3 �?getBoundingClientRect×48、每 10 �?
     *   readPixels 1024×1024，常年跑会跟游戏�?CPU/GPU�?
     *   �?默认关；只有设环境变�?DESKPET_DIAG=1 才开�?*/
    static bool DiagEnabled = String.Equals(Environment.GetEnvironmentVariable("DESKPET_DIAG"), "1", StringComparison.OrdinalIgnoreCase)
        || String.Equals(Environment.GetEnvironmentVariable("DESKPET_DIAG"), "true", StringComparison.OrdinalIgnoreCase);

    public static void Log(string msg)
    {
        // host.log 写入在这台机器上静默失败（权限/FileInfo），统一写 exe 同目录 trace.txt
        try
        {
            string line = "[" + DateTime.Now.ToString("HH:mm:ss.fff") + "] " + msg + "\n";
            string exeDir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
            File.AppendAllText(Path.Combine(exeDir, "trace.txt"), line, Encoding.UTF8);
            // 🔴 2026-10-26：trace 原来**无上限增长**（已长到 2.4MB，一天能到几十 MB）。
            //    现在超过 8MB 就轮转一份 .1。
            try
            {
                var fi = new FileInfo(Path.Combine(exeDir, "trace.txt"));
                if (fi.Exists && fi.Length > 8L * 1024 * 1024)
                {
                    string old = Path.Combine(exeDir, "trace.txt.1");
                    try { if (File.Exists(old)) File.Delete(old); } catch { }
                    try { File.Move(Path.Combine(exeDir, "trace.txt"), old); } catch { }
                }
            }
            catch { }
            if (LogFile != null)
            {
                try { File.AppendAllText(LogFile, line, Encoding.UTF8); } catch { }
                // 🔴 2026-11-05 审计：LogFile（pet-host.log）原来只 Append 无轮转
                //    ⇒ 长驻进程每条弹幕/轮询异常都写，无限增长。照 trace.txt 抄同一套 8MB 轮转。
                try
                {
                    var lfInfo = new FileInfo(LogFile);
                    if (lfInfo.Exists && lfInfo.Length > 8L * 1024 * 1024)
                    {
                        string oldLog = LogFile + ".1";
                        try { if (File.Exists(oldLog)) File.Delete(oldLog); } catch { }
                        try { File.Move(LogFile, oldLog); } catch { }
                    }
                }
                catch { }
            }
        }
        catch { }
    }

    /* ══════════════════════════════════════════════════════════════════
     * ⭐⭐ 2026-11-07 故障可见化（主人：「不能靠用户自己发现 bug」）
     * ──────────────────────────────────────────────────────────────────
     * ## 要解决的隐形失败
     *   缺 WebView2 运行时 / 缺 .NET 的机器上：
     *     · 进程活着（keeper 看进程在 ⇒ 面板说"在跑"）
     *     · 但 WebView2 起不来 ⇒ **屏幕上什么都没有**
     *   原来只有一行日志（env FAULT / core FAULT）⇒ 主人只能对着空桌面发呆。
     *
     * ## 为什么写在这里
     *   PetHost 对**家目录没有写权限**（实测 UnauthorizedAccessException
     *   hr=0x80070005），写不进 pet-window-state.json ⇒ 面板看不到。
     *   但它**能写自己的 exe 目录**（trace.txt 就写在那儿）⇒
     *   插件读同一个目录下的 pet-host-fault.txt 即可。
     *
     * ## 协议（一行 JSON，插件读得懂）
     *   { "at": "...", "stage": "env|core", "reason": "..." }
     *   正常起来时**删掉**这个文件（故障已自愈就别再吓主人）。
     * ══════════════════════════════════════════════════════════════════ */
    static string FaultFilePath()
    {
        try
        {
            string exeDir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
            return Path.Combine(exeDir, "pet-host-fault.txt");
        }
        catch { return ""; }
    }

    /// <summary>记下"我为什么起不来"，让插件能转述给主人。</summary>
    static void WriteFault(string stage, string reason)
    {
        try
        {
            string p = FaultFilePath();
            if (string.IsNullOrEmpty(p)) return;
            var esc = new JavaScriptSerializer();
            string json = esc.Serialize(new Dictionary<string, object>
            {
                { "at", DateTime.Now.ToString("o") },
                { "stage", stage },
                { "reason", reason },
            });
            File.WriteAllText(p, json, new UTF8Encoding(false));
        }
        catch { }
    }

    /// <summary>起来了 ⇒ 故障文件删掉（别让旧故障一直挂着）。</summary>
    static void ClearFault()
    {
        try
        {
            string p = FaultFilePath();
            if (!string.IsNullOrEmpty(p) && File.Exists(p)) File.Delete(p);
        }
        catch { }
    }

    /* ⭐⭐ 2026-10-28 渲染线程失败自愈（主人：「弹幕跟画面都不动，只有语音正常」）
     *
     * ## 现场（trace.txt 实测，2026-10-28 17:05:36 第一次出现）
     *   12 秒内连续 106 条
     *     DISPATCHER EXC: COMException: UCEERR_RENDERTHREADFAILURE (0x88980406)
     *   之后：WebView 里的 JS **照常跑**（语音、碎碎念、气泡日志都在动），
     *        但**画面和弹幕冻住** —— WPF 渲染线程死了，合成层不再提交新帧。
     *   ⇒ 主人看到的就是"卡住了，只有声音正常"。
     *
     * ## 为什么进程里修不好
     *   UCEERR_RENDERTHREADFAILURE 是**渲染线程挂了**，不是某个控件报错；
     *   同一个进程里重建视觉树也救不回来（WPF 渲染线程不会自愈）。
     *   ⇒ 唯一可靠办法：**自己退出，让 keeper 重新拉起**（实测 15~20 秒回来）。
     *
     * ## 防抖（别变成无限重启）
     *   10 分钟内最多自愈 3 次；超了只记日志不重启 ——
     *   那种情况多半是显�?显示器真出问题了，重启也是白重启�?
     */
    static int _renderFailCount = 0;
    static DateTime _renderFailWindow = DateTime.MinValue;
    static bool _restartScheduled = false;

    static bool IsRenderThreadFailure(Exception ex)
    {
        for (var x = ex; x != null; x = x.InnerException)
        {
            string m = x.Message;
            if (!string.IsNullOrEmpty(m)
                && m.IndexOf("UCEERR_RENDERTHREADFAILURE", StringComparison.OrdinalIgnoreCase) >= 0) return true;
        }
        return false;
    }

    static void NoteRenderThreadFailure()
    {
        DateTime now = DateTime.Now;
        if ((now - _renderFailWindow).TotalSeconds > 5) { _renderFailWindow = now; _renderFailCount = 0; }
        _renderFailCount++;
        if (_renderFailCount == 3)
            Log("渲染线程挂了（画面/弹幕会冻住，语音还会响）—— 攒够 5 次就自愈重启");
        if (_renderFailCount >= 5 && !_restartScheduled)
        {
            _restartScheduled = true;
            ScheduleSelfRestart();
        }
    }

    static void ScheduleSelfRestart()
    {
        try
        {
            string dir = string.IsNullOrEmpty(Home) ? Path.GetTempPath() : Home;
            string f = Path.Combine(dir, "pet-host-restarts.txt");
            long nowMs = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
            var arr = new List<long>();
            try
            {
                if (File.Exists(f))
                    foreach (var l in File.ReadAllLines(f))
                    {
                        long v;
                        if (long.TryParse(l.Trim(), out v) && nowMs - v < 600000) arr.Add(v);
                    }
            }
            catch { }
            if (arr.Count >= 3)
            {
                Log("渲染线程又挂了，但 10 分钟内已经自愈 3 次 —— 这次不重启了（重启也救不回来，查显卡/显示器）");
                return;
            }
            arr.Add(nowMs);
            try { File.WriteAllLines(f, arr.ConvertAll(v => v.ToString()).ToArray()); } catch { }
            Log("渲染线程挂了，画面已冻住 ⇒ 3 秒后自愈退出，让 keeper 重新拉起（10 分钟内第 " + arr.Count + " 次）");
            var t = new System.Threading.Thread(() =>
            {
                try { System.Threading.Thread.Sleep(3000); } catch { }
                Log("auto restart: exit now");
                Environment.Exit(0);
            });
            t.IsBackground = true;
            t.Start();
        }
        catch (Exception ex) { Log("自愈重启失败：" + ex.Message); }
    }

    [STAThread]
    public static void Main(string[] args)
    {
        string bootLog = Path.Combine(Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location), "pet-host-boot.log");
        BootLog = bootLog;
        Action<string> boot = (m) => { try { File.AppendAllText(bootLog, "[" + DateTime.Now.ToString("HH:mm:ss.fff") + "] " + m + "\n", Encoding.UTF8); } catch { } };
        try
        {
            /* 🔴🔴 2026-10-26 修「窗口点不了 + 她整个跑到屏幕外」——
             *   原来这里只调 SetProcessDPIAware()，但它是在 **WPF 初始化之后**才调的
             *   ⇒ **完全无效**（DPI 感知必须在任何窗口创建之前声明）。
             *   实测：WPF 说自己在 919,569（DIP），系统实际放在物理 1657,1027
             *   （= 919 × 1.8，而屏幕只有 1325 宽）⇒ 整个窗口在屏幕外 ⇒ 看不见也点不到。
             *   ✅ 正解：app.manifest 里声明 PerMonitorV2（进程启动就被系统读到）。
             *   ✅ 这里再显式调一次 SetProcessDpiAwarenessContext（必须早于任何窗口）。
             *   ✅ 就算 manifest 没生效，EnsureOnScreen 也会按物理像素把她挪回屏内。 */
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }   // PER_MONITOR_AWARE_V2
            try { SetProcessDPIAware(); } catch { }
            // ② WebView2 浏览器进程启动前就指定默认背景为透明（0 = 全透明 ARGB）
            try { Environment.SetEnvironmentVariable("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "0"); } catch { }

            boot("start args=" + string.Join(" ", args) + " v8-composition");
            /* --instance main|partner；--state-file / --state 可显式指定状态文件名。
             * 不传就是 main（向后兼容：老脚本直接双击 exe 仍然只起一只）。 */
            Instance = "main";
            StateOverride = null;
            try
            {
                for (int ai = 0; ai < args.Length; ai++)
                {
                    if ((args[ai] == "--instance") && ai + 1 < args.Length) Instance = args[ai + 1];
                    if ((args[ai] == "--state-file" || args[ai] == "--state") && ai + 1 < args.Length) StateOverride = args[ai + 1];
                }
            }
            catch { }
            if (Instance != "main" && Instance != "partner") Instance = "main";
            Suffix = Instance == "main" ? "" : "-" + Instance;
            boot("instance=" + Instance + " suffix=" + Suffix);
            Home = Environment.GetEnvironmentVariable("DOUYIN_HOME");
            boot("DOUYIN_HOME=" + (Home ?? "(null)"));
            if (string.IsNullOrEmpty(Home)) Home = Environment.GetEnvironmentVariable("DESKPET_HOME");
            /* 🔴 2026-10-26：这里原来写死一个**本机绝对路径**当兜底猜测（指向刷抖音插件的家目录）。
               两个问题：
                 ① 那是**别的插件**的家目录，桌宠独立之后根本不该往那儿找；
                 ② 把使用者的本机目录结构写进会随包发布的源码 = 隐私泄露。
               ⇒ 改成从**自己 exe 的位置**往下走两级：
                    <插件>/tools/pet-host/PetHost.exe  ⇒  <插件>/.deskpet-home
                  仍然只是"�?，猜不到就老老实实退出（不假装能跑）�?
                  真正可靠的路径由插件在 spawn 时用 env 传进来。 */
            if (string.IsNullOrEmpty(Home))
            {
                try
                {
                    string exeDir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
                    string pluginRoot = Path.GetFullPath(Path.Combine(exeDir, "..", ".."));
                    string guess = Path.Combine(pluginRoot, ".deskpet-home");
                    if (Directory.Exists(guess)) Home = guess;
                    boot("guess home (plugin-relative)=" + (Home ?? "(null)"));
                }
                catch (Exception ex) { boot("guess home failed: " + ex.Message); }
            }
            if (string.IsNullOrEmpty(Home)) { boot("no home -> exit"); return; }

            LogFile = Path.Combine(Home, "pet-host" + Suffix + ".log");
            StateFile = string.IsNullOrEmpty(StateOverride)
                ? Path.Combine(Home, "pet-window-state" + Suffix + ".json")
                : (Path.IsPathRooted(StateOverride) ? StateOverride : Path.Combine(Home, StateOverride));
            CmdFile = Path.Combine(Home, "pet-cmd" + Suffix + ".json");
            PosFile = Path.Combine(Home, "pet-window-pos" + Suffix + ".json");
            Log("=== PetHost v9 start pid=" + Process.GetCurrentProcess().Id + " instance=" + Instance + " home=" + Home + " state=" + StateFile + " diag=" + (DiagEnabled ? "on" : "off"));
            boot("logging to " + LogFile);

            /* 🔴 真机踩过：DSH 偶尔会同时拉起两个 main 进程（两个 keeper 循环），
             *   窗口标题检查有竞态（都在对方建窗之前通过）。用命名互斥体做进程级唯一，
             *   partner 不抢这把锁 ⇒ 主宠 + 搭档仍可同时显示。 */
            if (Instance == "main")
            {
                try
                {
                    /* ⭐（B11）锁名带家目录指纹 —— 同一台机跑两个 DSH profile 时互不挡。 */
                    string mutexName = "Local\\deskpet-main-host";
                    try
                    {
                        using (var sha = System.Security.Cryptography.SHA1.Create())
                        {
                            byte[] hb = sha.ComputeHash(Encoding.UTF8.GetBytes(Home ?? "home"));
                            var sbn = new StringBuilder();
                            foreach (byte bx in hb) sbn.Append(bx.ToString("x2"));
                            mutexName = "Local\\deskpet-main-" + sbn.ToString(0, 8);
                        }
                    }
                    catch { }
                    bool createdNew;
                    MainMutex = new System.Threading.Mutex(true, mutexName, out createdNew);
                    if (!createdNew) { boot("main mutex: already running -> exit"); return; }
                }
                catch (Exception ex) { boot("main mutex failed: " + ex.Message); }
            }

            /* ⭐ 双桌宠：main 仍保持单实例（防重复主宠），partner 不受这道闸限制，
             *   所以主宠 + 搭档可以同时显示。DSH 的 keeper 按进程存活状态各管一只。 */
            if (Instance == "main" && HasOtherWindow((uint)Process.GetCurrentProcess().Id))
            {
                Log("singleton: another MAIN pet window exists -> exit");
                boot("main singleton exit");
                return;
            }
            boot("multi-instance ok");

            /* ⭐（B19）把 PID 落盘 —— keeper 靠它认领手动 launch.cmd 起的主宠：
             *  不互怼（keeper 不再重拉）、卸载/关总开关时能一并收掉。
             *  🔴 落在 exe 目录：PetHost 写不了家目录（ACL，pet-host.log 就是这么消失的），
             *     但 exe 自己的目录可写（boot 日志一直在写）。 */
            if (Instance == "main")
            {
                try
                {
                    string exeDirP = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
                    File.WriteAllText(Path.Combine(exeDirP, "pet-host-main.pid"), Process.GetCurrentProcess().Id.ToString());
                    boot("pidfile written");
                }
                catch { }
            }

            // 🔴🔴 2026-10-25 主人：「关闭 DSH 没有关闭宠物面板」。
            //    根因：宿主（DSH）是用 spawn 起 PetHost.exe 的，但进程**不共享生命周期** ——
            //      · keeper 只在 cfg.petOn 变 false / 插件卸载时才 kill 子女进程；
            //      · DSH 整个退出时插件代码根本没机会跑收尾（进程直接没了），
            //        PetHost 变成孤儿继续待在最上层。
            //      · 而且状态文件里 on 还是 true、10 分钟内不算 stale ⇒ 它也不自杀。
            //    正解：让 PetHost **自己盯父进程**。父进程没了，我立刻收摊。
            //    用 PollParent() 轮询（比 Job Object 简单可靠，不依赖句柄继承细节）。
            StartParentWatch();
            boot("parent watch started");

            var app = new Application();
            app.DispatcherUnhandledException += (s, e) =>
            {
                Log("DISPATCHER EXC: " + e.Exception.GetType().Name + ": " + e.Exception.Message);
                e.Handled = true;
                /* ⭐ 2026-10-28：渲染线程挂了 ⇒ 画面/弹幕会冻住（语音照常响）。
                   这种情况进程内救不回来，攒够次数就自己退出让 keeper 重拉。 */
                if (IsRenderThreadFailure(e.Exception)) NoteRenderThreadFailure();
            };
            app.Startup += (s, e) =>
            {
                boot("startup handler enter");
                try { BuildWindow(); boot("BuildWindow returned"); }
                catch (Exception ex) { boot("BuildWindow EXC: " + ex.GetType().Name + ": " + ex.Message + "\n" + ex.StackTrace); }
            };
            boot("app.Run");
            app.Run();
            Log("=== PetHost exit");
            boot("app.Run returned");
        }
        catch (Exception ex)
        {
            Log("FATAL: " + ex.GetType().Name + ": " + ex.Message + "\n" + ex.StackTrace);
            boot("FATAL: " + ex.GetType().Name + ": " + ex.Message);
        }
    }

    static string SpriteDir = null;
    /* 内置素材目录：导入的形象没带 sfx-*.wav 时，回退到这里，别让点击变哑。 */
    static string BuiltinSpriteDir = ResolveBuiltinSpriteDir();
    static string ResolveBuiltinSpriteDir()
    {
        try
        {
            string p = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "assets", "pet", "sprite"));
            if (Directory.Exists(p)) return p;
        }
        catch { }
        return null;
    }
    /* 2026-11-05：页面只发 sfx:pop / sfx:gulp，宿主真正播 WAV（以前只写日志，点击没声音）。 */
    static readonly Dictionary<string, SoundPlayer> SfxCache = new Dictionary<string, SoundPlayer>();
    static void PlaySfx(string name)
    {
        try
        {
            string key = (String.Equals(name, "gulp", StringComparison.OrdinalIgnoreCase)) ? "gulp" : "pop";
            string path = null;
            string primary = String.IsNullOrEmpty(SpriteDir) ? null : Path.Combine(SpriteDir, "sfx-" + key + ".wav");
            if (!String.IsNullOrEmpty(primary) && File.Exists(primary)) path = primary;
            /* 切换形象后 SpriteDir 可能指向没有音效的导入皮肤 —— 回退到内置音效。 */
            if (path == null && !String.IsNullOrEmpty(BuiltinSpriteDir))
            {
                string fallback = Path.Combine(BuiltinSpriteDir, "sfx-" + key + ".wav");
                if (File.Exists(fallback)) { path = fallback; Log("sfx fallback: " + fallback); }
            }
            if (path == null) { Log("sfx missing: " + (primary ?? "(no sprite_dir)") + " (no builtin fallback)"); return; }
            SoundPlayer sp;
            if (!SfxCache.TryGetValue(path, out sp))
            {
                sp = new SoundPlayer(path);
                sp.Load();
                SfxCache[path] = sp;
            }
            sp.Play();
        }
        catch (Exception ex) { Log("sfx EXC: " + ex.Message); }
    }
    static bool StaleLogged = false;
    static int DiagN = 0;
    static DispatcherTimer Poll;
    // 🔴 v0.5.19：60ms 轮询翻转 WS_EX_TRANSPARENT 拆除——她跳舞的瞬间翻转正好
    //    落在按住的头几百毫秒里 ⇒ 页面事件流当场掐断（"松手=长按"的根）。
    //    穿透改由 WM_NCHITTEST 按消息即时判定（见 WndHook，同弹幕层成熟架构），
    //    窗口本身永远"实心"。
    static bool Dragging = false;
    static bool OwnerPlaced = false;   // 主人本会话亲手拖过 ⇒ 位置钳制豁免（2026-10-31）
    /* 手动拖动（2026-10-31 替代原生 HTCAPTION —— 系统移动循环不许标题栏过顶边）。
     * 2026-11-01：面板「高级设�?�?拖动方式」可以切回原生；默认仍是这条线程版�?
     * v0.5.12：专职线程跟光标（SetWindowPos ASYNCWINDOWPOS，不等 UI 线程）。
     * 🔴 v0.5.15 主人报"起手往左闪/没变化"：抓取偏移原来用 WPF 的 Win.Left/Top
     *  —— 那是**缓存**，窗口刚被异步挪过/气泡撑过之后可能滞后，起手第一帧
     *  就把她瞬移一段。⇒ 全链路改**物理像素**（GetCursorPos/GetWindowRect/
     *  SetWindowPos 本来就全是物理单位，中间不需要任何 DIP 换算）：
     *  抓取偏移 = 光标 − 窗口实时矩形，WPF 缓存彻底出局。 */
    static DispatcherTimer DragTimer;              // 50ms：只盯 30 秒兜底，不挪窗
    /* 🔴 2026-11-10：200ms 查一次光标是否还在窗口矩形内（状态栏"移走就消失"用）。 */
    static DispatcherTimer CursorTimer;
    static bool CursorWasOutside = false;
    static bool CursorStateKnown = false;
    static int CursorLastX = -99999, CursorLastY = -99999;
    static int DragGrabPX = 0, DragGrabPY = 0;     // 抓点偏移（物理像素，起点用实时矩形算一次）
    static int DragH = 0;                          // 窗口高（物理 px，拖动开始记一次）
    static int DragWaBottom = 0;                   // 任务栏条带顶（物理 px，拖动开始记一次）
    static DateTime DragStartAt;
    static POINT DragLastCursor;                   // DragLoop 的去重基线（光标没动就不挪窗）
    /* ⭐ 2026-11-09：拖动期间也要把位置报给 DSH —— 以前只有松手才 SavePos，
     *   小小鱼的锚点全程冻结在拖动前的位置，松手才瞬移（主人："特别是移动的时候"）。 */
    static DateTime DragLastReport = DateTime.MinValue;
    static System.Threading.Thread DragThread;     // 拖动期间专职跟光标
    static volatile bool DragThreadRun = false;
    static System.Windows.Interop.HwndSourceHook WndHookDelegate;   // 防 GC 回收（回收=穿透判定静默失效）
    static bool CoreReady = false;

    // 窗口尺寸（DIP）。引擎页是 1024×1024 正方形画布 ⇒ 画布区给正方形，人物不变形。
    // 🔴 2026-10-24 主人「人物比例还有点大」：原来 320 DIP，在 180% 缩放屏上 = 576 物理像素，
    //    占了 1325 宽屏幕的 43%，确实太大。改成 **240 DIP（=432 物理，占 33%）**。
    //    ⚠️ 这不是"缩放人物"—— canvas 始终 1:1，改的是窗口，人物跟着等比缩，不变形。
    //
    // 🔴 2026-10-25 主人「你的文本框好像显示不完全」——两次修正：
    //    ① 根因：气泡向上生长，而窗口只有画布那么大（气泡底边在 #pet 高 18% 处，
    //       240×0.18≈43px）⇒ 两行以上就被窗口顶边裁掉。
    //    ② 第一次只加高气泡带（132）不够：66 字长句仍 clipped=True（气泡高 209px）。
    //       真正的问题是**气泡太窄**（只有 121px），中文只能竖着长。
    //    所以现在三个数分开：
    //       CanvasW = 画布（人物）的边长 —— 决定她多大
    //       BubbleBand = 顶部留多高 —— 决定气泡能长几行
    //       BubbleWiden = 左右各加宽多少 —— 决定气泡铺多宽（横向铺开，行数就少）
    //    窗口 = (CanvasW + BubbleWiden*2) × (CanvasW + BubbleBand + FootGap)
    //
    // 🔴🔴🔴 2026-10-25 晚 主人 7 条反馈里的 1/2/3 —— 布局整体重做：
    //    「宠物下面的对话框要固定位置不要因为点击对话框就自动弹上去了，
    //      该变的是文本输出框，应该弹在下面」
    //    「文本输入框太丑了」「文本框只能输入三行就不变化了」
    //
    //    病根（三个叠在一起）：
    //      ① FootGap 只有 34 DIP，而输入框要 26~60 的高度 ⇒ 它必然**顶出脚位**、
    //         盖到她身上；`body.talking #toolbar{bottom: foot-gap + 2}` 又把按钮条
    //         往上推，视觉上就是"一聚焦整块往上跳"。
    //      ② 输入框高度靠 autoGrow() 改 style.height，而 #talkbar 是 flex 里
    //         对齐 flex-end 的绝对定位块 ⇒ 长高时**从底边往上长**，
    //         于是"点一下、框就往上弹"。
    //      ③ 26→60px 的 max-height 只够 3 行（11.5px 字号 + 15px 行高），
    //         第 4 行开始内部滚动 —— 主人说的"只能输入三行就变化了"。
    //
    //    解法（本文件 + pet.css 一起）：
    //      · **固定一条输入区**（FootGap 从 34 提到 74 DIP），输入框永远贴在这条缝里，
    //        高度由 CSS 定（min 34 / max 96 = 6 行），**长高时往下长、不动底边也不动顶边**；
    //      · 输入框一旦"长高"只在自己那条缝里长，绝不推动她、绝不推动按钮条；
    //      · 气泡（文本输出）仍在画布上方 —— 主人说的"该变的是文本输出框"。
    //    按钮条和输入框**共用**这条缝：按钮条贴缝底、输入框贴缝顶，互不挤。
    static int CanvasW = 240;
    /* 🔴🔴 2026-11-10 主人：「播放长条气泡，就是很多字的时候的测试，确保无bug」
     *
     * ## 实测出来的真 bug（不是审美问题）
     *   窗口 440×600，画布 240 贴底（--foot-gap 190）⇒ 画布顶边在 y=170。
     *   气泡 `bottom: calc(100% - --bubble-lift)`，实测 lift≈0 ⇒ **气泡底边就在 y=166**，
     *   也就是说气泡最多只能长 **166px**；而 CSS 里写着 `max-height:78vh`（=468px）。
     *   ⇒ 超过 166px 的部分被窗口顶边直接切掉，`overflow:hidden` 又没有滚动条
     *   ⇒ **她说超过约 200 字，上半截永远看不见**。这是真 bug，先修它。
     *
     * ## 修法：把"气泡带"从 170 抬到 290
     *   窗口高 = 画布 240 + 气泡带 290 + 输入区 190 = **720 DIP**（工作区 878，放得下）。
     *   画布仍然贴底、仍然是 240 ⇒ **她的大小、位置、脚线一点都不变**，
     *   多出来的 120px 全是"她头顶到窗口顶"的空白，只有气泡会用到。
     *   配合页面里 JS 算的 `--bubble-max-h`（真实可用高度）+ 超长内部滚动，
     *   166px（约 8 行 / 250 字）→ **290px（约 14 行 / 440 字）**，剩下的才滚动。
     *
     * ⚠️ 290 不是拍脑袋：`ReadSizeFromCfg` 的上限是 320，留给主人自己调；
     *    再高窗口就会超出 878 的工作区（720+ 就贴边了）。
     * ⚠️ 改这个值会改窗口总高 ⇒ 读回来的旧 Y 会让她整体下移（画布跟着窗口底走）。
     *    这是**一次性**的：位置夹取后她就贴在屏幕底，比原来更整齐，不再漂。 */
    static int BubbleBand = 170;
    /* 2026-11-11 主人：290 太长了，气泡带收回 170；窗口高随之 600。 */
    /* 🔴 2026-11-10：100 → 140。两个理由，都是实测出来的：
     *   ① 气泡：96vw 从 422px 变 499px ⇒ 同样一段话少 1~2 行，更不容易顶到窗口；
     *   ② 右键二级菜单要"侧边飞出"，主菜单 258 + 二级 196 + 间距 12 = 466，
     *      旧窗口只有 440 宽 ⇒ **二级菜单一定飞出窗口被裁**。520 才装得下。 */
    static int BubbleWiden = 140;
    /// <summary>画布下面的「输入区」高度（DIP）。
    /// 2026-10-25：34 → 74 → 152；2026-11-09 状态栏加大后：152 → 172；
    /// 2026-11-10 输入框重做（外壳 7/7 + 快捷键提示一行）：172 → **190**。
    /// 这个值就是那条缝的**高度预算**，状态栏/输入框全住在这条缝里，
    /// 少一像素就会被窗口底边裁掉：
    ///   74  = 只够「按钮条 + 一行输入框」，输入框长到第 3 行就开始被裁；
    ///   152 = 旧按钮条 27 + 间距 4 + 输入框外壳 14 + 输入框最多 100 + 底留白 6 + 余量 1；
    ///   172 = 新状态栏 44 + 间距 6 + 输入框外壳 14 + 输入框最多 100 + 底留白 6 + 余量 2；
    ///   190 = 新状态栏 44 + 间距 6 + 输入框外壳 16 + 输入框最多 100 + 提示 16 + 底留白 6 + 余量 2
    ///         （实测各块高度见 pet.css 的注释），5 行全展开也一行不裁。
    /// ⚠️ 这个值会作为 --foot-gap 注入页面，#dock 的 top 直接拿它算锚点 ——
    ///    改这里不用改 CSS，两边自动跟着走。
    /// ⚠️ 但它同时决定窗口总高（WH = 画布 + 气泡带 + FootGap）：
    ///    240 + 170 + 190 = 600 DIP。屏幕 1583 可用高，完全放得下。</summary>
    static int FootGap = 190;
    static int WW = 240 + 200;   // 窗口宽（DIP）—— 下面 RecomputeWin() 算
    static int WH = 240 + 170;   // 窗口高（DIP）

    const int WW_MIN = 160, WW_MAX = 520;

    static void RecomputeWin()
    {
        WW = CanvasW + BubbleWiden * 2;
        WH = CanvasW + BubbleBand + FootGap;   // 画布 + 气泡带 + 输入区
        Log("window = " + WW + "x" + WH + " (画布 " + CanvasW + " / 气泡带 " + BubbleBand
            + " / 输入区 " + FootGap + " / 左右各 " + BubbleWiden + ")");
    }

    /// <summary>主人可以在 pet-window-pos.json 里写 Size / BubbleBand / BubbleWiden 调她：
    ///   Size        = 人物画布边长（160–520，默认 240）
    ///   BubbleBand  = 顶部气泡空间（100–320，默认 170）
    ///   BubbleWiden = 气泡左右多宽（0–220，默认 100）
    /// 没写就用默认；非法值一律忽略，不因为一个坏数字让她消失。</summary>
    static void ReadSizeFromCfg(Dictionary<string, object> j)
    {
        try
        {
            if (j != null && j.ContainsKey("Size"))
            {
                int s = Convert.ToInt32(j["Size"]);
                if (s < WW_MIN || s > WW_MAX) { Log("Size 超范围(" + s + ") -> 忽略"); }
                else { CanvasW = s; Log("size from cfg = " + s); }
            }
            if (j != null && j.ContainsKey("BubbleBand"))
            {
                try
                {
                    int b = Convert.ToInt32(j["BubbleBand"]);
                    if (b >= 100 && b <= 320) { BubbleBand = b; Log("BubbleBand from cfg = " + b); }
                }
                catch { /* 坏值用默认 */ }
            }
            if (j != null && j.ContainsKey("BubbleWiden"))
            {
                try
                {
                    int w2 = Convert.ToInt32(j["BubbleWiden"]);
                    if (w2 >= 0 && w2 <= 220) { BubbleWiden = w2; Log("BubbleWiden from cfg = " + w2); }
                }
                catch { /* 坏值用默认 */ }
            }
        }
        catch { /* 全用默认 */ }
        RecomputeWin();
    }

    static void BuildWindow()
    {
        Log("BW1 enter (v9)");
        Win = new Window();
        Win.WindowStyle = WindowStyle.None;
        Win.ResizeMode = ResizeMode.NoResize;
        // ★ 核心：分层窗 + 全透明底，alpha 由 WebView2 合成表面提供（逐像素透明）
        Win.AllowsTransparency = true;
        Win.Background = Brushes.Transparent;
        Win.Topmost = true;
        Win.ShowInTaskbar = false;
        // 🔴 2026-10-25 主人「文本输入框点击之后依旧没跟你对话」的真因：
        //    ShowActivated=false 让窗口**永远拿不到键盘焦点**——当时还没有按需激活
        //    的管线（pet:focus → Activate），点进 input 框光标在闪但字进不去。
        //    🔴 v0.5.21 主人报"点她/右键她，小小鱼一闪一闪（先消失后出现）"：
        //    ShowActivated=true ⇒ 每次点击都**激活**窗口 ⇒ 桌宠跳到置顶带最顶、
        //    从鲸鱼层（小小鱼）身上穿过去（她被挡=消失），500ms 内再被插回（=出现）。
        //    ✅ 现在 ShowActivated=false + WS_EX_NOACTIVATE（见 OnSourceInitialized）：
        //    点击不再抬层级，穿越物理消失；打字走 pet:focus → Win.Activate() 管线
        //    （程序化激活对 NOACTIVATE 窗口有效，系统文档明确允许）。
        Win.ShowActivated = false;
        // 🔴 2026-10-25 顺序 bug：原来这里直接 Win.Width=WW 用的是**静态默认值**，
        //    而真正算尺寸的 RecomputeWin() 在下面 RestorePlacement() 里才跑 ⇒
        //    窗口高度少了 FootGap（实测 440x410 而不是 440x444），脚位整块不存在，
        //    按钮条又压回脚上了。现在：**先把配置读进来算完，再赋尺寸**。
        /* 🔴 2026-10-26：这里只**读配置算尺寸**，不摆位。
         *   摆位必须等窗口显示后（那时 Hwnd 才有、物理像素才拿得到）——
         *   之前放在这里跑 ⇒ Hwnd==0 ⇒ PxPerDip 退回 1.0 ⇒
         *   位置差 1.8 倍 ⇒ 她被摆到 x=1657（屏宽才 1325）⇒ 整个在屏外。 */
        ReadCfgOnly();
        Win.Width = WW;
        Win.Height = WH;
        Win.Title = "deskpet-webview" + Suffix;
        Log("BW2 props ok allowsTransparency=" + Win.AllowsTransparency + " size=" + WW + "x" + WH);

        Log("BW3 create composition control");
        // ① AllowExternalDrop 必须关：windowless（DirectComposition）托管下开着会抛
        Wv = new WebView2CompositionControl();
        Wv.AllowExternalDrop = false;
        Log("BW4 control created " + Wv.GetType().Name);
        Win.Content = Wv;

        Win.SourceInitialized += (s, e) => OnSourceInitialized();
        Win.Closed += (s, e) =>
        {
            try { Poll.Stop(); } catch { }
            try { if (MenuModalTimer != null) MenuModalTimer.Stop(); } catch { }
            SavePos();
            Log("window closed");
        };

        Win.Show();
        Log("BW5 shown " + Win.Width + "x" + Win.Height);
        /* 🔴🔴 2026-10-26 修「窗口点不了 + 她整个跑到屏幕外」——
         *   现在 Hwnd 有了 ⇒ 物理像素坐标、缩放比、显示器工作区**全都拿得到了**。
         *   ⇒ 按物理像素摆位 + 夹取（她保证在屏内、点得到）。
         *   ⇒ 再兜底一次 EnsureOnScreen（万一还差一点）。 */
        try { ApplySavedPositionPhysical(); } catch (Exception ex) { Log("ApplySavedPositionPhysical EXC: " + ex.Message); }
        try { EnsureWindowSize(); PinTopmost("startup"); } catch { }
        // ⚠️ 2026-10-26：这里**不再**调 EnsureOnScreen ——
        //   它的下边界判定混进了"窗口余量"，会把人物**整个挪出屏幕**（实测挪到 y=-115）。
        //   位置统一由 ApplySavedPositionPhysical（摆位+夹取+自检重试）负责。
        DiagWindow();

        Poll = new DispatcherTimer();
        Poll.Interval = TimeSpan.FromSeconds(2);
        Poll.Tick += (s, e) => { try { PollOnce(); } catch (Exception ex) { Log("poll EXC: " + ex.Message); } };
        Poll.Start();
        PollOnce();

        // 她的"所思所想"单独一条快通道（500ms）：主轮询 2 秒对"她在干嘛"太慢，
        // 主人盯着看的时候会觉得她卡住了。
        var actTimer = new DispatcherTimer();
        actTimer.Interval = TimeSpan.FromMilliseconds(500);
        actTimer.Tick += (s, e) =>
        {
            try { PushActivity(); } catch { }
            // ⭐ 鲸鱼层显隐（2026-10-30 V1）：状态文件里的 whale 字段，同一拍顺手看一眼
            try { PushWhale(); } catch { }
            // 🔴 2026-11-25：只处理原神登录层的 topmost 覆盖；其他应用不碰。
            try { KeepAboveGenshinLogin(); } catch { }
            // ⭐ 棋局标记层（2026-10-30 V1.1）：状态文件里的 marker 字段
            try { PushMarker(); } catch { }
            // ⭐ 「叫她回来」（2026-10-31）：面板一键把拖出桌面的她拉回默认可见位
            try { PushPosReset(); } catch { }
        };
        actTimer.Start();

        // ④ 点击穿透：轮询指针，落在透明留白上就把窗口设成 WS_EX_TRANSPARENT
        // ⭐ 手动拖动看门狗（2026-10-31）：只兜 30 秒（松手消息丢了还能自救），
        //    挪窗是 DragThread 的事（见字段注释 v0.5.12）
        DragTimer = new DispatcherTimer();
        DragTimer.Interval = TimeSpan.FromMilliseconds(50);
        DragTimer.Tick += (s, e) => { try { ManualDragTick(); } catch { } };

        /* 🔴 2026-11-10 主人：「鼠标移走，下方状态栏还是没消失」。
           页面自己判断不出"光标还在不在窗口矩形内"——窗口 793×1081 物理，
           比她的身体大得多，而 mousemove 只在窗口内派发。
           ⇒ 宿主每 200ms 查一次光标，状态变化时通知页面（pet:cursor-out）。
           ⚠️ 只在**变化**时发，不刷消息通道；窗口没起来/不可见时直接跳过。 */
        CursorTimer = new DispatcherTimer();
        CursorTimer.Interval = TimeSpan.FromMilliseconds(200);
        CursorTimer.Tick += (s, e) => { try { PushCursorOut(); } catch { } };
        CursorTimer.Start();

        var initTimer = new DispatcherTimer();
        initTimer.Interval = TimeSpan.FromMilliseconds(600);
        initTimer.Tick += (s, e) =>
        {
            initTimer.Stop();
            Log("initTimer fired -> InitWebViewAsync");
            try { InitWebViewAsync(); } catch (Exception ex) { Log("InitWebViewAsync EXC: " + ex.Message); }
        };
        initTimer.Start();
    }

    static void OnSourceInitialized()
    {
        Hwnd = new WindowInteropHelper(Win).Handle;
        // WS_EX_TOOLWINDOW：不进 Alt+Tab / Win+Tab（ShowInTaskbar=false 只管任务栏按钮）
        long ex = GetWindowLongPtr(Hwnd, GWL_EXSTYLE).ToInt64();
        // ⭐ v0.5.21 加 WS_EX_NOACTIVATE：点击/右键她不再激活窗口 ⇒ 不再跳到置顶带
        //    最顶、不再从鲸鱼层身上穿过去（小小鱼一闪一闪的根因）。打字不受影响：
        //    点输入框 → 页面发 pet:focus → Win.Activate() 程序化激活（对 NOACTIVATE
        //    窗口有效）+ Wv.Focus()，键盘照常进（管线 2026-10-25 就有）。
        SetWindowLongPtr(Hwnd, GWL_EXSTYLE, new IntPtr(ex | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE));
        // ⭐ v0.5.19：WM_NCHITTEST 钩子——穿透判定按鼠标消息即时回答（见 WndHook）
        WndHookDelegate = new System.Windows.Interop.HwndSourceHook(WndHook);
        System.Windows.Interop.HwndSource.FromHwnd(Hwnd).AddHook(WndHookDelegate);
        /* �?2026-11-01 自动攻略：游戏里�?Ctrl+Alt+G 开/关，不用切到 DSH 面板�?*/
        try
        {
            bool okHot = RegisterHotKey(Hwnd, HOTKEY_GUIDE, MOD_CONTROL | MOD_ALT, VK_G);
            Log("hotkey Ctrl+Alt+G -> " + (okHot ? "ok" : "FAIL（可能被别的软件占用）"));
        }
        catch (Exception exh) { Log("hotkey EXC: " + exh.Message); }
        Log("OnSourceInitialized ex=0x" + GetWindowLongPtr(Hwnd, GWL_EXSTYLE).ToInt64().ToString("X8") + " nchittest hook on");
    }

    /* Keep the pet above normal app windows. Native drag / external tooling can
       clear WS_EX_TOPMOST while WPF still thinks Topmost=true, so a plain
       Topmost assignment is not enough. Toggle the property to force WPF to
       re-apply the native bit, then pin it with SetWindowPos. */
    static void PinTopmost(string why)
    {
        try
        {
            if (Hwnd == IntPtr.Zero || Win == null) return;
            long ex = GetWindowLongPtr(Hwnd, GWL_EXSTYLE).ToInt64();
            if ((ex & WS_EX_TOPMOST) != 0) return;
            try { Win.Topmost = false; Win.Topmost = true; } catch { }
            SetWindowPos(Hwnd, (IntPtr)(-1), 0, 0, 0, 0,
                SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
            long ex2 = GetWindowLongPtr(Hwnd, GWL_EXSTYLE).ToInt64();
            Log("PinTopmost(" + why + "): ex=0x" + ex.ToString("X8") + " -> 0x" + ex2.ToString("X8"));
        }
        catch (Exception ex) { Log("PinTopmost EXC: " + ex.Message); }
    }

    /* 2026-11-14 evening (master's explicit choice: she must ALWAYS sit ON TOP
       of the taskbar, never behind it). Both the pet and the taskbar are
       TOPMOST, so whichever was activated last sits in front - clicking the
       taskbar used to hide her feet and drag/unpark used to pop her back, so
       the relative layer kept flipping. Rule now: whenever she overlaps the
       taskbar band and the bar is in front of her, re-raise her to DIRECTLY
       ABOVE the bar (insert after the window in front of the bar, not to the
       top of the topmost band, so the danmaku overlay etc. keep their order).
       While dragging, DragLoop already keeps her above the bar (v0.5.22). */
    static void KeepAboveTaskbar()
    {
        try
        {
            if (Hwnd == IntPtr.Zero || Win == null) return;
            if (Dragging) return;   // DragLoop raises her over the bar while dragging
            IntPtr bar = FindWindow("Shell_TrayWnd", null);
            if (bar == IntPtr.Zero) return;
            RECT br; if (!GetWindowRect(bar, out br)) return;
            RECT wr; GetWindowRect(Hwnd, out wr);
            int petX, petY, petW, petH;
            PetRectPhysical(wr.L, wr.T, out petX, out petY, out petW, out petH);
            bool overlaps = petY + petH > br.T && petY < br.B
                && petX + petW > br.L && petX < br.R;
            if (!overlaps) return;
            // Walk toward the front: taskbar found => it is in front of her => raise.
            IntPtr up = GetWindow(Hwnd, 3 /*GW_HWNDPREV*/);
            for (int i = 0; i < 16 && up != IntPtr.Zero; i++)
            {
                if (up == bar)
                {
                    IntPtr above = GetWindow(bar, 3 /*GW_HWNDPREV*/);
                    if (above == IntPtr.Zero) above = (IntPtr)(-1); // HWND_TOPMOST
                    SetWindowPos(Hwnd, above, 0, 0, 0, 0,
                        SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
                    return;
                }
                up = GetWindow(up, 3);
            }
            // Taskbar not in front within 16 steps => she already covers it.
        }
        catch { }
    }

    /* 🔴🔴 2026-11-25 原神登录页专用 z-order 修复（主人明确要求只修这个场景）：
     *   登录层的 topmost 窗口会压在小鱼/弹幕上面；PetHost 的 PinTopmost 只看
     *   WS_EX_TOPMOST 位，位在就不动，KeepAboveTaskbar 也只处理任务栏。
     *   这里只认原神/米哈游启动器进程，其他应用一律不碰。 */
    static IntPtr GenshinLoginCoverHwnd = IntPtr.Zero;
    static DateTime GenshinLoginLastRaise = DateTime.MinValue;
    static int GenshinLoginRaiseCount = 0;
    static IntPtr GenshinLoginDiagHwnd = IntPtr.Zero;

    static string WindowTextOf(IntPtr h)
    {
        try { var sb = new StringBuilder(256); GetWindowText(h, sb, 256); return sb.ToString(); }
        catch { return ""; }
    }

    static string WindowClassOf(IntPtr h)
    {
        try { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
        catch { return ""; }
    }

    static string ProcessNameOfWindow(IntPtr h)
    {
        try
        {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (pid == 0) return "";
            using (var p = Process.GetProcessById((int)pid)) return p.ProcessName;
        }
        catch { return ""; }
    }

    static bool IsGenshinProcessName(string name)
    {
        if (string.IsNullOrEmpty(name)) return false;
        return string.Equals(name, "YuanShen", StringComparison.OrdinalIgnoreCase)
            || string.Equals(name, "GenshinImpact", StringComparison.OrdinalIgnoreCase)
            || string.Equals(name, "HYP", StringComparison.OrdinalIgnoreCase);
    }

    static bool IsGenshinWindowIdentity(IntPtr h)
    {
        try
        {
            if (h == IntPtr.Zero) return false;
            /* 进程名查询在某些保护/权限组合下可能拿不到；窗口类+标题是只读兜底。
               这里只认原神 Unity 窗和米哈游启动器标题，不会扩大成“所有 Unity 游戏”。 */
            string title = WindowTextOf(h);
            string cls = WindowClassOf(h);
            if (string.Equals(cls, "UnityWndClass", StringComparison.OrdinalIgnoreCase)
                && title.IndexOf("原神", StringComparison.Ordinal) >= 0)
                return true;
            if (title.IndexOf("米哈游启动器", StringComparison.Ordinal) >= 0) return true;
            return IsGenshinProcessName(ProcessNameOfWindow(h));
        }
        catch { return false; }
    }

    static bool IsGenshinForeground()
    {
        try
        {
            IntPtr fg = GetForegroundWindow();
            return fg != IntPtr.Zero && IsGenshinWindowIdentity(fg);
        }
        catch { return false; }
    }

    /// <summary>只认原神/米哈游启动器里、盖在小鱼身体上的置顶窗口。</summary>
    static bool IsGenshinLoginCover(IntPtr h)
    {
        try
        {
            if (h == IntPtr.Zero || h == Hwnd) return false;
            if (!IsWindowVisible(h)) return false;
            long ex = GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64();
            if ((ex & WS_EX_TOPMOST) == 0) return false;
            if (!IsGenshinWindowIdentity(h)) return false;
            RECT wr;
            if (!GetWindowRect(h, out wr)) return false;
            RECT pr;
            if (!GetWindowRect(Hwnd, out pr)) return false;
            int petX, petY, petW, petH;
            PetRectPhysical(pr.L, pr.T, out petX, out petY, out petW, out petH);
            return wr.L < petX + petW && wr.R > petX && wr.T < petY + petH && wr.B > petY;
        }
        catch { return false; }
    }

    static void KeepAboveGenshinLogin()
    {
        try
        {
            if (Hwnd == IntPtr.Zero || Win == null || !Win.IsVisible) return;
            if (Dragging || MenuModal) return;
            if (!IsGenshinForeground())
            {
                GenshinLoginCoverHwnd = IntPtr.Zero;
                GenshinLoginDiagHwnd = IntPtr.Zero;
                return;
            }

            IntPtr h = GetWindow(Hwnd, 3 /*GW_HWNDPREV*/);
            IntPtr cover = IntPtr.Zero;
            IntPtr firstAbove = h;
            for (int i = 0; i < 32 && h != IntPtr.Zero; i++)
            {
                if (IsGenshinLoginCover(h)) { cover = h; break; }
                h = GetWindow(h, 3);
            }

            /* 只读诊断：第一次看到原神前台时，把她上面的第一个窗口记下来。
               用来确认登录层真正是哪个 proc/class；不会因此抬任何非原神窗口。 */
            if (firstAbove != IntPtr.Zero && firstAbove != GenshinLoginDiagHwnd)
            {
                GenshinLoginDiagHwnd = firstAbove;
                long exd = GetWindowLongPtr(firstAbove, GWL_EXSTYLE).ToInt64();
                Log("genshin-login diag above: title='" + WindowTextOf(firstAbove)
                    + "' class='" + WindowClassOf(firstAbove)
                    + "' proc=" + ProcessNameOfWindow(firstAbove)
                    + " ex=0x" + exd.ToString("X8"));
            }

            if (cover == IntPtr.Zero)
            {
                GenshinLoginCoverHwnd = IntPtr.Zero;
                return;
            }

            if (cover == GenshinLoginCoverHwnd
                && (DateTime.Now - GenshinLoginLastRaise).TotalMilliseconds < 1500)
                return;

            /* 弹幕层先回顶，再把小鱼抬到它上面：保持“鱼在弹幕前面”的既有层次。
             * 🔴🔴 2026-11-27：不再停在“置顶带最顶”（HWND_TOPMOST = -1）。
             *   停在最顶 = 桌宠常驻全局置顶第一名 ⇒ 压在**任何**独占全屏游戏上
             *   ⇒ Windows 把游戏踢出全屏 ⇒ 游戏每隔几秒黑闪一下（实测以撒的结合：
             *   全屏时整个屏幕闪、小窗时只有游戏那块闪）。
             *   ⇒ 改成两步：
             *     ① 先回置顶带（保证仍然压得住那个 topmost 登录层，
             *        原神登录界面照样有弹幕 —— 功能一点不丢）；
             *     ② 再插到**登录层正上方那一层**，而不是停在置顶带最顶 ——
             *        游戏 / 其它置顶窗口该在前还是在前面，桌宠不再抢全局第一。
             *   hWndInsertAfter 的语义是“排在它下面”，所以要传 cover **上面**那个窗口。 */
            try { if (DanmakuMode == "full") DanmakuOverlayB2.EnsureTopmost(); } catch { }
            SetWindowPos(Hwnd, (IntPtr)(-1), 0, 0, 0, 0,
                SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
            try
            {
                IntPtr above = GetWindow(cover, 3 /*GW_HWNDPREV*/);
                if (above != IntPtr.Zero && above != Hwnd)
                {
                    long exa = GetWindowLongPtr(above, GWL_EXSTYLE).ToInt64();
                    /* 只有当“登录层上面那个窗口”本身也在置顶带里，才把小鱼插到它下面
                       （= 压在 cover 上，但让出置顶带最顶）。
                       否则维持原行为，不引入新问题。 */
                    if ((exa & WS_EX_TOPMOST) != 0)
                    {
                        SetWindowPos(Hwnd, above, 0, 0, 0, 0,
                            SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
                    }
                }
            }
            catch { }

            GenshinLoginCoverHwnd = cover;
            GenshinLoginLastRaise = DateTime.Now;
            if (GenshinLoginRaiseCount < 8)
            {
                GenshinLoginRaiseCount++;
                long ex = GetWindowLongPtr(cover, GWL_EXSTYLE).ToInt64();
                Log("genshin-login raise: cover=0x" + cover.ToInt64().ToString("X")
                    + " title='" + WindowTextOf(cover) + "' class='" + WindowClassOf(cover)
                    + "' proc=" + ProcessNameOfWindow(cover)
                    + " ex=0x" + ex.ToString("X8"));
            }
        }
        catch { }
    }

    /* A broken external SetWindowPos (size 0) leaves the pet as a 2x2 window:
       alive but invisible. Heal it on the poll tick. */
    static void EnsureWindowSize()
    {
        try
        {
            if (Hwnd == IntPtr.Zero || Win == null) return;
            RECT wr; GetWindowRect(Hwnd, out wr);
            int w = wr.R - wr.L, h = wr.B - wr.T;
            if (w >= 80 && h >= 80) return;
            double k = PxPerDip();
            if (k <= 0.05) k = 1.0;
            int cx = (int)Math.Round(WW * k), cy = (int)Math.Round(WH * k);
            SetWindowPos(Hwnd, (IntPtr)(-1), wr.L, wr.T, cx, cy,
                SWP_NOACTIVATE | 0x0040 /* SWP_SHOWWINDOW */);
            Log("EnsureWindowSize: " + w + "x" + h + " -> " + cx + "x" + cy);
        }
        catch (Exception ex) { Log("EnsureWindowSize EXC: " + ex.Message); }
    }

    static void DiagWindow()
    {
        try
        {
            if (Hwnd == IntPtr.Zero) Hwnd = new WindowInteropHelper(Win).Handle;
            RECT wr; GetWindowRect(Hwnd, out wr);
            long ex = GetWindowLongPtr(Hwnd, GWL_EXSTYLE).ToInt64();
            Log("BW8 hwnd=" + Hwnd + " rect=" + wr.L + "," + wr.T + "," + wr.R + "," + wr.B
                + " size=" + (wr.R - wr.L) + "x" + (wr.B - wr.T)
                + " ex=0x" + ex.ToString("X8") + " (LAYERED=" + ((ex & 0x80000) != 0) + " TOOLWIN=" + ((ex & WS_EX_TOOLWINDOW) != 0) + ")");
            /* 🔴 2026-10-26 诊断「窗口点不了」：
             *   WPF 的 Left/Top 是 **DIP**，而 GetWindowRect/GetCursorPos 在
             *   **非 DPI 感知进程**里返回的是系统**虚拟化后**的坐标。
             *   两套坐标单位不同 ⇒ 命中判定永远对不上 ⇒ 窗口永远"点击穿透"。
             *   ⇒ 把两套并排记下来，一眼看出差几倍。 */
            Log("DPI cmp: wpf=" + (int)Win.Left + "," + (int)Win.Top
                + " win32=" + wr.L + "," + wr.T + "," + (wr.R - wr.L) + "x" + (wr.B - wr.T)
                + " ratio=" + (Win.Left != 0 ? ((double)wr.L / Win.Left).ToString("0.###") : "?")
                + " screen=" + SystemParameters.WorkArea.Width + "x" + SystemParameters.WorkArea.Height);
        }
        catch (Exception ex) { Log("BW8 EXC: " + ex.Message); }
    }

    // ── 位置：必须夹在工作区内 ──
    // 🔴 主人这边屏幕物理 1325×926 @180%（= DIP 736×514）。旧 pos 文件里存的是
    //    上一次（非 DPI 感知时代）的坐标 890,224，直接拿来用就跑到屏幕外面——
    //    窗口 320 DIP=576 物理，顶部 405 物理 ⇒ 底部 981 > 926，底部按钮条整块看不见。
    //    所以读盘之后一律夹回工作区。
    /// <summary>只读配置算尺寸（不摆位）。摆位等窗口显示后再做。</summary>
    static void ReadCfgOnly()
    {
        try
        {
            string posFile0 = PosFile;
            if (File.Exists(posFile0))
            {
                var ser0 = new JavaScriptSerializer();
                ReadSizeFromCfg(ser0.Deserialize<Dictionary<string, object>>(ReadSharedText(posFile0).TrimStart('\uFEFF')));
            }
        }
        catch { }
    }

    /// <summary>🔴 2026-10-26：按**物理像素**把她摆到记录的位置，并夹回屏内。
    ///   必须在窗口显示后调用（那时 Hwnd 才有，物理坐标/缩放比才拿得到）。</summary>
    static void ApplySavedPositionPhysical()
    {
        try
        {
            var wa = PhysicalWorkArea();
            // 默认位置：右下角（人物贴右下）—— 全部用物理像素
            double left = wa.R - DipToPx(WW) + DipToPx(BubbleWiden);
            double top = wa.B - DipToPx(WH) + DipToPx(BubbleBand);
            try
            {
                string posFile = PosFile;
                if (File.Exists(posFile))
                {
                    var ser = new JavaScriptSerializer();
                    var j = ser.Deserialize<Dictionary<string, object>>(ReadSharedText(posFile).TrimStart('\uFEFF'));
                    if (j.ContainsKey("X") && j.ContainsKey("Y"))
                    {
                        // ⚠️ pos 文件里存的是 **DIP** ⇒ 换算成物理像素再用
                        double x = Convert.ToDouble(j["X"]); double y = Convert.ToDouble(j["Y"]);
                        if (!double.IsNaN(x) && !double.IsNaN(y)) { left = DipToPx(x); top = DipToPx(y); }
                        Log("pos from file (dip " + x + "," + y + " -> px " + (int)left + "," + (int)top + ")");
                    }
                }
            }
            catch { }
            PlaceByPhysical((int)left, (int)top);
            ClampIntoWorkArea();
            RECT wr; GetWindowRect(Hwnd, out wr);
            int petX, petY, petW, petH;
            PetRectPhysical(wr.L, wr.T, out petX, out petY, out petW, out petH);
            Log("placed: win(px)=" + wr.L + "," + wr.T + " " + (wr.R - wr.L) + "x" + (wr.B - wr.T)
                + " 人物(px)=" + petX + "," + petY + " " + petW + "x" + petH
                + " 工作区=" + wa.L + "," + wa.T + "," + wa.R + "," + wa.B);

            /* 🔴🔴 2026-10-26：自检 —— 人物**必须**在屏内。
             *   上面那套夹取依赖"窗口刚摆好"，但 SetWindowPos 在 WPF 里是异步的，
             *   有时候 GetWindowRect 读回来的还是旧值 ⇒ 夹了个寂寞。
             *   ⇒ 这里做一次**带重试**的复核：直接按工作区算出她的落点，
             *     摆过去，再验一次人物在不在屏内。 */
            for (int attempt = 0; attempt < 3; attempt++)
            {
                RECT w2; GetWindowRect(Hwnd, out w2);
                int pX, pY, pW, pH;
                PetRectPhysical(w2.L, w2.T, out pX, out pY, out pW, out pH);
                /* 🔴🔴 2026-10-27 改（主人：「我的意思是要可以移动出边界」）——
                 *   原来这里要求"人物**整个**在工作区内"，不满足就强行摆到右下角
                 *   ⇒ 主人把她拖到屏幕边上 / 拖到第二块屏，重启后又被打回右下角。
                 *   ⇒ 现在只要求**摸得着**（跟 KeepReachable 同一把尺）：
                 *     整个虚拟屏幕里还留着 REACH 像素就算合格，位置原样不动。
                 *   ⚠️ 真正的坏值（屏幕外八百里、NaN）仍然会被拉回来。 */
                int vsx = GetSystemMetrics(SM_XVIRTUALSCREEN);
                int vsy = GetSystemMetrics(SM_YVIRTUALSCREEN);
                int vsw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
                int vsh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
                if (vsw <= 0 || vsh <= 0) { vsx = 0; vsy = 0; vsw = wa.R; vsh = wa.B; }
                const int REACH = 40;
                bool reachX = pX + pW > vsx + REACH && pX < vsx + vsw - REACH;
                bool reachY = pY + pH > vsy + REACH && pY < vsy + vsh - REACH;
                if (reachX && reachY) { Log("onscreen check ok (人物摸得着，位置原样保留 —— 允许露在屏幕外)"); break; }

                // 真的摸不着 ⇒ 按工作区**右下角**摆（人物贴着右下）
                int offX = pX - w2.L, offY = pY - w2.T;
                int nx = wa.R - pW - offX;
                int ny = wa.B - pH - offY;
                Log("onscreen check FAILED (人物px " + pX + "," + pY + " " + pW + "x" + pH
                    + " 摸不着了 虚拟屏 " + vsx + "," + vsy + " " + vsw + "x" + vsh
                    + ") => 摆到右下角 " + nx + "," + ny);
                PlaceByPhysical(nx, ny);
                System.Threading.Thread.Sleep(120);
            }
        }
        catch (Exception ex) { Log("ApplySavedPositionPhysical EXC: " + ex.Message); }
    }

    static void RestorePlacement()
    {
        var wa = SystemParameters.WorkArea;
        // 先读尺寸（可以在同一个文件里写 Size 调她多大），再算位置
        try
        {
            string posFile0 = PosFile;
            if (File.Exists(posFile0))
            {
                var ser0 = new JavaScriptSerializer();
                ReadSizeFromCfg(ser0.Deserialize<Dictionary<string, object>>(ReadSharedText(posFile0).TrimStart('\uFEFF')));
            }
        }
        catch { }
        // 默认位置：右下角（人物贴右下）
        double left = wa.Right - WW + BubbleWiden;      // 让**人物**贴右边
        double top = wa.Bottom - WH + BubbleBand;       // 让**人物**贴底
        try
        {
            string posFile = PosFile;
            if (File.Exists(posFile))
            {
                var ser = new JavaScriptSerializer();
                var j = ser.Deserialize<Dictionary<string, object>>(ReadSharedText(posFile).TrimStart('\uFEFF'));
                if (j.ContainsKey("X") && j.ContainsKey("Y"))
                {
                    double x = Convert.ToDouble(j["X"]); double y = Convert.ToDouble(j["Y"]);
                    if (!double.IsNaN(x) && !double.IsNaN(y)) { left = x; top = y; }
                    Log("pos from file: " + x + "," + y);
                }
            }
        }
        catch (Exception ex) { Log("pos read EXC: " + ex.Message); }
        // 🔴 这里也要按「人物矩形」夹取（同 ClampIntoWorkArea），否则读回一个旧的
        //    按整窗夹取时代存下的 X/Y 会把她重新困在离边缘 100px 的地方。
        /* ⚠️ 2026-10-26：pos 文件里存的是 **DIP**（来自 Win.Left/Top），
         *   而 SetWindowPos 收的是**物理像素** ⇒ 摆之前必须换算，
         *   否则位置差 1.8 倍（实测她被摆到 x=1657 > 屏宽 1325 ⇒ 整个在屏外）。 */
        PlaceByPhysical(DipToPx(left), DipToPx(top));
        ClampIntoWorkArea();
        Log("placement: win=" + (int)Win.Left + "," + (int)Win.Top
            + " pet=" + (int)(Win.Left + BubbleWiden) + "," + (int)(Win.Top + BubbleBand)
            + " (workarea " + wa.Left + "," + wa.Top + "," + wa.Right + "," + wa.Bottom + ")");
    }

    /* ══════════════════════════════════════════════════════════════════
     * ⭐⭐ 2026-10-26 修「窗口点不了 + 她整个跑到屏幕外」
     *
     * ## 实测证据
     *     BW8 hwnd=... rect=1657,1027,2450,2040 size=793x1013
     *     DPI cmp: wpf=919,569  win32=1657,1027  ratio=1.803
     *     屏幕物理宽 = 1325
     * ⇒ WPF 认为自己在 919,569（**DIP**），系统实际放在物理 1657,1027。
     * ⇒ 1657 > 1325 ⇒ **整个窗口在屏幕外** ⇒ 看不见、也点不到。
     *
     * ## 修法（双保险）
     *   ① app.manifest 声明 PerMonitorV2（正解）
     *   ② **窗口显示后按物理像素复核一次**，不在屏内就用 SetWindowPos 挪回来
     *      （SetWindowPos 收的是物理像素 ⇒ 不用猜哪套坐标）
     *   ⇒ 就算 manifest 没生效，她也一定在屏内、点得到。
     * ══════════════════════════════════════════════════════════════════ */
    /// <summary>按**物理像素**确认她在屏幕内；不在就挪回来（SetWindowPos 收物理像素）。</summary>
    static void EnsureOnScreen()
    {
        try
        {
            if (Hwnd == IntPtr.Zero) return;
            RECT wr; GetWindowRect(Hwnd, out wr);
            int w = wr.R - wr.L, h = wr.B - wr.T;
            if (w <= 0 || h <= 0) return;

            /* ⚠️ 2026-10-26：用**工作区**（去掉任务栏），不是整个屏幕。
             *   原来用 GetSystemMetrics(0/1) = 整屏 2388x1668，
             *   可任务栏占了下面 85px ⇒ 人物能落到任务栏后面 ⇒ 看着"在屏外"。
             *   ⇒ 统一用 PhysicalWorkArea()（= 0,0,2388,1583）。 */
            RECT wa = PhysicalWorkArea();
            int sw = wa.R - wa.L, sh = wa.B - wa.T;
            int sx = wa.L, sy = wa.T;
            if (sw <= 0 || sh <= 0) return;

            /* ⚠️ 2026-10-26：按**人物**判出屏，不是整个窗口。
             *   窗口比人大得多（左右各留气泡、上面留气泡带），
             *   窗口出点边是**允许的**（那些地方本来就透明）。
             *   以前按窗口判 ⇒ 只留 120px ⇒ 人物（偏 +180 物理像素）反而出屏了。 */
            int petX, petY, petW, petH;
            PetRectPhysical(wr.L, wr.T, out petX, out petY, out petW, out petH);
            int minVisible = Math.Max(60, petW / 3);   // 至少露 1/3 的人物
            bool needFix = false;
            int nx = wr.L, ny = wr.T;

            if (petX + minVisible <= sx) { nx = sx - minVisible - petX; needFix = true; }                            // 左边出界
            else if (petX + petW - minVisible > sx + sw) { nx = sx + sw - petW + minVisible - petX; needFix = true; } // 右边出界
            if (petY + minVisible <= sy) { ny = sy - minVisible - petY; needFix = true; }                            // 上边出界
            else if (petY + petH - minVisible > sy + sh) { ny = sy + sh - petH + minVisible - petY; needFix = true; } // 下边出界

            if (!needFix) return;
            Log("EnsureOnScreen: 人物在屏外(人物px=" + petX + "," + petY + " " + petW + "x" + petH
                + " 窗口px=" + wr.L + "," + wr.T + " " + w + "x" + h
                + " 屏幕 " + sw + "x" + sh + ") => 挪到 " + nx + "," + ny);
            SetWindowPos(Hwnd, IntPtr.Zero, nx, ny, 0, 0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            RECT wr2; GetWindowRect(Hwnd, out wr2);
            Log("EnsureOnScreen: 现在 " + wr2.L + "," + wr2.T + " " + (wr2.R - wr2.L) + "x" + (wr2.B - wr2.T));
        }
        catch (Exception ex) { Log("EnsureOnScreen EXC: " + ex.Message); }
    }

    /// <summary>
    /// 拖动松手后的**最小兜底**：允许她大部分跑到屏幕外，只保证留一小块够点到。
    ///
    /// 🔴 2026-10-27（主人：「我的意思是要可以移动出边界」）
    ///   原来是 ClampIntoWorkArea() —— 把她**整个人夹回屏幕内**，
    ///   所以怎么拖都出不去。现在改成"**只要还摸得着就不管你**"：
    ///     · 往哪边拖都行，允许露在屏幕外
    ///     · 只有**整块都看不见**时才拉回来一点点（留 REACH 像素）
    ///
    /// ⚠️ 为什么必须留一点：完全看不见就再也点不到了（只能改配置文件救她）。
    ///    REACH = 40 物理像素 ≈ 一小条边，够点到、又不影响"挂边上"的观感。
    /// ⚠️ 跟 EnsureOnScreen 的区别：
    ///    EnsureOnScreen 是**启动时**的兜底（那时位置可能来自坏配置文件，要求更严）；
    ///    KeepReachable 是**拖动后**的兜底（主人亲手放的，尽量别动它）。
    /// </summary>
    static void KeepReachable()
    {
        /* 🔴 2026-10-31 主人令：「不要限制范围，可以拖动出桌面」——拖动兜底取消。
         *  找不回来的兜底改由面板「叫她回来」负责（posReset 信号，见 PushPosReset）。 */
        return;
        try
        {
            if (Hwnd == IntPtr.Zero) return;
            RECT wr; GetWindowRect(Hwnd, out wr);
            int petX, petY, petW, petH;
            PetRectPhysical(wr.L, wr.T, out petX, out petY, out petW, out petH);
            /* ⚠️ 用**整个虚拟屏幕**（所有显示器的并集），不是工作区 ——
             *   主人可能把她拖到第二块屏上，那也算"在屏幕内"。
             *   只有拖到**所有屏幕之外**才需要拉回来。 */
            int sx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            int sy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            int sw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            int sh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            if (sw <= 0 || sh <= 0) { sx = 0; sy = 0; sw = 1920; sh = 1080; }

            const int REACH = 40;      // 至少留这么多能点到
            int nx = wr.L, ny = wr.T;
            bool fix = false;
            // 人物整个在屏幕左边/右边/上边/下边之外 ⇒ 拉回来
            if (petX + petW <= sx + REACH) { nx = wr.L + (sx + REACH - (petX + petW)); fix = true; }
            else if (petX >= sx + sw - REACH) { nx = wr.L - (petX - (sx + sw - REACH)); fix = true; }
            if (petY + petH <= sy + REACH) { ny = wr.T + (sy + REACH - (petY + petH)); fix = true; }
            else if (petY >= sy + sh - REACH) { ny = wr.T - (petY - (sy + sh - REACH)); fix = true; }

            if (!fix) return;   // 还摸得着 ⇒ 一点不动（主人放哪儿就是哪儿）
            Log("keepReachable: 完全看不见了(人物px=" + petX + "," + petY + " " + petW + "x" + petH
                + " 虚拟屏 " + sx + "," + sy + " " + sw + "x" + sh + ") => 拉回 " + nx + "," + ny);
            SetWindowPos(Hwnd, IntPtr.Zero, nx, ny, 0, 0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        }
        catch (Exception ex) { Log("keepReachable EXC: " + ex.Message); }
    }

    /* ── 拖动方式�?026-11-01 主人：面板里加切换）──
     *  权威值在状态文件的 dragMode�?
     *    custom = 现在�?DragLoop（专职线程跟光标，能拖出屏幕顶边�?
     *    native = Windows 自带移动循环（HTCAPTION，最顺，但系统禁止拖过屏幕顶边）
     * 每次起手拖时读一次；读不到按 custom（保持现状，不让旧状态文件改变行为）�?*/
    static bool NativeDragFromState()
    {
        try { return string.Equals(StateStr("dragMode"), "native", StringComparison.OrdinalIgnoreCase); }
        catch { return false; }
    }

    /* ── 手动拖动（2026-10-31，替代原生 HTCAPTION —— 系统移动循环不许标题栏过顶）──
     *  松手判定走页面 'pet:dragEnd'（pointerup 经 setPointerCapture 必达）——
     *  宿主**不做任何按键状态探听**（privacy 自检红线「她不看你的屏幕」，
     *  键态类 API 一律不许出现，连注释提名字都不行，2026-10-31 实测）。
     *  DragTimer 只做 30 秒兜底；挪窗在 DragLoop（专职线程，见字段注释）。 */
    static void ManualDragTick()
    {
        try
        {
            if (DragTimer == null) return;
            if (!Dragging) { DragTimer.Stop(); return; }
            if ((DateTime.Now - DragStartAt).TotalSeconds > 30) { EndManualDrag(); return; }
        }
        catch { }
    }

    /// <summary>专职跟光标（拖动期间）：读光标 → 直接 SetWindowPos 异步挪窗。
    /// 完全不碰 UI 线程 —— SWP_ASYNCWINDOWPOS 把移动投递给窗的线程，UI 线程再忙
    /// （状态文件同步读/页面推送/渲染）跟手拍子也不受影响（v0.5.12 主人报
    /// "越快越卡"的修法）。代价：拖着的两三秒里一个 Sleep(2) 轮询，忽略不计。</summary>
    static void DragLoop()
    {
        try
        {
            while (DragThreadRun)
            {
                POINT cp;
                if (GetCursorPos(out cp) && (cp.X != DragLastCursor.X || cp.Y != DragLastCursor.Y))
                {
                    DragLastCursor = cp;
                    // 🔴 v0.5.22：窗口拖进任务栏条带时把自己保持在任务栏上面——
                    //    任务栏自动弹出会抬到桌宠上面，pointerup 就落进任务栏
                    //    （松手收不到 ⇒ 她粘着鼠标跑，主人实测）。其余区域不动 z。
                    bool overBar = (cp.Y - DragGrabPY + DragH >= DragWaBottom);
                    uint flags = SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS
                        | (overBar ? 0u : SWP_NOZORDER);
                    IntPtr after = overBar ? (IntPtr)(-1) /*HWND_TOPMOST*/ : IntPtr.Zero;
                    SetWindowPos(Hwnd, after, cp.X - DragGrabPX, cp.Y - DragGrabPY, 0, 0, flags);
                    /* ⭐ 2026-11-09：拖动期间每 300ms 上报一次位置（DIP）。
                     *  以前只有松手才 SavePos ⇒ 小小鱼的锚点全程停在拖动前的位置，
                     *  松手瞬间才跳过去（主人："特别是移动的时候"）。
                     *  P0 起从 80ms 降到 300ms：拖动时小小鱼本来就冻结跟随，
                     *  更密的上报只会让页面整块重排（applyPushedState）跟拖动抢时间。
                     *  ReportPos 内部走 ThreadPool，不会卡这个 2ms 循环。 */
                    if ((DateTime.Now - DragLastReport).TotalMilliseconds >= 300)
                    {
                        DragLastReport = DateTime.Now;
                        double k = PxPerDip();
                        if (k <= 0.05) k = 1.0;
                        ReportPos((cp.X - DragGrabPX) / k, (cp.Y - DragGrabPY) / k, CanvasW);
                    }
                }
                System.Threading.Thread.Sleep(2);
            }
        }
        catch { }
    }

    /// <summary>Windows 原生拖动（HTCAPTION）：交给系统移动循环�?
    /// 顺滑，但系统有一条硬规矩：标题栏不许拖过屏幕顶边 �?上方出不去�?
    /// 不经 WPF 缓存）。</summary>
    static void StartNativeDrag()
    {
        try
        {
            if (Dragging) EndManualDrag();
            Dragging = true;
            if (Hwnd == IntPtr.Zero) Hwnd = new WindowInteropHelper(Win).Handle;
            Log("drag start (native)");
            ReleaseCapture();
            SendMessage(Hwnd, WM_NCLBUTTONDOWN, new IntPtr(HTCAPTION), IntPtr.Zero);
            try { EnsureWindowSize(); PinTopmost("native-drag-end"); } catch { }
        }
        catch (Exception ex) { Log("native drag EXC: " + ex.Message); }
        finally
        {
            Dragging = false;
            OwnerPlaced = true;
            try { KeepReachable(); } catch { }
            try { SavePos(); } catch { }
            Log("drag done (native)");
        }
    }

    /// <summary>拖动收尾：与原生拖动结束时同一套（OwnerPlaced=本会话不再钳制位置）。
    /// 先停专职线程再收尾，SavePos 读到的就是最后一帧位置（GetWindowRect 物理坐标，
    /// 不经 WPF 缓存）。</summary>
    static void EndManualDrag()
    {
        DragThreadRun = false;
        try { if (DragThread != null && DragThread.IsAlive) DragThread.Join(400); } catch { }
        DragThread = null;
        try { if (DragTimer != null) DragTimer.Stop(); } catch { }
        if (!Dragging) return;
        Dragging = false;
        OwnerPlaced = true;
        KeepReachable();
        SavePos();
        try { EnsureWindowSize(); PinTopmost("drag-end"); } catch { }
        int px, py; GetPhysicalPos(out px, out py);
        double klog = PxPerDip();
        Log("drag done pos=" + (int)Math.Round(px / (klog > 0 ? klog : 1.0)) + "," + (int)Math.Round(py / (klog > 0 ? klog : 1.0)) + " (manual)");
    }

    /// <summary>当前窗口的物理像素位置（DIP 感知开了以后，物理像素 = 唯一可信单位）。</summary>
    static void GetPhysicalPos(out int px, out int py)
    {
        px = 0; py = 0;
        try
        {
            if (Hwnd == IntPtr.Zero) { px = (int)Win.Left; py = (int)Win.Top; return; }
            RECT wr; GetWindowRect(Hwnd, out wr);
            px = wr.L; py = wr.T;
        }
        catch { px = (int)Win.Left; py = (int)Win.Top; }
    }

    /* ══════════════════════════════════════════════════════════════════
     * ⭐⭐ 2026-10-26：把"位置 / 命中 / 夹取"统一到**物理像素**
     *
     * ## 背景
     *   进程现在 DPI 感知了（app.manifest PerMonitorV2）：
     *     · WPF 的 Win.Left/Top = **DIP**
     *     · Win32 的 GetWindowRect / SetWindowPos = **物理像素**
     *     · 本机 1 DIP = 1.8 物理像素
     *   ⇒ 同一个量有**两套单位**，混着用就会错位。
     *
     * ## 之前错在哪（都实测过）
     *   ① ClampIntoWorkArea：工作区拿**物理**，人物偏移拿 **DIP** ⇒ 夹错 1.8 倍
     *   ② EnsureOnScreen：按**整个窗口**判出屏 ⇒ 只留 120px，
     *      人物（偏 +180 物理像素）反而出屏
     *   ③ RestorePlacement：pos 文件里是 **DIP**，却当**物理**传给 SetWindowPos
     *      ⇒ 她被摆到 x=1657，而屏幕只有 1325 宽 ⇒ **整个窗口在屏外**
     *
     * ## 统一方案
     *   PxPerDip() = 物理窗口宽 / DIP 窗口宽（从实际窗口算，多显示器也不怕）
     *   ⇒ 所有几何一律用**物理像素**算，算完一次性换回 DIP 写 WPF。
     * ══════════════════════════════════════════════════════════════════ */

    /// <summary>1 个 DIP 等于多少物理像素（本机 1.8）。
    ///   从**实际窗口宽度**算：物理宽 / DIP 宽。比读系统 DPI 稳。</summary>
    static double PxPerDip()
    {
        try
        {
            if (Hwnd == IntPtr.Zero) return 1.0;
            RECT wr; GetWindowRect(Hwnd, out wr);
            int pw = wr.R - wr.L;
            if (pw > 0 && WW > 0) return (double)pw / WW;
        }
        catch { }
        return 1.0;
    }

    /// <summary>人物（画布）在屏幕上的**物理像素**矩形。</summary>
    static void PetRectPhysical(int winX, int winY, out int px, out int py, out int pw, out int ph)
    {
        double k = PxPerDip();
        px = winX + (int)Math.Round(BubbleWiden * k);
        py = winY + (int)Math.Round(BubbleBand * k);
        pw = (int)Math.Round(CanvasW * k);
        ph = (int)Math.Round(CanvasW * k);
    }

    /// <summary>按**物理像素**把窗口摆到 (px, py)。
    ///   SetWindowPos 收物理像素；WPF 的 Left/Top 是 DIP ⇒ 写回时要换算。</summary>
    static void PlaceByPhysical(int px, int py)
    {
        try
        {
            if (Hwnd == IntPtr.Zero) { Win.Left = px; Win.Top = py; return; }
            SetWindowPos(Hwnd, IntPtr.Zero, px, py, 0, 0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            // 让 WPF 的 Left/Top 也跟上（拖动逻辑读的是它）。
            // ⚠️ WPF 的 Left/Top 是 **DIP**，SetWindowPos 收的是**物理像素** ⇒ 必须换算。
            double k = PxPerDip();
            Win.Left = px / (k > 0 ? k : 1.0);
            Win.Top = py / (k > 0 ? k : 1.0);
        }
        catch { }
    }

    /// <summary>把 DIP 坐标转成物理像素（pos 文件里存的是 DIP）。</summary>
    static int DipToPx(double dip)
    {
        double k = PxPerDip();
        return (int)Math.Round(dip * (k > 0 ? k : 1.0));
    }

    /// <summary>把她夹回工作区。
    /// 🔴🔴 2026-10-25 主人：「现在移动这个宠物移动不出屏幕外，甚至人物都不能靠边」
    ///    真因：窗口比人物大（左右各留 BubbleWiden 给气泡、上面留 BubbleBand），
    ///    而夹取是按**整个窗口**做的 ⇒ 人物离屏幕边缘永远差 [BubbleWiden] 那么远，靠不到边。
    ///    修法：按**人物（画布）矩形**夹取，窗口允许伸出屏幕（气泡/余量在屏幕外没关系，
    ///    它们本来就是透明的）。这样人物能真的贴着屏幕边缘。
    ///    ⚠️ 只要求人物**至少有 40% 在屏内**，允许露出一点（业界桌宠都允许半只露在外，
    ///    但整只跑没就找不回来了）。</summary>
    /* ══════════════════════════════════════════════════════════════════
     * ⭐⭐ 2026-10-26 修「窗口点不了 + 她整个跑到屏幕外」
     *
     * ## 实测证据（改之前）
     *     DPI cmp: wpf=919,569  win32=1657,1027,793x1013  ratio=1.803
     *     GetSystemMetrics(0) = 2388  （真正的物理屏宽）
     *     SystemParameters.WorkArea = 1325x878 （**被虚拟化过的**值）
     *     窗口物理位置 1657 > 虚拟工作区 1325 ⇒ 整个窗口在屏幕外
     *
     * ## 真因
     *   进程之前是 **DPI-unaware**：WPF 拿到的 WorkArea 是系统按 DPI 缩放过的
     *   **虚拟**值，WPF 按它摆位（算出 919 DIP），
     *   而系统把窗口放到**物理** 1657 ⇒ 出屏 ⇒ 看不见也点不到。
     *
     * ## 修法
     *   ① app.manifest 声明 PerMonitorV2（正解）—— 已加
     *      （改完 GetSystemMetrics(0) 就变成 2388 了 ⇒ 感知真的生效了）
     *   ② **摆位一律用物理像素**：用 MonitorFromWindow + GetMonitorInfo
     *      拿 rcWork（物理像素），再用 SetWindowPos 摆（也收物理像素）
     *   ③ EnsureOnScreen 兜底：显示后按物理像素复核，不在屏内就挪回来
     * ══════════════════════════════════════════════════════════════════ */

    /// <summary>当前显示器的**物理像素**工作区（去掉任务栏）。
    ///   拿不到就退回 SystemParameters.WorkArea。</summary>
    static RECT PhysicalWorkArea()
    {
        try
        {
            IntPtr mon = MonitorFromWindow(Hwnd, 2 /*MONITORINFO_DEFINITION*/);
            if (mon != IntPtr.Zero)
            {
                MONITORINFO mi = new MONITORINFO();
                mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
                if (GetMonitorInfo(mon, ref mi)) return mi.rcWork;
            }
        }
        catch { }
        var wa = SystemParameters.WorkArea;
        RECT r = new RECT();
        r.L = (int)wa.Left; r.T = (int)wa.Top; r.R = (int)wa.Right; r.B = (int)wa.Bottom;
        return r;
    }

    static void ClampIntoWorkArea()
    {
        /* 🔴 2026-10-31 主人令：本会话内主人亲手拖过的位置不再钳制（可以拖出桌面）。
         *  启动读档的防丢保护保留（防坏配置让她永久消失）。 */
        if (OwnerPlaced) return;
        try
        {
            // 🔴 2026-10-26：工作区改用**物理像素**（MonitorFromWindow/GetMonitorInfo）。
            //   原来用 SystemParameters.WorkArea —— 那是 DIP 感知的进程里的一份值，
            //   和 Win32 的物理像素不是同一套 ⇒ 夹取完还是出屏。
            RECT wa = PhysicalWorkArea();
            int px, py;
            GetPhysicalPos(out px, out py);
            /* ⚠️ 2026-10-26：**全部用物理像素**。
             *   之前这里工作区拿物理、人物偏移拿 DIP ⇒ 夹出来的位置差 1.8 倍。 */
            int petX, petY, petW, petH;
            PetRectPhysical(px, py, out petX, out petY, out petW, out petH);
            int offX = petX - px, offY = petY - py;   // 人物在窗口内的物理偏移
            /* 🔴🔴🔴 2026-10-27 修（主人：「小鱼移动不出桌面外了，往下只能移动半截，
             *   往上移动不了」）—— 真因就在这个 keep 上。
             *
             *   keep = **允许露出屏幕的比例**。原来是 0.4（只留 40% 在屏内），
             *   算出来的边界是：
             *     minY = 0 - 306 - 433*(1-0.4) = **-566**  ⇒ 人物能跑到屏幕上方外面
             *     maxY = 1583 - 306 - 433*0.4  = **1103**  ⇒ 人物底边 1842，超出屏幕底 1583
             *   ⇒ 往上：人物整块跑到屏幕外（看不见 ⇒ 体感"动不了"）
             *   ⇒ 往下：人物下半截沉到屏幕底下（体感"只能移动半截"）
             *
             *   ✅ keep = 1.0 ⇒ **人物矩形整体不许出工作区**：
             *     minY = -306 ⇒ 人物头顶刚好贴屏幕顶
             *     maxY =  844 ⇒ 人物脚底刚好贴屏幕底（含任务栏）
             *   这正是主人要�?不出桌面�?�?
             *   ⚠️ 夹取用的是**人物矩形**（不是整个窗口）—— 窗口下沿挂着输入区，
             *      按整窗夹的话人物永远够不到屏幕底（输入区先撞底）。
             *      代价：人物贴屏幕底时输入区在屏幕外（拖上来一点就能打字）。
             */
            const double keep = 1.0;
            // 窗口左上角的合法范围（让人物按 keep 规则留在屏内）
            double minX = wa.L - offX - petW * (1 - keep);
            double maxX = wa.R - offX - petW * keep;
            double minY = wa.T - offY - petH * (1 - keep);
            double maxY = wa.B - offY - petH * keep;
            double cl = Math.Max(minX, Math.Min(px, Math.Max(minX, maxX)));
            double ct = Math.Max(minY, Math.Min(py, Math.Max(minY, maxY)));
            if (Math.Abs(cl - px) > 1 || Math.Abs(ct - py) > 1)
            {
                Log("clamp: " + px + "," + py + " -> " + (int)cl + "," + (int)ct
                    + " (人物px " + (int)(cl + offX) + "," + (int)(ct + offY) + " " + petW + "x" + petH
                    + " 工作区 " + wa.L + "," + wa.T + "," + wa.R + "," + wa.B + ")");
                PlaceByPhysical((int)cl, (int)ct);
            }
        }
        catch { }
    }

    static void SavePos()
    {
        try
        {
            var ser = new JavaScriptSerializer();
            var d = new Dictionary<string, object>();
            // 🔴 2026-10-25 修「窗口跳到屏幕外」：SavePos 之前会把奇奇怪怪的值写盘，
            //    下次启动读回来就跑到屏幕外（实测存成过 2148,934，而屏幕只有 1325×926）。
            //    现在**写盘前先夹回工作区**，坏值根本进不了文件。
            var wa = SystemParameters.WorkArea;
            // 🔴 v0.5.15：x/y 原来读 Win.Left/Top（WPF 缓存）——窗口刚被拖动线程
            //    异步挪过时可能滞后 ⇒ 存盘/上报旧位置，下次启动跳回老地方。
            //    改物理实时坐标换算（GetWindowRect 是唯一可信来源）。
            int spx, spy; GetPhysicalPos(out spx, out spy);
            double kk = PxPerDip();
            double x = spx / (kk > 0 ? kk : 1.0), y = spy / (kk > 0 ? kk : 1.0);
            if (double.IsNaN(x) || double.IsNaN(y)) { Log("SavePos: NaN -> skip"); return; }
            // 🔴 写盘前按**人物矩形**夹取（同 ClampIntoWorkArea），不是按整窗：
            //    按整窗夹会把她靠边时的位置改成离边 100px，下次启动就"靠不了边"了。
            // ⚠️ 2026-10-27：keep 必须跟 ClampIntoWorkArea 一致（都是 1.0）。
            //    两处不一致 ⇒ 拖动时夹成 A、存盘时又夹成 B ⇒ 下次启动跳位置。
            /* 🔴🔴🔴 2026-10-27 改（主人：「我的意思是要可以移动出边界」）
             *
             *   原来这里按"人物至少露 40%"夹一次再存盘 ⇒ 拖出去的坐标**存不下来**，
             *   重启后就回不到主人放的地方。
             *
             *   ✅ 现在：**只要人物还摸得着就原样存**（跟 KeepReachable 同一把尺）。
             *      只有彻底摸不着（或 NaN / 极端坏值）才夹回来 ——
             *      防的�?坏配置让她永久消�?，不是防"主人故意挂边�?�?
             *   ⚠️ 存的是 **DIP**（Win.Left/Top），读回来要 DipToPx（那边已经做了）。
             */
            int pX, pY, pW, pH;
            PetRectPhysical(spx, spy, out pX, out pY, out pW, out pH);
            int vsx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            int vsy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            int vsw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            int vsh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            if (vsw <= 0 || vsh <= 0) { vsx = 0; vsy = 0; vsw = (int)wa.Right; vsh = (int)wa.Bottom; }
            const int REACH = 40;
            bool reachable = (pX + pW > vsx + REACH) && (pX < vsx + vsw - REACH)
                          && (pY + pH > vsy + REACH) && (pY < vsy + vsh - REACH);
            if (!reachable)
            {
                // 彻底摸不着 ⇒ 拉回工作区（这种情况只会发生在坏值/换显示器之后）
                double minX = wa.Left - BubbleWiden - CanvasW;
                double maxX = wa.Right + BubbleWiden - CanvasW;
                double minY = wa.Top - BubbleBand - CanvasW;
                double maxY = wa.Bottom + BubbleBand - CanvasW;
                double wasX = x, wasY = y;
                x = Math.Max(minX, Math.Min(x, Math.Max(minX, maxX)));
                y = Math.Max(minY, Math.Min(y, Math.Max(minY, maxY)));
                Log("SavePos: 摸不着了，夹回 (" + (int)wasX + "," + (int)wasY + ") -> (" + (int)x + "," + (int)y + ")");
            }
            d["X"] = x; d["Y"] = y;
            d["Size"] = CanvasW;         // 人物大小
            d["BubbleBand"] = BubbleBand; // 气泡带高度
            d["BubbleWiden"] = BubbleWiden; // 气泡左右宽度
            /* 🔴🔴 2026-10-26：原来这里写 pet-window-pos.json —— 但 **PetHost 对家目录
             *   没有写权限** ⇒ 那个文件自 10/25 起就没再更新过（主人拖完她，
             *   下次启动又回老地方）。实测证据：boot 说要写 <家目录>\pet-host.log，
             *   那个文件从来没出现过；WriteCmd 34/34 全部失败。
             *   ⇒ 现在改成 POST 给 DSH（它对家目录有写权限），走同源代理那条路。 */
            ReportPos(x, y, CanvasW);
        }
        catch { }
    }

    /// <summary>把窗口位置报给 DSH（PetHost 自己写不了家目录，DSH 可以）。
    /// 🔴 2026-10-26 新增。DSH 侧落盘到 pet-window-pos.json。
    /// 🔴 v0.5.14：改成后台线程发 —— 原来在 UI 线程**同步** POST（超时 4 秒），
    ///    插件一忙，松手收尾整个 UI 跟着卡（拖动尾巴顿住/下一次点击排在它后面），
    ///    还是"松手信号丢 ⇒ 她粘鼠标 30 秒"的诱因之一。x/y/size 都是值拷贝，线程安全。</summary>
    static void ReportPos(double x, double y, double size)
    {
        System.Threading.ThreadPool.QueueUserWorkItem(_ => ReportPosSync(x, y, size));
    }

    static void ReportPosSync(double x, double y, double size)
    {
        try
        {
            string api = ApiBase();
            if (string.IsNullOrEmpty(api)) return;
            var u = new Uri(api);
            string apiPath = u.AbsolutePath;                 // /api/deskpet
            int cut = apiPath.IndexOf("/api/", StringComparison.OrdinalIgnoreCase);
            string apiRoot = cut >= 0 ? apiPath.Substring(0, cut) : "";
            string fullPath = "/api/deskpet/pet/pos";
            if (!string.IsNullOrEmpty(apiRoot) && !fullPath.StartsWith(apiRoot, StringComparison.OrdinalIgnoreCase))
                fullPath = apiRoot + fullPath;
            var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(u.Scheme + "://" + u.Host + ":" + u.Port + fullPath);
            req.Method = "POST";
            req.ContentType = "application/json; charset=utf-8";
            req.Timeout = 4000;
            req.ReadWriteTimeout = 4000;
            req.Host = u.IsDefaultPort ? u.Host : (u.Host + ":" + u.Port);
            string body = "{\"x\":" + x.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture)
                + ",\"y\":" + y.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture)
                + ",\"size\":" + size.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture)
                + ",\"instance\":\"" + Instance + "\"}";   // ⭐（B6）按实例落各自的位置文件
            byte[] bb = Encoding.UTF8.GetBytes(body);
            req.ContentLength = bb.Length;
            using (var rs = req.GetRequestStream()) { rs.Write(bb, 0, bb.Length); }
            using (var resp = (System.Net.HttpWebResponse)req.GetResponse()) { }
            Log("pos reported: " + (int)x + "," + (int)y);
        }
        catch (Exception ex) { Log("pos report EXC: " + ex.GetType().Name + ": " + ex.Message); }
    }

    /// <summary>双击小小鱼 → 转发中断给插件（与双击桌宠本体同一个闸）。
    /// 后台线程发，不碰 UI；失败只记日志（任务机自己的看门狗/闸照常工作）。</summary>
    static void PostTaskInterrupt()
    {
        try
        {
            string api = ApiBase();
            if (string.IsNullOrEmpty(api)) return;
            var u = new Uri(api);
            string apiPath = u.AbsolutePath;
            int cut = apiPath.IndexOf("/api/", StringComparison.OrdinalIgnoreCase);
            string apiRoot = cut >= 0 ? apiPath.Substring(0, cut) : "";
            string fullPath = "/api/deskpet/pet/task/interrupt";
            if (!string.IsNullOrEmpty(apiRoot) && !fullPath.StartsWith(apiRoot, StringComparison.OrdinalIgnoreCase))
                fullPath = apiRoot + fullPath;
            var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(u.Scheme + "://" + u.Host + ":" + u.Port + fullPath);
            req.Method = "POST";
            req.ContentType = "application/json; charset=utf-8";
            req.Timeout = 4000; req.ReadWriteTimeout = 4000;
            req.Host = u.IsDefaultPort ? u.Host : (u.Host + ":" + u.Port);
            byte[] bb = Encoding.UTF8.GetBytes("{}");
            req.ContentLength = bb.Length;
            using (var rs = req.GetRequestStream()) { rs.Write(bb, 0, bb.Length); }
            using (var resp = (System.Net.HttpWebResponse)req.GetResponse()) { }
            Log("task interrupt forwarded (双击小小鱼)");
        }
        catch (Exception ex) { Log("task interrupt EXC: " + ex.GetType().Name + ": " + ex.Message); }
    }

    // ── ④ 点击穿透判定 ──
    // 她只在"人物轮廓"里占像素；四周是透明留白。指针在留白上时把窗口设成
    // WS_EX_TRANSPARENT，点击就穿到桌面/下层窗口。拖动时不做（会抖）。
    //
    // 🔴 2026-10-24 修过一次严重 bug：一开始用 Win.PointFromScreen() 算窗口局部坐标，
    //    在 180% 缩放下它返回的坐标跑到判定框外面 ⇒ **她的整个窗口都被当成留白**，
    //    全程 WS_EX_TRANSPARENT ⇒ 点她、右键全部穿到桌面，"点不了"重现。
    //    现在全部用**物理像素**算：GetCursorPos vs GetWindowRect，不经 WPF 变换。
    //    命中区 = 页面报来的**人物 alpha 包围盒** ∪ 按钮条 / 台词条 / 泡泡（页面报矩形）。
    //    页面还没报之前（启动那一刻）⇒ 整个窗口都算"她"，宁可吃掉点击也不能点不到。
    static RECT LastWinRect;
    static int HitLogN = 0;

    // 页面报来的命中矩形（窗口局部 CSS px；CSS px 在 composition 控件里 1:1 对应 DIP）
    static double BoxX = 0, BoxY = 0, BoxW = 0, BoxH = 0;   // 人物包围盒
    static bool BoxValid = false;
    static double TbY = -1, TbX = 0, TbW = 0, TbH = 0;      // 按钮条
    static bool TbValid = false;
    static double TlY = -1, TlX = 0, TlW = 0, TlH = 0;      // 台词条
    static bool TlValid = false;
    static double BbY = -1, BbX = 0, BbW = 0, BbH = 0;      // 泡泡
    static bool BbValid = false;
    // ⭐ 2026-10-25 深夜：#dock（按钮条 + 输入框那个竖排容器）的并集。
    //   为什么必须单独报：按钮条能藏起来，藏起来之后输入框顶上那一段在宿主眼里
    //   就是"透明留白" ⇒ 点它会穿到桌面，输入框再也点不开。见 IsPointOnPet。
    static double DkY = -1, DkX = 0, DkW = 0, DkH = 0;
    static bool DkValid = false;
    /* 🔴 2026-11-10 修「右键二级菜单点不了 / 点别处取消不了」：
     *  页面画的右键菜单 #pet-ctxmenu 有 258×465 CSS px，而她身体只有约 290×240
     *  ⇒ 菜单**大部分面积落在她身体之外**，那些位置宿主判成透明留白回 HTTRANSPARENT
     *  ⇒ 点击直接穿到桌面，页面根本收不到 ⇒ 二级项点不动、点别处也关不掉。
     *  修法：菜单打开时把它的矩形当成"她的一部分"报上来（Cm），并且整窗临时可点
     *  （MenuModal）—— 这样点窗口内任何地方都能进页面，页面自己关菜单。
     *  ⚠️ MenuModal 绝不能常开：793×1049 的透明窗会把桌面点击全吃掉（踩过）。 */
    static double CmY = -1, CmX = 0, CmW = 0, CmH = 0;
    static bool CmValid = false;
    static bool MenuModal = false;
    static DispatcherTimer MenuModalTimer = null;
    /* 🔴 2026-11-10：点窗口外关菜单。试过三条路，只有第三条成立：
     *   ① 轮询「当前鼠标是否按下」—— 快速点击（按下→松开 60ms）会被采样漏掉；
     *   ② WH_MOUSE_LL 低级钩子 —— 装上了但回调不触发（WPF 消息泵 + 注入事件不可靠）；
     *   ③ SetCapture —— 抓到主窗，但落在窗口外的点击仍按命中测试被丢弃；
     *   ④ **菜单开着时临时取得窗口激活**（跟原生弹出菜单一样）——
     *      窗口一旦是前台，点别处系统必发 WM_ACTIVATE(WA_INACTIVE)，稳、准、零轮询。
     *      ⚠️ 平时窗口是 WS_EX_NOACTIVATE（不抢焦点）；只在菜单开着这几秒摘掉，
     *         菜单一关立刻装回 —— 否则打完字窗口一直"可激活"，小小鱼会闪。
     *      ⚠️ 15 秒看门狗兜底：页面卡死也不会让窗口永久处于可激活状态。 */
    static bool MenuHadActivate = false;
    static bool MenuPrevNoActivate = true;

    /* ── ⭐ v0.5.19：穿透判定改 WM_NCHITTEST 按消息即时回答（拆掉 60ms 轮询翻转）──
     *  旧架构：60ms 轮询按判定框翻转 WS_EX_TRANSPARENT——她跳舞的瞬间翻转正好
     *  落在按住的头几百毫秒里 ⇒ 页面事件流当场掐断 ⇒ "松手=长按"（主人实测
     *  几十次里出一次，trace 14:53:33-52 抓到现行：窗口冻 20 秒）。
     *  新架构（同弹幕层的成熟做法）：窗口**永远实心**，每条鼠标消息到达时
     *  WndHook 即时回答 HTTRANSPARENT（留白）/ HTCLIENT（她身上）——零延迟、
     *  无状态、无竞态；按住期间系统隐式捕获直接投递，命中测试不参与
     *  ⇒ 按住/拖动/松手的事件流物理上不可能断。 */
    static IntPtr WndHook(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        try
        {
            /* �?自动攻略热键：把动作交给页面 doAction('guide-toggle')�?
             *   页面 POST /pet/game/guide/mode；宿主不自己写配置�?*/
            if (msg == WM_HOTKEY && wParam.ToInt32() == HOTKEY_GUIDE)
            {
                handled = true;
                try
                {
                    if (Wv != null && Wv.CoreWebView2 != null)
                        Wv.CoreWebView2.ExecuteScriptAsync("window.__petAct && window.__petAct('guide-toggle');");
                }
                catch (Exception exh) { Log("hotkey action EXC: " + exh.Message); }
                return IntPtr.Zero;
            }
            const int WM_NCHITTEST = 0x0084;
            /* 🔴 2026-11-10：菜单开着时窗口是前台，点别处系统会发 WA_INACTIVE
               ⇒ 这就是"点窗口外面取消菜单"的信号。菜单关掉后这个分支不再生效
               （MenuHadActivate=false），不影响平时"点她不该抢焦点"。 */
            const int WM_ACTIVATE = 0x0006;
            if (msg == WM_ACTIVATE && MenuHadActivate)
            {
                int wa = wParam.ToInt32() & 0xFFFF;
                if (wa == 0 /*WA_INACTIVE*/)
                {
                    /* ⭐ 2026-11-11：点右键菜单项时，WebView 子窗口会短暂抢焦点，
                     *   Windows 也会发 WA_INACTIVE；以前这里一律关菜单 ⇒ 菜单在
                     *   pointerdown 前就消失，主人以为“选项点不了”。
                     *   现在只有光标在桌宠窗口外时才关；窗口内的点击交给页面处理。 */
                    bool outside = true;
                    try
                    {
                        POINT cp; GetCursorPos(out cp);
                        RECT wr; GetWindowRect(Hwnd, out wr);
                        outside = cp.X < wr.L || cp.X >= wr.R || cp.Y < wr.T || cp.Y >= wr.B;
                    }
                    catch { }
                    if (outside)
                    {
                        Log("ctxmenu: 窗口失活（点了别处）-> 关菜单");
                        SetMenuModal(false);
                        try
                        {
                            if (Wv != null && Wv.CoreWebView2 != null)
                                Wv.CoreWebView2.PostWebMessageAsString("pet:ctxmenu-forceclose");
                        }
                        catch { }
                    }
                    else
                    {
                        Log("ctxmenu: 窗口内焦点切换，保留菜单");
                    }
                }
            }
            if (msg == WM_NCHITTEST && Hwnd != IntPtr.Zero && hwnd == Hwnd)
            {
                if (Dragging) { handled = true; return new IntPtr(1 /*HTCLIENT*/); }
                /* 🔴 2026-11-10：右键菜单开着 ⇒ 整窗都算可点。
                   否则菜单超出她身体的那部分（还有二级项）会被判成留白穿到桌面，
                   页面收不到 pointerdown ⇒ 二级点不动、点别处也关不掉。 */
                if (MenuModal) { handled = true; return new IntPtr(1 /*HTCLIENT*/); }
                int cx = (short)(lParam.ToInt64() & 0xFFFF);
                int cy = (short)((lParam.ToInt64() >> 16) & 0xFFFF);
                RECT wr; GetWindowRect(Hwnd, out wr);
                LastWinRect = wr;
                // 🔴 v0.5.22：光标落在任务栏条带内 ⇒ 一律 HTCLIENT 吞掉——
                //    穿透的话点击会落到任务栏上，全屏看电影时任务栏会弹出来
                //    （主人实测）。条带内点她 = 她自己收，任务栏不受扰。
                if (cy >= (int)Math.Round(SystemParameters.WorkArea.Bottom * PxPerDip()))
                {
                    handled = true;
                    return new IntPtr(1 /*HTCLIENT*/);
                }
                bool onPet = IsPointOnPet(new POINT { X = cx, Y = cy }, wr);
                handled = true;
                if (++HitLogN % 33 == 0)
                    Log("hit: cur=" + cx + "," + cy + " win=" + wr.L + "," + wr.T + "," + (wr.R - wr.L) + "x" + (wr.B - wr.T)
                        + " onPet=" + onPet + " box=" + (BoxValid ? (BoxX + "," + BoxY + "," + BoxW + "x" + BoxH) : "(none)")
                        + " tb=" + (TbValid ? (TbX + "," + TbY + "," + TbW + "x" + TbH) : "-")
                        + " dk=" + (DkValid ? (DkX + "," + DkY + "," + DkW + "x" + DkH) : "-"));
                if (!onPet) return new IntPtr(-1 /*HTTRANSPARENT*/);
                return new IntPtr(1 /*HTCLIENT*/);
            }
        }
        catch { }
        return IntPtr.Zero;
    }

    /// <summary>光标（物理像素）是否落在"她"身上。窗口矩形也是物理像素。</summary>
    static bool IsPointOnPet(POINT screenPt, RECT wr)
    {
        int ww = wr.R - wr.L, wh = wr.B - wr.T;
        if (ww <= 0 || wh <= 0) return true;
        int cx = screenPt.X - wr.L, cy = screenPt.Y - wr.T;   // → 窗口内物理像素
        if (cx < 0 || cy < 0 || cx >= ww || cy >= wh) return false;

        // 页面还没报包围盒 ⇒ 先别把整个窗口当宠物（否则页面刚加载时
        // 793×1013 的透明窗会把 DSH/桌面点击全吃掉）；等 400ms 上报即可点她。
        if (!BoxValid) return false;

        // CSS px → 物理像素（按窗口宽度等比缩放；composition 控件是 1:1 DIP）
        double scale = (double)ww / Math.Max(1.0, WW);
        Func<double, double> S = (v) => v * scale;

        if (InsideBox(cx, cy, S(BoxX), S(BoxY), S(BoxW), S(BoxH))) return true;
        if (TbValid && InsideBox(cx, cy, S(TbX), S(TbY), S(TbW), S(TbH))) return true;
        if (TlValid && InsideBox(cx, cy, S(TlX), S(TlY), S(TlW), S(TlH))) return true;
        if (BbValid && InsideBox(cx, cy, S(BbX), S(BbY), S(BbW), S(BbH))) return true;
        // ⭐ 2026-10-25 深夜：#dock（按钮条 + 输入框那个竖排容器）
        //   页面把它报上来了就必须认，否�?按钮条藏起来、输入框在它原来的位�?
        //   这一段在宿主眼里是留白 ⇒ 点输入框会穿到桌面，输入框再也点不开。
        if (DkValid && InsideBox(cx, cy, S(DkX), S(DkY), S(DkW), S(DkH))) return true;
        // 🔴 2026-11-10：右键菜单也是她的一部分（否则菜单下半截和二级项点不到）
        if (CmValid && InsideBox(cx, cy, S(CmX), S(CmY), S(CmW), S(CmH))) return true;
        return false;
    }

    static bool InsideBox(double cx, double cy, double x, double y, double w, double h)
    {
        // 留 2px 容差，边缘毛刺不至于让点击漏出去
        return cx >= x - 2 && cy >= y - 2 && cx <= x + w + 2 && cy <= y + h + 2;
    }

    /// <summary>页面报命中矩形：'pet:box:' 人物包围盒 / 'pet:ui:' 按钮条·台词条·泡泡。</summary>
    static void OnHitRects(string msg)
    {
        try
        {
            var ser = new JavaScriptSerializer();
            string json = msg.Substring(msg.IndexOf(':') + 1);   // 去掉 "pet:"
            json = json.Substring(json.IndexOf(':') + 1);        // 去掉 "box:"/"ui:"
            var j = ser.Deserialize<Dictionary<string, object>>(json);
            bool isBox = msg.StartsWith("pet:box:");
            Func<string, double> D = (k) => j.ContainsKey(k) ? Convert.ToDouble(j[k]) : 0;
            double x = D("x"), y = D("y"), w = D("w"), h = D("h");
            if (isBox)
            {
                BoxX = x; BoxY = y; BoxW = w; BoxH = h; BoxValid = (w > 4 && h > 4);
            }
            else
            {
                // ui 消息带 tb/tl/bb 三组，缺省 = 不可见
                BoxRectA(ref TbX, ref TbY, ref TbW, ref TbH, ref TbValid, j, "tb");
                BoxRectA(ref TlX, ref TlY, ref TlW, ref TlH, ref TlValid, j, "tl");
                BoxRectA(ref BbX, ref BbY, ref BbW, ref BbH, ref BbValid, j, "bb");
                BoxRectA(ref DkX, ref DkY, ref DkW, ref DkH, ref DkValid, j, "dk");
                BoxRectA(ref CmX, ref CmY, ref CmW, ref CmH, ref CmValid, j, "cm");
                /* 🔴 2026-11-10：菜单矩形每次上报都说明"页面还活着、菜单还开着"
                   ⇒ 给看门狗续期。这样正常使用（慢慢看菜单）不会被 15 秒掐掉，
                   只有页面真的卡死/崩了才触发强制退出。 */
                if (CmValid && MenuModal && MenuModalTimer != null)
                {
                    try { MenuModalTimer.Stop(); MenuModalTimer.Start(); } catch { }
                }
            }
        }
        catch (Exception ex) { Log("OnHitRects EXC: " + ex.Message); }
    }

    static void BoxRectA(ref double bx, ref double by, ref double bw, ref double bh, ref bool valid,
        Dictionary<string, object> j, string key)
    {
        if (!j.ContainsKey(key) || j[key] == null) { valid = false; return; }
        var d = j[key] as Dictionary<string, object>;
        if (d == null) { valid = false; return; }
        bx = Convert.ToDouble(d["x"]); by = Convert.ToDouble(d["y"]);
        bw = Convert.ToDouble(d["w"]); bh = Convert.ToDouble(d["h"]);
        valid = (bw > 2 && bh > 2);
    }

    static long GetEx() { return Hwnd == IntPtr.Zero ? 0 : GetWindowLongPtr(Hwnd, GWL_EXSTYLE).ToInt64(); }

    // ── HTTP 静态服务（引擎页要 fetch model.psd，file:// 下会被拦） ──
    static System.Net.Sockets.TcpListener TcpL = null;

    static string ResolvePageUrl()
    {
        string exeDir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
        string pluginRoot = null;
        string d = exeDir;
        for (int i = 0; i < 5 && d != null; i++)
        {
            if (File.Exists(Path.Combine(d, "tools", "pet-page", "index.html"))) { pluginRoot = d; break; }
            d = Path.GetDirectoryName(d);
        }
        if (pluginRoot == null) { Log("plugin root NOT found from " + exeDir); return "about:blank"; }
        Log("plugin root: " + pluginRoot);
        int port = StartStaticServer(pluginRoot);
        if (port <= 0)
        {
            Log("static server failed -> file fallback");
            return new Uri(Path.Combine(pluginRoot, "tools", "pet-page", "index.html")).AbsoluteUri;
        }
        Log("static server on " + port);
        // 🔴 WebView2 会缓存 HTML —— 不加时间戳，index.html 里 pet.js?v=N 抬了也不生效
        //    （whale.html 2026-10-31 实测踩过，同款坑）
        return "http://127.0.0.1:" + port + "/tools/pet-page/index.html?host=webview2&instance=" + Instance + "&t=" + DateTime.Now.Ticks;
    }

    /// <summary>主静态服务端口（0 = 没起来）。全屏弹幕页复用它，不再另开端口。</summary>
    static int StaticServerPort = 0;

    static int StartStaticServer(string root)
    {
        // HttpListener 在这台机器上抛 PlatformNotSupportedException ⇒ 用 TcpListener 手写最小 HTTP/1.1
        int[] ports = new int[] { 8611, 8612, 8613, 8614, 8615, 8616 };
        foreach (int p in ports)
        {
            try
            {
                var l = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, p);
                l.Start();
                TcpL = l;
                StaticServerPort = p;   // 记下来给弹幕层用
                Log("tcp listener bound on " + p);
                var th = new System.Threading.Thread(() => ServeLoopTcp(root));
                th.IsBackground = true;
                th.Start();
                return p;
            }
            catch (Exception ex) { Log("port " + p + " bind fail: " + ex.GetType().Name); }
        }
        return 0;
    }

    // 每个连接一个后台线程；同时处理的连接数上限，防止连接风暴把线程打爆
    static int ActiveServeConnections = 0;

    static void ServeLoopTcp(string root)
    {
        string rootFull = Path.GetFullPath(root);
        while (TcpL != null)
        {
            System.Net.Sockets.TcpClient cl = null;
            try
            {
                cl = TcpL.AcceptTcpClient();
                var client = cl;
                var th = new System.Threading.Thread(() =>
                {
                    try { ServeOneTcpClient(client, rootFull); }
                    catch (Exception ex) { Log("serve thread EXC: " + ex.GetType().Name + " " + ex.Message); }
                });
                th.IsBackground = true;
                th.Start();
            }
            catch (Exception ex)
            {
                if (!(ex is System.IO.IOException)) Log("accept EXC: " + ex.GetType().Name + " " + ex.Message);
                try { if (cl != null) cl.Close(); } catch { }
            }
        }
    }

    /// <summary>
    /// 处理单个 TCP 连接（每个连接一个后台线程）：慢代理只堵自己，不堵 accept 循环。
    /// </summary>
    static void ServeOneTcpClient(System.Net.Sockets.TcpClient cl, string rootFull)
    {
        int active = System.Threading.Interlocked.Increment(ref ActiveServeConnections);
        try
        {
            using (var ns = cl.GetStream())
            {
                // 并发上限：超过就回 503，防止连接风暴把线程打爆
                if (active > 64)
                {
                    WritePlain(ns, 503, "too many connections");
                    return;
                }
                ns.ReadTimeout = 5000;
                // 🔴🔴 2026-10-25 修的真凶：以前是
                //       int n = ns.Read(buf, 0, buf.Length);
                //       string req = Encoding.ASCII.GetString(buf, 0, n);
                //    整包按 ASCII 解 —— 中文一个字都不剩，全变成 '?'（0x3F）。
                //    所以桌宠对话框里说的话进了会话就是「?????????」，
                //    连她自己说的话都不能是中文（日记、聊天全受影响）。
                //    ✅ 现在：**头按 ASCII 解、体按 UTF-8 解**，
                //       并且按 Content-Length 把请求体读全（以前只读一次 Read，
                //       请求体跨 TCP 分段时会被截断，长消息直接丢尾巴）。
                string reqHead;
                byte[] reqBody;
                if (!HttpReadRequest(ns, out reqHead, out reqBody)) { cl.Close(); return; }
                string req = reqHead;
                string firstLine = req.Split('\n')[0].Trim();
                string[] parts = firstLine.Split(' ');
                if (parts.Length < 2) { cl.Close(); return; }
                string methodRaw = parts[0];
                string pathRaw = parts[1];
                int q = pathRaw.IndexOf('?');
                string query = q >= 0 ? pathRaw.Substring(q) : "";
                if (q >= 0) pathRaw = pathRaw.Substring(0, q);

                // ⭐⭐ 同源反向代理（2026-10-25）：/api/dsh/* → DSH 宿主的 /api/*
                //   为什么必须要有它：页面是这个 TcpListener 发的（127.0.0.1:8611），
                //   JSON 接口在 DSH 宿主上（127.0.0.1:50898）—— 换了 origin，
                //   浏览器按同源策略直接掐掉 fetch/XHR（页面里报 "Failed to fetch"），
                //   表现就是主人说的「日记点击打不开」「对话没连上」。
                //   走同源代理后**两端同一个 origin**，跨域问题从根上没了，
                //   也不依赖 DSH 那边有没有发 CORS 头（不用重启 DSH 就生效）。
                if (pathRaw.StartsWith("/api/dsh/", StringComparison.OrdinalIgnoreCase))
                {
                    ProxyToDsh(ns, methodRaw, "/api/" + pathRaw.Substring("/api/dsh/".Length) + query, req, reqBody);
                    return;
                }

                /* ⭐ 2026-11-09：小小鱼演奏模式 / 用户空闲探测（PetPerformer.cs）
                 * 只在主人主动点「弹钢琴」时启动；Stop 释放所有按下的键。 */
                if (pathRaw.Equals("/api/pet/idle", StringComparison.OrdinalIgnoreCase))
                {
                    WriteJsonResponse(ns, 200, "{\"ok\":true,\"idleMs\":" + PetPerformer.IdleMs() + "}");
                    return;
                }
                if (pathRaw.Equals("/api/pet/perform/status", StringComparison.OrdinalIgnoreCase))
                {
                    WriteJsonResponse(ns, 200, PetPerformer.Status());
                    return;
                }
                if (pathRaw.Equals("/api/pet/perform/stop", StringComparison.OrdinalIgnoreCase))
                {
                    WriteJsonResponse(ns, 200, PetPerformer.StopAndReport());
                    return;
                }
                if (pathRaw.Equals("/api/pet/perform", StringComparison.OrdinalIgnoreCase) && string.Equals(methodRaw, "POST", StringComparison.OrdinalIgnoreCase))
                {
                    string pj = Encoding.UTF8.GetString(reqBody ?? new byte[0]);
                    WriteJsonResponse(ns, 200, PetPerformer.Start(pj));
                    return;
                }

                string rel = Uri.UnescapeDataString(pathRaw).TrimStart('/');
                string full = Path.GetFullPath(Path.Combine(rootFull, rel.Replace('/', Path.DirectorySeparatorChar)));
                byte[] body; int code; string ct;
                if (!full.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase)) { body = Encoding.UTF8.GetBytes("403"); code = 403; ct = "text/plain"; }
                else if (!File.Exists(full)) { body = Encoding.UTF8.GetBytes("404"); code = 404; ct = "text/plain"; }
                else
                {
                    body = File.ReadAllBytes(full);
                    code = 200;
                    string ext = Path.GetExtension(full).ToLowerInvariant();
                    ct = ext == ".html" ? "text/html; charset=utf-8"
                        : ext == ".js" ? "application/javascript; charset=utf-8"
                        : ext == ".css" ? "text/css; charset=utf-8"
                        : ext == ".png" ? "image/png"
                        : ext == ".json" ? "application/json; charset=utf-8"
                        : "application/octet-stream";
                }
                string head = "HTTP/1.1 " + code + (code == 200 ? " OK" : " ERR") + "\r\n"
                    + "Content-Type: " + ct + "\r\n"
                    + "Content-Length: " + body.Length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    // 只发页面文件，本来不需要跨域；但排障时用 curl/别页探过，
                    // 顺手放开本机回环，免得以后又误判成"跨域坏了"。
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Connection: close\r\n\r\n";
                byte[] headB = Encoding.ASCII.GetBytes(head);
                ns.Write(headB, 0, headB.Length);
                ns.Write(body, 0, body.Length);
                ns.Flush();
            }
        }
        catch (Exception ex)
        {
            if (!(ex is System.IO.IOException)) Log("serve EXC: " + ex.GetType().Name + " " + ex.Message);
        }
        finally
        {
            System.Threading.Interlocked.Decrement(ref ActiveServeConnections);
            try { if (cl != null) cl.Close(); } catch { }
        }
    }

    /// <summary>
    /// 读一条最小 HTTP/1.1 请求：**头按 ASCII、体按 UTF-8**，并按 Content-Length 读全。
    /// （2026-10-25：以前整包 ASCII 解 —— 中文全变 '?'，桌宠说的话进了会话是「?????」）
    /// </summary>
    static bool HttpReadRequest(System.Net.Sockets.NetworkStream ns, out string head, out byte[] body)
    {
        head = ""; body = new byte[0];
        try
        {
            var buf = new byte[8192];
            int n = ns.Read(buf, 0, buf.Length);
            if (n <= 0) return false;
            // 先把已读到的字节当成"头部 + 可能的一截体"
            int hdrEnd = -1;
            for (int i = 0; i + 3 < n; i++)
            {
                if (buf[i] == 13 && buf[i + 1] == 10 && buf[i + 2] == 13 && buf[i + 3] == 10) { hdrEnd = i + 4; break; }
            }
            // 头跨了一次 Read 的分段：继续读直到看到 \r\n\r\n（最多再读 8KB）
            while (hdrEnd < 0 && n < 16384)
            {
                int more = ns.Read(buf, n, buf.Length - n);
                if (more <= 0) break;
                n += more;
                for (int i = 0; i + 3 < n; i++)
                {
                    if (buf[i] == 13 && buf[i + 1] == 10 && buf[i + 2] == 13 && buf[i + 3] == 10) { hdrEnd = i + 4; break; }
                }
            }
            if (hdrEnd < 0) return false;
            // ⚠️ HTTP 头一定是 ASCII/拉丁字母，body 才是 UTF-8 —— 分开解
            head = Encoding.ASCII.GetString(buf, 0, hdrEnd);

            // Content-Length
            int contentLen = 0;
            int clAt = head.IndexOf("\r\nContent-Length:", StringComparison.OrdinalIgnoreCase);
            if (clAt >= 0)
            {
                int numStart = clAt + "\r\nContent-Length:".Length;
                int numEnd = head.IndexOf("\r\n", numStart);
                if (numEnd < 0) numEnd = head.Length;
                int.TryParse(head.Substring(numStart, numEnd - numStart).Trim(), out contentLen);
            }
            if (contentLen < 0) contentLen = 0;
            if (contentLen > 1024 * 1024) contentLen = 1024 * 1024;   // 1MB 上限，别被撑爆

            var bodyBuf = new byte[contentLen];
            int got = Math.Min(contentLen, n - hdrEnd);
            if (got > 0) Array.Copy(buf, hdrEnd, bodyBuf, 0, got);
            // 体跨段：把剩下的按 Content-Length 读全（以前只读一次 Read ⇒ 长消息被截断）
            while (got < contentLen)
            {
                int more = ns.Read(bodyBuf, got, contentLen - got);
                if (more <= 0) break;
                got += more;
            }
            body = bodyBuf;
            if (got < contentLen) Log("http: 请求体只收到 " + got + "/" + contentLen + " 字节（对方提前关了）");
            return true;
        }
        catch (Exception ex) { Log("http read EXC: " + ex.GetType().Name + " " + ex.Message); return false; }
    }

    /// <summary>
    /// 把 /api/dsh/* 转发给 DSH 宿主（同源代理，治跨域）。
    /// 只转发到本机回环，只认 /api/ 前缀 —— 别把它做成一台开放代理。
    /// </summary>
    /// <param name="rawBody">请求体原始字节（**已经是 UTF-8**，别再解一次）</param>
    static void ProxyToDsh(System.Net.Sockets.NetworkStream ns, string method, string targetPath, string rawReq, byte[] rawBody)
    {
        try
        {
            string api = ApiBase();                       // 例如 http://127.0.0.1:50898/api/deskpet
            /* 🔴 2026-11-14：状态文件里 api 偶发是相对路径（origin 为空那拍）⇒
               new Uri 直接炸，代理全线 502。ApiBase 现在有毒丸自愈（缓存好值），
               这里再兜一道：不是 http(s) 绝对地址一律当"没准备好"。 */
            if (string.IsNullOrEmpty(api) || !(api.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || api.StartsWith("https://", StringComparison.OrdinalIgnoreCase)))
            { WritePlain(ns, 503, "no api base"); return; }
            var u = new Uri(api);
            // 目标：{scheme}://{host}:{port}{apiPath 去掉末尾 /api/<插件> 之类} + targetPath
            // ApiBase 形如 http://host:port/api/deskpet ⇒ 根是 /api
            string apiPath = u.AbsolutePath;               // /api/deskpet
            string rootless = apiPath;
            int cut = rootless.IndexOf("/api/", StringComparison.OrdinalIgnoreCase);
            string apiRoot = cut >= 0 ? rootless.Substring(0, cut) : "";   // "" （/api 之前）
            // targetPath 形如 /api/deskpet/pet/diary —— 已经带全，直接用
            string fullPath = targetPath;
            if (!string.IsNullOrEmpty(apiRoot) && !fullPath.StartsWith(apiRoot, StringComparison.OrdinalIgnoreCase))
                fullPath = apiRoot + targetPath;

            // 请求体：直接用调用方读全的**原始字节**（UTF-8）。
            // 🔴 以前是 `bodyText = rawReq.Substring(hdrEnd+4)` 再 GetBytes(UTF8) —— 而 rawReq
            //    本身是 ASCII 解的，中文早在解的时候就已经变成 '?'，再编回 UTF-8 也只是
            //    "?????????" 的 UTF-8 编码。这就是桌宠说的话进会话全是问号的根。
            byte[] bodyBytes = rawBody ?? new byte[0];

            var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(u.Scheme + "://" + u.Host + ":" + u.Port + fullPath);
            req.Method = method;
            req.ContentType = "application/json; charset=utf-8";
            /* 🔴🔴 2026-10-26 修「连打好几句，她就不动了」——
             *   原来这里是 **15 秒**超时。实测（主人连打 6 句）：
             *     19:01:35.463  第1句发出
             *     19:01:50.483  proxy web EXC: 操作超时   ← 正好 15 秒
             *     19:01:51.088  第2句才开始
             *   ⇒ **首句超时就把整个队列卡住了**（后面每句都等它），
             *     主人看到的是"打了好几句，她就不动了"。
             *   ⇒ 为什么首句会超时：模型正常 1.4 秒，但**并发时上游要排队**
             *     （实测并发 3 句：1648ms → 3158ms → 4600ms，阶梯式递增）。
             *   ✅ 修法：把超时拉长到 **60 秒**（够排队用），
             *     并且**超时不再是"卡死"** —— 页面那边超时会明确告诉主人。
             */
            req.Timeout = 60000;
            req.ReadWriteTimeout = 60000;
            // 不要把浏览器自己的 Origin/Host 转过去（会触发 DSH 侧校验）；同源由本代理负责
            req.Host = u.IsDefaultPort ? u.Host : (u.Host + ":" + u.Port);
            if (bodyBytes.Length > 0)
            {
                req.ContentLength = bodyBytes.Length;
                using (var rs = req.GetRequestStream()) { rs.Write(bodyBytes, 0, bodyBytes.Length); }
            }
            else if (method == "POST") req.ContentLength = 0;

            using (var resp = (System.Net.HttpWebResponse)req.GetResponse())
            {
                byte[] outBody;
                using (var ms = new System.IO.MemoryStream())
                {
                    resp.GetResponseStream().CopyTo(ms);
                    outBody = ms.ToArray();
                }
                int code = (int)resp.StatusCode;
                string head = "HTTP/1.1 " + code + " OK\r\n"
                    + "Content-Type: " + (resp.ContentType ?? "application/json; charset=utf-8") + "\r\n"
                    + "Content-Length: " + outBody.Length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    // 同源了本来不需要，带着无害（万一有人从别的页直连）
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Connection: close\r\n\r\n";
                byte[] hb = Encoding.ASCII.GetBytes(head);
                ns.Write(hb, 0, hb.Length);
                ns.Write(outBody, 0, outBody.Length);
                ns.Flush();
            }
        }
        catch (System.Net.WebException wex)
        {
            try
            {
                var r = wex.Response as System.Net.HttpWebResponse;
                if (r != null)
                {
                    Log("proxy upstream " + (int)r.StatusCode + " for " + targetPath);
                    WritePlain(ns, (int)r.StatusCode, "upstream " + (int)r.StatusCode);
                }
                else { Log("proxy web EXC: " + wex.Message); WritePlain(ns, 502, "proxy error"); }
            }
            catch { }
        }
        catch (Exception ex)
        {
            /* 🔴 2026-11-14 排障：proxy EXC 之前不知道是谁、打的什么路径
               （实测每秒 4-5 条 UriFormatException 淹日志）。限频记下路径。 */
            Log("proxy EXC: " + ex.GetType().Name + ": " + ex.Message
                + " | " + method + " " + targetPath);
            try { WritePlain(ns, 502, "proxy error"); } catch { }
        }
    }

    static void WritePlain(System.Net.Sockets.NetworkStream ns, int code, string text)
    {
        byte[] b = Encoding.UTF8.GetBytes(text ?? "");
        string head = "HTTP/1.1 " + code + " ERR\r\n"
            + "Content-Type: text/plain; charset=utf-8\r\n"
            + "Content-Length: " + b.Length + "\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Connection: close\r\n\r\n";
        byte[] hb = Encoding.ASCII.GetBytes(head);
        ns.Write(hb, 0, hb.Length);
        ns.Write(b, 0, b.Length);
        ns.Flush();
    }

    static void WriteJsonResponse(System.Net.Sockets.NetworkStream ns, int code, string json)
    {
        byte[] b = Encoding.UTF8.GetBytes(json ?? "{}");
        string head = "HTTP/1.1 " + code + " OK\r\n"
            + "Content-Type: application/json; charset=utf-8\r\n"
            + "Content-Length: " + b.Length + "\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Connection: close\r\n\r\n";
        byte[] hb = Encoding.ASCII.GetBytes(head);
        ns.Write(hb, 0, hb.Length);
        ns.Write(b, 0, b.Length);
        ns.Flush();
    }

    static bool WvInitStarted = false;

    static void InitWebViewAsync()
    {
        if (WvInitStarted) { Log("init skipped (already started)"); return; }
        WvInitStarted = true;
        string exeDir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
        string udf = Path.Combine(exeDir, "pet-udf" + Suffix);   //（B26）搭档用自己的 udf，别跟主宠共用
        try
        {
            if (!Directory.Exists(udf)) Directory.CreateDirectory(udf);
            Log("udf ready: " + udf);
        }
        catch (Exception ex) { Log("udf create EXC: " + ex.Message); }

        var opts = new CoreWebView2EnvironmentOptions(
            "--autoplay-policy=no-user-gesture-required " +
            "--disable-background-timer-throttling --disable-renderer-backgrounding " +
            "--disable-backgrounding-occluded-windows " +
            /* 🔴🔴🔴 2026-11-10 主人：「点小鱼只能打英文，打不了中文，必须点一下 DSH」
             *
             * ## 现场（tools/ime-diag.mjs 实测）
             *   点进输入框后：
             *     GetForegroundWindow         = 桌宠主窗 ✓
             *     ex-style                    = 0x00080088（NOACTIVATE 已摘 ✓）
             *     GetGUIThreadInfo.hwndFocus  = **Chrome_WidgetWin_0**
             *                                   rect = 200,40,200,40 ⇒ **0×0 的隐藏子窗**
             *   对比 DSH（普通 Chromium 窗）：hwndFocus = Chrome_WidgetWin_1（整个窗口，937×1298）
             *
             * ## 为什么这会让中文打不出来
             *   Chromium 默认用 **TSF**（Text Services Framework）接输入法。
             *   TSF 要建一个"文档"，而这个文档必须绑定到一个**有实际尺寸的窗口**
             *   才能算光标位置、才能弹候选框。焦点落在一个 0×0 的窗口上 ⇒
             *   TSF 认为"没有可输入的位置" ⇒ **不启动组字**。
             *   英文是直接按键，不需要组字 ⇒ 所以只有英文能打。
             *
             * ## 修法：让 Chromium 退回 IMM32（不用 TSF）
             *   IMM32 的输入上下文是挂在**线程**上的，不要求焦点窗口有尺寸；
             *   `WM_IME_*` 消息直接发给焦点窗，组字和候选框都能正常工作。
             *   这是嵌入式 Chromium（Electron/CEF/WebView2）里"透明/无边框窗口
             *   打不了中文"的标准解法。
             *
             * ⚠️ 验证方式（不能靠肉眼猜）：
             *    改完后点输入框，`ImmGetContext(hwndFocus)` 应该从 NULL 变成非 NULL
             *    —— 那说明 IMM32 上下文真的建起来了（见 tools/ime-diag.mjs）。
             * ⚠️ 只影响输入法路径，不影响渲染/透明/性能。 */
            "--disable-features=Translate,msSmartScreenProtection,TSFImeSupport");
        Log("creating env");
        CoreWebView2Environment.CreateAsync(null, udf, opts).ContinueWith(t =>
        {
            if (t.IsFaulted)
            {
                string why = t.Exception.GetBaseException().Message;
                Log("env FAULT: " + why);
                /* 🔴 2026-11-07：以前只有一行日志 ⇒ 主人在空桌面上干瞪眼。
                 *   现在把原因写进 exe 同目录，插件读得到、面板能转述。 */
                WriteFault("env", why);
                return;
            }
            Log("env ready");
            var env = t.Result;
            Win.Dispatcher.BeginInvoke(new Action(() =>
            {
                try
                {
                    Log("ensuring core (composition)");
                    Wv.EnsureCoreWebView2Async(env).ContinueWith(t2 =>
                    {
                        if (t2.IsFaulted)
                        {
                            string why2 = t2.Exception.GetBaseException().Message;
                            Log("core FAULT: " + why2);
                            WriteFault("core", why2);
                            return;
                        }
                        Log("core ready");
                        /* 起来了 ⇒ 之前的故障文件删掉（别让旧故障一直挂着吓人） */
                        ClearFault();
                        Win.Dispatcher.BeginInvoke(new Action(() =>
                        {
                            try { AfterCoreReady(); }
                            catch (Exception ex) { Log("post-core EXC: " + ex.Message + "\n" + ex.StackTrace); }
                        }), DispatcherPriority.Background);
                    });
                }
                catch (Exception ex)
                {
                    Log("ensure EXC: " + ex.Message);
                    WriteFault("ensure", ex.Message);
                }
            }), DispatcherPriority.Background);
        });
    }

    static void AfterCoreReady()
    {
        CoreReady = true;
        var core = Wv.CoreWebView2;
        // ② 显式再设一次全透明（环境变量那一步只保证浏览器进程启动时是透明）
        Wv.DefaultBackgroundColor = System.Drawing.Color.FromArgb(0, 0, 0, 0);
        Log("DefaultBackgroundColor=A0 background=" + Wv.DefaultBackgroundColor);

        var st = core.Settings;
        st.AreDefaultContextMenusEnabled = false;   // 右键走宿主原生菜单
        st.IsStatusBarEnabled = false;
        st.AreDevToolsEnabled = true;
        st.IsZoomControlEnabled = false;

        // ③ 页面 CSS 落地之前先钉死透明底，避免闪一块白/黑底
        try
        {
            core.AddScriptToExecuteOnDocumentCreatedAsync(
                "try{var s=document.createElement('style');" +
                "s.textContent='html,body{background:transparent!important}';" +
                "(document.head||document.documentElement).appendChild(s);}catch(e){}");
            Log("transparent style injection registered");
        }
        catch (Exception ex) { Log("inject EXC: " + ex.Message); }

        // 🎤 V1.1 语音指令：主人点 🎤 按钮时页面用 MediaRecorder 采麦克风，
        //    WebView2 默认会弹权限框（或静默拒绝）⇒ 这里只对本机静态服务放行。
        //    不录音时页面根本不会发起这个请求 —— 放行不等于常开录音。
        core.PermissionRequested += (s, e) =>
        {
            try
            {
                if (e.PermissionKind == CoreWebView2PermissionKind.Microphone
                    && (e.Uri ?? "").StartsWith("http://127.0.0.1:"))
                {
                    e.Handled = true;
                    e.State = CoreWebView2PermissionState.Allow;
                    Log("mic permission granted: " + e.Uri);
                }
            }
            catch { }
        };

        core.WebMessageReceived += (s, e) =>
        {
            try
            {
                string msg = e.TryGetWebMessageAsString();
                if (string.IsNullOrEmpty(msg)) return;
                if (msg.StartsWith("cmd:"))
                {
                    string json = msg.Substring(4);
                    Log("cmd from page: " + json);
                    WriteCmd(json);
                }
                /* ⭐ 页面 → 宿主 的**日志通道**（2026-10-26 加）
                 * 🔴 为什么需要：主人报「第二句没反应」，而后端实测 13-55ms 就回了
                 *    ⇒ 问题在页面显示层。WebView2 里 console.log **不进 trace**，
                 *      光看代码看不出来"sayIt 有没有被调用、bubbleType 有没有进"。
                 *    ⇒ 页面用 postMessage('log:...') 把关键步骤报上来，写进 trace。
                 *    ⚠️ 只在排障时用，别拿它当业务日志（会很吵）。 */
                else if (msg.StartsWith("log:"))
                {
                    Log("page> " + msg.Substring(4));
                }
                else if (msg == "pet:drag")
                {
                    /* 🔴 2026-10-31 主人：「小鱼要可以移出屏幕外面，现在移动不了上面」
                     *  原生 HTCAPTION 移动循环有条系统规矩：**标题栏不许拖过屏幕顶边**
                     *  ⇒ 左右下都出得去、唯独上面出不去。
                     *  �?默认改成宿主自己跟光标（DragLoop 专职线程�?ms 轮询**绝对定位**）：
                     *    · GetCursorPos 给物理像素，SetWindowPos 也收物理像素 —�?
                     *      —— 单位统一、绝不做增量累加（2026-10-24 页面增量那条路
                     *        在 180% 缩放下会抖、会甩出屏幕，就是增量+单位混用的下场）。
                     *    · 页面 pointerup（setPointerCapture 捕获后出窗也必达）发
                     *      'pet:dragEnd' ⇒ EndManualDrag；另有 30 秒兜底。
                     *    · 不探听按键状态（键态类 API 触 privacy 红线，注释提名字都算）。
                     *  🔴 2026-11-01：面板「高级设�?�?拖动方式」可切回 Windows 原生
                     *    （StartNativeDrag，最顺但上不了顶）——每次起手读 dragMode�?
                     *  🔴🔴🔴 2026-10-27 的教训（主人：「我的意思是要可以移动出边界」）：
                     *    松手**不许** ClampIntoWorkArea 整个夹回屏幕内 ——
                     *    收尾统一在 EndManualDrag：OwnerPlaced + KeepReachable
                     *    （允许大部分在屏幕外）+ SavePos + 恢复点击穿透。 */
                    Win.Dispatcher.BeginInvoke(new Action(() =>
                    {
                        try
                        {
                            if (NativeDragFromState()) { StartNativeDrag(); return; }
                            if (Dragging) { Log("pet:drag while dragging -> restart clean (self-heal)"); EndManualDrag(); }
                            Dragging = true;
                            if (Hwnd == IntPtr.Zero) Hwnd = new WindowInteropHelper(Win).Handle;
                            POINT cp; GetCursorPos(out cp);
                            RECT wr; GetWindowRect(Hwnd, out wr);
                            DragGrabPX = cp.X - wr.L;   // 物理像素实时差：WPF 缓存出局（v0.5.15）
                            DragGrabPY = cp.Y - wr.T;
                            DragH = wr.B - wr.T;
                            DragWaBottom = (int)Math.Round(SystemParameters.WorkArea.Bottom * PxPerDip());   // 任务栏条带顶
                            DragLastCursor = cp;
                            DragStartAt = DateTime.Now;
                            DragThreadRun = true;
                            DragThread = new System.Threading.Thread(DragLoop);
                            DragThread.IsBackground = true;
                            DragThread.Start();
                            DragTimer.Start();
                        }
                        catch (Exception ex2) { Log("drag EXC: " + ex2.Message); EndManualDrag(); }
                    }));
                }
                else if (msg == "pet:dragEnd")
                {
                    // 页面 pointerup（已 setPointerCapture，出窗也必达）→ 收尾。
                    // EndManualDrag 幂等（!Dragging 直接返回），30 秒兜底还在。
                    Win.Dispatcher.BeginInvoke(new Action(() => EndManualDrag()));
                }
                else if (msg.StartsWith("pet:menu"))
                {
                    /* 2026-11-09 P4: right-click now draws the HTML glass menu in the page.
                       petNativeMenu (state field, default off) keeps the old native menu as fallback. */
                    Log("ctxmenu requested from page: " + msg);
                    if (PetNativeMenuEnabled())
                    {
                        Win.Dispatcher.BeginInvoke(new Action(() => { try { ShowNativeMenu(); } catch (Exception ex2) { Log("menu EXC: " + ex2.Message); } }));
                    }
                    else
                    {
                        PostCtxMenu(msg);
                    }
                }
                else if (msg.StartsWith("pet:ctxaction:"))
                {
                    string act = msg.Substring("pet:ctxaction:".Length).Trim();
                    if (act.Length > 0 && act.Length <= 64 && System.Text.RegularExpressions.Regex.IsMatch(act, "^[a-z0-9-]+$"))
                    {
                        Log("ctxaction from page: " + act);
                        Win.Dispatcher.BeginInvoke(new Action(() => { try { SendAct(act); } catch (Exception ex2) { Log("ctxaction EXC: " + ex2.Message); } }));
                    }
                }
                else if (msg.StartsWith("pet:openurl:"))
                {
                    string openUrl = msg.Substring("pet:openurl:".Length).Trim();
                    if (openUrl.StartsWith("http://") || openUrl.StartsWith("https://"))
                    {
                        try { Process.Start(new ProcessStartInfo { FileName = openUrl, UseShellExecute = true }); Log("open url: " + openUrl); }
                        catch (Exception ex2) { Log("openurl EXC: " + ex2.Message); }
                    }
                }
                else if (msg == "pet:quit" || msg == "pet:hide")
                {
                    // 🔴 主人「点退出没反应」：WebView2 里 window.close() 是空操作，页面关不掉。
                    //    改成页面只喊一声，**宿主自己关窗**。先等一拍让 pet-cmd.json 落盘，
                    //    否则 keeper 可能还没读到命令窗口就没了。
                    bool isQuit = (msg == "pet:quit");
                    Log((isQuit ? "quit" : "hide") + " requested from page -> closing window");
                    Win.Dispatcher.BeginInvoke(new Action(() =>
                    {
                        var t = new DispatcherTimer();
                        t.Interval = TimeSpan.FromMilliseconds(450);
                        t.Tick += (s3, e3) =>
                        {
                            t.Stop();
                            try { SavePos(); } catch { }
                            Log("closing window now (" + (isQuit ? "quit" : "hide") + ")");
                            try { Win.Close(); } catch (Exception ex3) { Log("close EXC: " + ex3.Message); }
                        };
                        t.Start();
                    }));
                }
                else if (msg.StartsWith("pet:box:") || msg.StartsWith("pet:ui:"))
                {
                    OnHitRects(msg);
                }
                else if (msg == "pet:ctxmenu-open" || msg == "pet:ctxmenu-close")
                {
                    /* 🔴 2026-11-10：右键菜单开着时整窗临时可点（见 MenuModal 注释）。
                       open 时同时起两个定时器：
                         · 15 秒看门狗 —— 页面卡死也不会让桌面永久点不动；
                         · 150ms 光标监视 —— 点窗口外面（DSH/任务栏）也把菜单关掉。 */
                    bool opening = (msg == "pet:ctxmenu-open");
                    Win.Dispatcher.BeginInvoke(new Action(() => SetMenuModal(opening)));
                }
                else if (msg == "pet:chat:open" || msg == "pet:chat:close")
                {
                    /* 🔴🔴🔴 2026-11-10 主人：「点小鱼只能打英文，打不了中文，必须点一下 DSH」
                     *
                     * ## 真因（现场证据见 tools/ime-diag.mjs / ime-fix-probe.mjs）
                     *   桌宠窗口平时带 WS_EX_NOACTIVATE。用户点输入框时，Windows **不会**
                     *   给窗口一次正常激活（这个样式就是"点了不激活"的意思），
                     *   于是页面只能事后喊 pet:focus 程序化 Activate。
                     *   而 Chromium 判断"要不要开输入法"跟的是**正常激活流程**：
                     *   程序化激活 ⇒ 它认为窗口没被真正激活 ⇒ 输入法不组字 ⇒ 只能打英文。
                     *
                     *   先点一下 DSH 之所以"能绕过去"：系统先走了一遍正常切前台，
                     *   再点输入框时那次程序化激活正好落在"已经是前台"的状态上。
                     *
                     * ## 修法
                     *   聊天框 = 用户明确要打字 ⇒ 这段时间窗口本就该可激活。
                     *   打开时才摘掉 NOACTIVATE（点击输入框就是一次**正常激活**），
                     *   关闭时再装回去（平时点她依旧不抢焦点、不闪、不压鲸鱼层）。
                     *
                     * ⚠️ 只是摘标志，不主动 Activate —— 打开聊天框那一下不该抢焦点；
                     *    真正的激活发生在用户点输入框那一刻，由系统正常完成。 */
                    bool chatOpen = (msg == "pet:chat:open");
                    ChatOpen = chatOpen;
                    try
                    {
                        long exc = GetEx();
                        if (chatOpen)
                        {
                            if ((exc & WS_EX_NOACTIVATE) != 0)
                                SetWindowLongPtr(Hwnd, GWL_EXSTYLE, new IntPtr(exc & ~WS_EX_NOACTIVATE));
                            Log("chat open -> NOACTIVATE 摘掉（点击输入框走正常激活，输入法才会组字）");
                        }
                        else
                        {
                            SetWindowLongPtr(Hwnd, GWL_EXSTYLE, new IntPtr(exc | WS_EX_NOACTIVATE));
                            Log("chat close -> NOACTIVATE 装回（点她不再抢焦点）");
                        }
                    }
                    catch (Exception exc2) { Log("chat open/close EXC: " + exc2.Message); }
                }
                else if (msg == "pet:focus")
                {
                    // 🔴 主人「输入框点击之后依旧没对话」：分层透明窗默认拿不到键盘焦点。
                    //    页面点进输入框时喊这一声，宿主主动把自己激活（并把焦点交给 WebView），
                    //    键盘事件才真的进得去。失焦由页面发 pet:blur 交回。
                    // ⚠️ 必须防抖：Activate 会让页面再次触发 focus ⇒ 又发 pet:focus ⇒ 死循环
                    //    （实测每秒刷 7 次、日志被 pet:focus 冲满）。同一状态 600ms 内只处理一次。
                    long nowTicks = DateTime.UtcNow.Ticks;
                    if (nowTicks - LastFocusAt < TimeSpan.TicksPerMillisecond * 600) return;
                    LastFocusAt = nowTicks;
                    Win.Dispatcher.BeginInvoke(new Action(() =>
                    {
                        try
                        {
                            // 🔴🔴 v0.5.26 主人报"还是打不了字"：Win.IsActive 在 NOACTIVATE
                            //  窗口上会误报 true（WPF 内部概念 ≠ 系统前台）⇒ 旧的
                            //  "already active, skip" 把激活整段跳掉，键盘永远进不来。
                            //  ⇒ 无条件全流程：① 摘 NOACTIVATE ② Activate
                            //  ③ 系统前台校验（不符就 SetForegroundWindow 补刀）。
                            long exn = GetEx() & ~WS_EX_NOACTIVATE;
                            SetWindowLongPtr(Hwnd, GWL_EXSTYLE, new IntPtr(exn));
                            if (Win.WindowState == WindowState.Minimized) Win.WindowState = WindowState.Normal;
                            Win.Activate();
                            Win.Topmost = true;
                            try { Wv.Focus(); } catch { }

                            /* 🔴🔴🔴 2026-11-10 主人报「只能打英文，打不了中文」
                             *   （必须先点一下 DSH 才能打中文）
                             *
                             * ## 现场（tools/ime-diag.mjs 实测）
                             *   点完输入框后：
                             *     GetForegroundWindow      = 桌宠主窗 ✓
                             *     ex-style                 = 0x00080088（NOACTIVATE 已摘掉 ✓）
                             *     GetGUIThreadInfo.hwndFocus = Chrome_WidgetWin_0
                             *                                  rect = 200,40,200,40 ⇒ **0×0 窗口**
                             *
                             * ## 为什么这会让中文打不出来
                             *   IME（微软拼音是 TSF 输入法）是挂在**线程的焦点窗口**上的，
                             *   而且要知道"光标在哪"才能弹出候选框。焦点落在一个 0×0 的
                             *   隐藏窗口上 ⇒ IME 认为没有可用的输入位置 ⇒ **不启动组字**。
                             *   英文不需要组字，所以照样能打 —— 这就是"只能英文"的真因。
                             *
                             * ## 修法：走 Windows 标准的"抢前台 + 设焦点"序列
                             *   ① AttachThreadInput 把自己和当前前台线程的输入队列**临时接上**
                             *      —— 这是绕开 SetForegroundWindow 前台锁的标准做法；
                             *   ② SetForegroundWindow(主窗)；
                             *   ③ **SetFocus(主窗)**：把线程焦点设在**顶层窗口**上，
                             *      而不是让 Chromium 的隐藏子窗抢走；
                             *      顶层的矩形是 937×1298、光标位置有意义 ⇒ IME 能正常组字；
                             *   ④ 解开 AttachThreadInput（必须解开，否则两个线程输入队列永久串在一起）。
                             *   ⚠️ 顺序不能反：先 Attach 再 SetForegroundWindow 才有效；
                             *      解开要放在 SetFocus 之后，否则焦点会被回退。 */
                            try
                            {
                                IntPtr fgWnd = GetForegroundWindow();
                                uint fgPidDummy = 0;
                                uint fgTid = fgWnd == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fgWnd, out fgPidDummy);
                                uint myTid = GetCurrentThreadId();
                                bool attached = false;
                                if (fgTid != 0 && fgTid != myTid)
                                    attached = AttachThreadInput(myTid, fgTid, true);
                                SetForegroundWindow(Hwnd);
                                SetFocus(Hwnd);
                                if (attached) AttachThreadInput(myTid, fgTid, false);
                                Log("pet:focus -> attach=" + attached + " setFocus(top) done");
                            }
                            catch (Exception exa) { Log("focus attach EXC: " + exa.Message); }

                            IntPtr fg = GetForegroundWindow();
                            if (fg != Hwnd) SetForegroundWindow(Hwnd);
                            bool okfg = GetForegroundWindow() == Hwnd;
                            Log("pet:focus -> activated, foreground=" + (okfg ? "ok" : "FAIL"));
                        }
                        catch (Exception exf) { Log("focus EXC: " + exf.Message); }
                    }));
                }
                else if (msg == "pet:blur")
                {
                    // ⭐ v0.5.25：页面放弃焦点 ⇒ 恢复 NOACTIVATE（点击不再抬层级，防小小鱼闪烁）
                    // 🔴 v0.5.31 防抖：激活链里的 Wv.Focus() 会抖掉 DOM 焦点 ⇒ blur 在
                    //    focus 后几毫秒就到，NOACTIVATE 被立刻恢复、键盘从此进不来
                    //    （实测 22:01:24.447 focus → .452 blur，仅隔 5ms，主人打字无反应）。
                    //    页面侧已按 document.hasFocus() 分流自愈，这里是第二道闸。
                    long blurTicks = DateTime.UtcNow.Ticks;
                    if (blurTicks - LastFocusAt < TimeSpan.TicksPerMillisecond * 600)
                    {
                        Log("pet:blur -> focus 后 600ms 内，判为激活抖动，忽略");
                    }
                    else
                    {
                        try
                        {
                            /* 🔴 2026-11-10：聊天框还开着就别装回去 ——
                               装回 NOACTIVATE = 输入法不再组字（主人报的"只能英文"）。
                               等 chat:close 再恢复。 */
                            if (ChatOpen)
                            {
                                Log("pet:blur -> 聊天框还开着，NOACTIVATE 先不装回（否则输入法失效）");
                            }
                            else
                            {
                                long exb = GetEx() | WS_EX_NOACTIVATE;
                                SetWindowLongPtr(Hwnd, GWL_EXSTYLE, new IntPtr(exb));
                                Log("pet:blur -> page 放弃焦点, NOACTIVATE 恢复");
                            }
                        }
                        catch { }
                    }
                }
                else if (msg.StartsWith("pet:danmaku:"))
                {
                    // 主人 2026-10-25：「我要的是全屏弹幕跟局域弹幕」
                    //   full  ⇒ 开独立全屏覆盖窗；local/off ⇒ 关掉那个窗（局域在她自己窗口里画）
                    string m = msg.Substring("pet:danmaku:".Length);
                    DanmakuMode = (m == "full") ? "full" : (m == "local" ? "local" : "off");
                    Log("danmaku mode -> " + DanmakuMode);
                    Win.Dispatcher.BeginInvoke(new Action(() =>
                    {
                        try { EnsureDanmakuWindow(DanmakuMode == "full"); } catch (Exception exd) { Log("danmaku toggle EXC: " + exd.Message); }
                        try { PushDanmakuModeWith(DanmakuMode); } catch { }
                    }));
                }
                else if (msg.StartsWith("pet:danmaku-preset:"))
                {
                    /* 主窗口刚点了「关闭/恢复预设弹幕」：不要等状态文件回读，立刻推给全屏页。 */
                    bool off = msg.Substring("pet:danmaku-preset:".Length).Trim() == "1";
                    PresetDanmakuOff = off;
                    PushDanmakuPresetWith(off);
                }
                else if (msg.StartsWith("pet:persona:"))
                {
                    DanmakuPersona = msg.Substring("pet:persona:".Length);
                    Log("persona -> " + DanmakuPersona + "（全屏弹幕台词跟着换）");
                    try { PushDanmakuMode(); } catch { }
                }
                else if (msg.StartsWith("pet:viewer:"))
                {
                    /* ⭐⭐ 2026-10-27 主人方案：
                       「可以满屏飘观众评论但是要回的那句话要飘在小鱼的头上…」
                       ⇒ 局域弹幕在她自己那个窗口里画；**全屏**弹幕是另一个独立窗口，
                         它不知道观众说了什么 ⇒ 由宿主转一手。
                       ⚠️ 只转发"该飘的"（页面已经按 float 过滤过），
                          这里不再做任何判断 —— 判断只在一处，别两处各判一半。 */
                    string vt = msg.Substring("pet:viewer:".Length);
                    /* 末尾 '|g' = 礼物（页面用一行协议传过来，避免 JSON 往返）。
                       ⚠️ 只切**最后一个**分隔符：评论正文里可能有 '|'。 */
                    bool vgift = false;
                    if (vt.EndsWith("|g", StringComparison.Ordinal))
                    {
                        vgift = true;
                        vt = vt.Substring(0, vt.Length - 2);
                    }
                    if (!string.IsNullOrEmpty(vt))
                    {
                        var wv0 = DanmakuWv;
                        if (wv0 != null && wv0.CoreWebView2 != null)
                        {
                            try
                            {
                                wv0.CoreWebView2.ExecuteScriptAsync(
                                    "window.__dmViewer && window.__dmViewer("
                                    + JsString(vt) + "," + (vgift ? "true" : "false") + ");");
                            }
                            catch (Exception exv) { Log("viewer 转发 EXC: " + exv.Message); }
                        }
                    }
                }
                else if (msg.StartsWith("pet:saydm:"))
                {
                    /* 全屏模式下她日常说的话：页面 → 宿主 → 全屏页 __dmSay。
                       ⚠️ 只转发，不做文案判断（判断只有一处，别两边各判一半）。 */
                    PushSayDm(msg.Substring("pet:saydm:".Length));
                }
                else if (msg.StartsWith("pet:subtitle:"))
                {
                    // ⭐ 字幕模式（2026-10-26）：normal（普通）/ live（直播间）
                    //   只记状态 —— 原生右键菜单里那枚二级要标 ✔。
                    //   ⚠️ 配置本身走页面 HTTP（cmdWrite），这条只是**通知**。
                    string sm = msg.Substring("pet:subtitle:".Length);
                    SubtitleMode = (sm == "live") ? "live" : "normal";
                    Log("subtitle mode -> " + SubtitleMode);
                    // 🔴 全屏弹幕窗是**另一套实现**（不加载 pet.js）⇒ 它得知道现在是哪个模式
                    //   不然切到直播间模式，全屏还是满屏"主人加油呀～"（主人当场报的）。
                    try { PushDanmakuMode(); } catch { }
                }
                else if (msg.StartsWith("pixels:"))
                {
                    Log("pixels: " + msg.Substring(7));
                }
                else if (msg.StartsWith("sfx:"))
                {
                    PlaySfx(msg.Substring(4).Trim());
                }
            }
            catch (Exception ex4) { Log("msg EXC: " + ex4.Message); }
        };

        core.NavigationCompleted += (s2, e2) =>
        {
            Log("nav completed ok=" + e2.IsSuccess);
            // ⭐ 把窗口几何注给页面（主人 2026-10-25「文本框显示不完全」的配套）：
            //    页面要靠 --bubble-band 算画布边长 = 窗口高 - 气泡带。
            //    不注进去，页面就不知道上面那 170px 是气泡专用的，会按整窗算尺寸 ⇒ 人物变形。
            try
            {
                string geo = "try{document.documentElement.style.setProperty('--bubble-band','" + BubbleBand + "px');" +
                             "document.documentElement.style.setProperty('--canvas-w','" + CanvasW + "px');" +
                             "document.documentElement.style.setProperty('--foot-gap','" + FootGap + "px');" +
                             "window.__petLayout && window.__petLayout();}catch(e){}";
                /* 🔴 2026-11-10：页面刚加载 ⇒ 聊天框一定是关的。
                   万一上一次是"聊天框开着"时页面崩了/重载了，ChatOpen 会残留 true，
                   NOACTIVATE 就一直不回装 ⇒ 她会开始抢焦点、闪。
                   ⇒ 每次导航完成都强制复位一次。 */
                try
                {
                    ChatOpen = false;
                    long exr = GetEx();
                    if ((exr & WS_EX_NOACTIVATE) == 0)
                        SetWindowLongPtr(Hwnd, GWL_EXSTYLE, new IntPtr(exr | WS_EX_NOACTIVATE));
                }
                catch { }
                core.ExecuteScriptAsync(geo).ContinueWith(tg =>
                {
                    try { Log("geometry injected: canvas=" + CanvasW + " band=" + BubbleBand + " foot=" + FootGap + " win=" + WW + "x" + WH); } catch { }
                });
            }
            catch (Exception exg) { Log("geometry inject EXC: " + exg.Message); }
            var probeTask = core.ExecuteScriptAsync(
                "JSON.stringify({gl:!!document.getElementById('gl'),err:((document.getElementById('load-error')||{}).textContent||'')," +
                "w:((document.getElementById('gl')||{}).width||0),bg:getComputedStyle(document.body).backgroundColor," +
                "vw:innerWidth,vh:innerHeight,dpr:devicePixelRatio,act:typeof window.__petAct})");
            probeTask.ContinueWith(t3 => { Log("probe: " + (t3.IsFaulted ? "FAULT" : t3.Result)); });
        };

        string url = ResolvePageUrl();
        Log("navigating: " + url);
        Wv.Source = new Uri(url);
    }

    // ══════════════════════════════════════════════════════════════
    // 全屏弹幕层（主人 2026-10-25：「我要的是全屏弹幕跟局域弹幕，
    //   但是你好像都用一个窗口画了，属于局域内的窗口」）
    // ──────────────────────────────────────────────────────────────
    // 单独开一个**覆盖整块屏幕**的窗口，专门画弹幕：
    //   · 全屏弹幕 ⇒ 这个窗显示（铺满屏幕，弹幕从右边飘到左边）
    //   · 局域弹幕 ⇒ 这个窗隐藏，弹幕在她自己窗口里飘（跟着她走）
    // 关键点是这个窗必须**点击穿透**（WS_EX_TRANSPARENT），否则满屏的弹幕层会把
    // 桌面和所有应用都挡住点不了 —— 这是全屏 overlay 最大的坑。
    // 复用同一个 WebView2 user data folder 会 0x800700AA，所以它用**自己的 udf**。
    public static Window DanmakuWin;
    public static WebView2 DanmakuWv;          // 2026-11-02：只做隐藏的队列/文案控制�?
    public static Canvas DanmakuCanvas;         // 原生 WPF 文字层（真正上屏的弹幕）
    static DispatcherTimer DanmakuRenderTimer;  // Plan B2: 60fps render pump
    static readonly List<FrameworkElement> DanmakuNativeItems = new List<FrameworkElement>();
    /* 🔴 2026-11-12 主人要「每秒十几条」：9 条滚动轨道 ÷ 7 秒 = 1.29 条/秒，
     *   这是物理天花板。24 条轨道 + 同轨前后三条错开 = 等效 72 条在飞，
     *   配合 5.5–7 秒滚动时长 ≈ 10–13 条/秒新弹幕吞吐。 */
    static readonly long[] DanmakuNativeLaneFree = new long[48];
    /* 同轨第二条只能在前一条已飞过半屏后进；否则会叠字。 */
    static readonly long[] DanmakuNativeLaneTail = new long[48];
    /* 同轨第三条的入场时刻（第一条走到 2/3 屏）。 */
    static readonly long[] DanmakuNativeLaneTail2 = new long[48];

    /// <summary>滚动弹幕能用几条轨道。
    /// ⭐ 2026-11-23 屏幕适配：轨道数跟字号/屏幕高度一起算（6~48）。
    ///   1080p 约 23 条、4K 约 43 条、小窗口自动减轨；字号越大行高越大。</summary>
    static int DanmakuLaneCount(double ch, double fontSize)
    {
        int n = DanmakuFit.LaneCount(ch, fontSize);
        if (n > DanmakuNativeLaneFree.Length) n = DanmakuNativeLaneFree.Length;
        return n;
    }
    class DanmakuNativeItem
    {
        public string Text;
        public string Color;
        public double FontSize;
        public double DurationMs;
        public double Opacity;
        /* ⭐ 2026-11-04 电影弹幕分层：scroll | top | bottom | pop + 固定形态停留时长 */
        public string Form;
        public double HoldMs;
        /* ⭐ 2026-11-12：high/shield 才允许同轨错开 + 更短停留。 */
        public string Density;
        /* ⭐ 2026-11-25：按来源清屏（movie/game/say/...）。 */
        public string Kind;
        /* ⭐ 2026-11-12：启动弹幕导演指定的轨道/槽位（-1 = 由宿主自选）。 */
        public int Lane = -1;
        public int Slot = -1;
    }
    /* 原生层的轨道预约记录：清 movie 时只释放 movie 占的槽，
       不能把游戏/聊天正在用的轨道一起重置（否则会叠字或断流）。 */
    class DanmakuNativeReservation
    {
        public string Kind;
        public string Form;
        public int Slot;
        public long EndAt;
        public long Tail1;
        public long Tail2;
    }
    static readonly Queue<DanmakuNativeItem> DanmakuNativeQueue = new Queue<DanmakuNativeItem>();
    static readonly List<DanmakuNativeReservation> DanmakuNativeReservations = new List<DanmakuNativeReservation>();
    /* 全屏页还没 ready 时，主窗口发来的“她说的话”先存这里，导航完成后再补发。 */
    static readonly Queue<string> PendingSayDm = new Queue<string>();
    /* 🔴 2026-11-12：固定槽 3→4 / 弹出网格 4×3→6×4。
     *   原来 6 个固定槽 + 12 格 ÷ 2.6 秒 ≈ 6.9 条/秒的上限；现在 8 槽 + 24 格。 */
    const int DanmakuNativeFixedSlots = 4;
    const int DanmakuNativePopCols = 6;
    const int DanmakuNativePopRows = 4;
    static readonly long[] DanmakuNativeTopFree = new long[4];       // 顶部 4 个槽位
    static readonly long[] DanmakuNativeBottomFree = new long[4];    // 底部 4 个槽位
    static readonly long[] DanmakuNativePopFree = new long[DanmakuNativePopCols * DanmakuNativePopRows];
    static readonly Random DanmakuNativeRng = new Random();
    static System.Net.Sockets.TcpListener DanmakuTcpL = null;

    // ── 日记本窗口（主人 2026-10-25：「日记要不要弄个简单的阅读页面弄成日记本的形状」）──
    //    跟弹幕层相反：这是个**要能读、能点、能翻页**的普通窗，不做点击穿透、不做透明。
    //    udf 单独一份，理由同上（同一 udf 复用到两个控件会 0x800700AA）。
    public static Window DiaryWin;
    public static WebView2CompositionControl DiaryWv;
    static bool DiaryWvInitStarted = false;

    /// <summary>开/关日记本。已开着就关掉（同一个菜单项当成开关用）。</summary>
    static void ToggleDiaryWindow()
    {
        try
        {
            if (DiaryWin != null)
            {
                Log("diary window -> close (toggle)");
                try { DiaryWin.Close(); } catch { }
                DiaryWin = null; DiaryWv = null; DiaryWvInitStarted = false;
                return;
            }
            BuildDiaryWindow();
        }
        catch (Exception ex) { Log("diary win EXC: " + ex.Message); }
    }

    static void BuildDiaryWindow()
    {
        /* 🔴 2026-11-06 大幅整改：原版 1000×700 深色大窗 + 页面 780px 纸页，
         *   两边各留一大条黑边 ⇒ 主人看到的是一块大 Windows 窗口。
         *   现在只做 620×700 的透明纸页窗；定位用 WPF 的 DIP 工作区（和窗口 Left/Top 同一套），
         *   不再混用 PhysicalWorkArea（那会把 620 DIP 在 1.8 缩放屏上摆出屏幕右边）。 */
        var wa = SystemParameters.WorkArea;
        /* 🔴🔴 2026-11-10 主人：「日记本的阴影，太丑了，重新设计」
         *
         * 阴影要"好看"就必须有**地方画**：`#book` 用 inset 留出的那圈透明边
         * 就是阴影的生存空间。旧版 inset 只有 16/18/18/18，而最外那层阴影
         * 要 72px 扩散 ⇒ 直接被窗口边缘切平 ⇒ 主人看到的是**一圈硬边**，
         * 纸页像被"裁"出来的，不像浮在桌上。这就是"丑"的真正来源。
         *
         * ⇒ 窗口 620×700 保持不变（桌面位置/观感不变），
         *   但页面里 `#book` 的 inset 改成 26/30/30/30，
         *   等于给阴影留了 26~30px 的余量；纸页本体 560×644 依然够宽。
         * ⚠️ 这比"把窗口加大"好：窗口尺寸不变 ⇒ 摆位、贴她旁边的算法全不用动。 */
        double w = Math.Min(620, wa.Width - 80);
        double h = Math.Min(700, wa.Height - 80);
        DiaryWin = new Window();
        /* 透明分层窗（AllowsTransparency）+ 页面透明背景 ⇒ 只看到纸页；
         * 620×700，贴在桌宠旁边（右边放不下就换左边）；
         * 淡入 180ms，Deactivated 时自动合上，像把本子收起来。 */
        DiaryWin.WindowStyle = WindowStyle.None;
        DiaryWin.ResizeMode = ResizeMode.NoResize;
        DiaryWin.AllowsTransparency = true;
        DiaryWin.Background = Brushes.Transparent;
        DiaryWin.Title = "她的日记";
        DiaryWin.Width = w;
        DiaryWin.Height = h;

        /* 贴在桌宠旁边：优先右侧；右侧不够就放左侧；再夹回工作区。 */
        double left = wa.Left + (wa.Width - w) / 2;
        double top = wa.Top + (wa.Height - h) / 2;
        if (Win != null)
        {
            left = Win.Left + Win.Width - 22;
            if (left + w > wa.Right - 12) left = Win.Left - w + 22;
            top = Win.Top - 24;
        }
        left = Math.Max(wa.Left + 10, Math.Min(left, wa.Right - w - 10));
        top = Math.Max(wa.Top + 10, Math.Min(top, wa.Bottom - h - 10));
        DiaryWin.Left = left;
        DiaryWin.Top = top;
        DiaryWin.ShowInTaskbar = false;
        DiaryWin.Topmost = true;

        DiaryWv = new WebView2CompositionControl();
        DiaryWv.AllowExternalDrop = false;
        DiaryWv.DefaultBackgroundColor = System.Drawing.Color.FromArgb(0, 0, 0, 0);
        DiaryWin.Content = DiaryWv;

        DiaryWin.Closed += (s, e) =>
        {
            Log("diary window closed");
            DiaryWin = null; DiaryWv = null; DiaryWvInitStarted = false;
        };
        /* 点桌面/DSH 就收起：本子是贴在她旁边的，不该一直挡着主人做事。 */
        DiaryWin.Deactivated += (s, e) =>
        {
            if (DiaryWin == null) return;
            try { DiaryWin.Close(); } catch { }
        };
        DiaryWin.Opacity = 0;
        DiaryWin.Show();
        try
        {
            DiaryWin.BeginAnimation(Window.OpacityProperty,
                new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(180)));
        }
        catch { }
        Log("diary window shown " + (int)w + "x" + (int)h + " at " + (int)left + "," + (int)top + " (dip)");

        if (DiaryWvInitStarted) return;
        DiaryWvInitStarted = true;
        string exeDir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
        string udf = Path.Combine(exeDir, "pet-udf-diary" + Suffix);
        try { if (!Directory.Exists(udf)) Directory.CreateDirectory(udf); } catch { }
        var opts = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
        CoreWebView2Environment.CreateAsync(null, udf, opts).ContinueWith(t =>
        {
            if (t.IsFaulted) { Log("diary env FAULT: " + t.Exception.GetBaseException().Message); return; }
            var env = t.Result;
            if (DiaryWin == null || DiaryWv == null) return;
            DiaryWin.Dispatcher.BeginInvoke(new Action(() =>
            {
                try
                {
                    DiaryWv.EnsureCoreWebView2Async(env).ContinueWith(t2 =>
                    {
                        if (t2.IsFaulted) { Log("diary core FAULT: " + t2.Exception.GetBaseException().Message); return; }
                        if (DiaryWin == null || DiaryWv == null) return;
                        DiaryWin.Dispatcher.BeginInvoke(new Action(() =>
                        {
                            try
                            {
                                var st = DiaryWv.CoreWebView2.Settings;
                                st.AreDefaultContextMenusEnabled = false;
                                st.IsStatusBarEnabled = false;
                                st.AreDevToolsEnabled = false;
                                DiaryWv.CoreWebView2.NavigationCompleted += (s3, e3) =>
                                    Log("diary nav completed ok=" + e3.IsSuccess);
                                // 页面喊 diary:close（按 Esc）⇒ 宿主自己关（WebView2 里 window.close() 是空操作）
                                DiaryWv.CoreWebView2.WebMessageReceived += (s4, e4) =>
                                {
                                    try
                                    {
                                        string dm = e4.TryGetWebMessageAsString();
                                        if (string.IsNullOrEmpty(dm)) return;
                                        Log("diary page: " + dm);
                                        if (dm == "diary:close" && DiaryWin != null)
                                            DiaryWin.Dispatcher.BeginInvoke(new Action(() => { try { DiaryWin.Close(); } catch { } }));
                                        /* ⭐ 2026-10-26：日记窗改成**无边框**（去掉系统那个
                                         *   大关闭按钮）⇒ 没有标题栏可拖 ⇒ 页面在页眉上
                                         *   按下时喊一声 diary:drag，宿主用 DragMove 拖。
                                         *   （跟桌宠窗口一样的原生手法，稳。） */
                                        else if (dm == "diary:drag" && DiaryWin != null)
                                            DiaryWin.Dispatcher.BeginInvoke(new Action(() =>
                                            {
                                                try { DiaryWin.DragMove(); }
                                                catch (Exception exd) { Log("diary drag EXC: " + exd.Message); }
                                            }));
                                    }
                                    catch { }
                                };
                                int port = StaticServerPort;
                                if (port <= 0)
                                {
                                    /* 🔴 2026-11-15 开机竞态：桌宠刚拉起的前几秒静态服务还没绑端口，
                                       原来直接 return ⇒ 日记窗空白（主人重启 DSH 后马上点日记本实报：
                                       12:35:04 开窗 = 静态服务 12:35:05.7 才就绪）。
                                       ⇒ 窗口纸页先显示，导航等静态服务就绪再补（最多 ~12 秒）。 */
                                    Log("diary: 静态服务未就绪，等它起来再导航（开机竞态）");
                                    var wait = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(300) };
                                    int waited = 0;
                                    wait.Tick += (sW, eW) =>
                                    {
                                        waited += 300;
                                        if (DiaryWin == null || DiaryWv == null || DiaryWv.CoreWebView2 == null) { wait.Stop(); return; }
                                        if (StaticServerPort > 0)
                                        {
                                            wait.Stop();
                                            try
                                            {
                                                string apiW = ApiBase();
                                                string urlW = "http://127.0.0.1:" + StaticServerPort + "/tools/pet-page/diary.html?v=20261110a&t=" + DateTime.Now.Ticks
                                                    + (string.IsNullOrEmpty(apiW) ? "" : ("&api=" + Uri.EscapeDataString(apiW)));
                                                Log("diary navigating (after wait " + waited + "ms): " + urlW);
                                                DiaryWv.Source = new Uri(urlW);
                                            }
                                            catch (Exception exW) { Log("diary retry nav EXC: " + exW.Message); }
                                        }
                                        else if (waited >= 12000)
                                        {
                                            wait.Stop();
                                            Log("diary: 静态服务 12 秒还没就绪，放弃本次导航（窗口可关掉重开）");
                                        }
                                    };
                                    wait.Start();
                                    return;
                                }
                                // 把接口地址直接写进 URL：页面不用猜后端在哪（跨域已由宿主侧 CORS 放行）
                                string api = ApiBase();
                                string url = "http://127.0.0.1:" + port + "/tools/pet-page/diary.html?v=20261110a&t=" + DateTime.Now.Ticks
                                    + (string.IsNullOrEmpty(api) ? "" : ("&api=" + Uri.EscapeDataString(api)));
                                Log("diary navigating: " + url);
                                DiaryWv.Source = new Uri(url);
                            }
                            catch (Exception ex3) { Log("diary post-core EXC: " + ex3.Message); }
                        }));
                    });
                }
                catch (Exception ex2) { Log("diary ensure EXC: " + ex2.Message); }
            }));
        });
    }

    /// <summary>共享读一个文本文件。
    /// 🔴 2026-11-07 EBUSY：File.ReadAllText 默认 FileShare.Read（只读共享），
    /// 会把文件锁成"别人不能写"——Node 那边写状态文件就报
    /// "resource busy or locked"。状态/位置文件必须用 ReadWrite | Delete 共享读。</summary>
    static string ReadSharedText(string path)
    {
        using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        using (var sr = new StreamReader(fs, Encoding.UTF8, true))
            return sr.ReadToEnd();
    }

    /// <summary>从状态文件里读 api 基址（页面和日记本都靠它找后端）。</summary>
    /* 🔴 2026-11-14 毒丸自愈：状态文件里的 api 偶发是相对路径（origin 为空那拍
       写坏的，node 侧毒丸会让它一直相对）⇒ 代理全线 503。这里记住**最后一个
       有效**的 api，文件里坏就用它；坏值也限频记一笔。 */
    static string LastGoodApiBase = "";

    static string ApiBase()
    {
        try
        {
            if (!File.Exists(StateFile)) return LastGoodApiBase;
            string txt = ReadSharedText(StateFile).TrimStart('\uFEFF');
            var j = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(txt);
            if (j != null && j.ContainsKey("api") && j["api"] is string)
            {
                string api = ((string)j["api"]).Trim();
                bool abs = api.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                    || api.StartsWith("https://", StringComparison.OrdinalIgnoreCase);
                if (abs) { LastGoodApiBase = api; return api; }
                /* 相对/空：用最后一个有效的（限频记一笔，别刷日志） */
                if (!string.IsNullOrEmpty(LastGoodApiBase))
                {
                    if ((Environment.TickCount - LastBadApiLogAt) > 10000)
                    {
                        LastBadApiLogAt = Environment.TickCount;
                        Log("api base 是相对路径（毒丸），用缓存的好值兜底");
                    }
                    return LastGoodApiBase;
                }
            }
        }
        catch { }
        return LastGoodApiBase;
    }
    static int LastBadApiLogAt = -100000;

    // ── 父进程监视：DSH 一退，她也跟着退 ─────────────────────────────────────
    // 主人 2026-10-25：「关闭 DSH 没有关闭宠物面板」。
    // 记录起我时的父进程 pid，每 2 秒看它还在不在；连续 3 次都查不到才退。
    //
    // 🔴 踩过的雷（第一次就是这样把自己秒关了）：判活**不能用 Process.GetProcessById**。
    //    父进程（Electron 主进程）句柄权限受限时，GetProcessById 会抛
    //    "Access is denied"（Win32Exception），我当时 catch 之后一律当成"进程没了"，
    //    结果 she 一启动就把自己判死（日志：parent pid=1820 gone -> exit now，而 1820 活得好好的）。
    //    正解：用 Win32 OpenProcess(SYNCHRONIZE|PROCESS_QUERY_LIMITED_INFORMATION) 判活，
    //    拿不到权限时返回 ERROR_ACCESS_DENIED(5) —— **有权限错误 = 进程存在**，不能算死。
    static int ParentPid = 0;
    static int ParentMisses = 0;

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);
    const uint SYNCHRONIZE = 0x00100000;
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const int ERROR_ACCESS_DENIED = 5;

    /// <summary>父进程还活着吗。只有"确实不存在"(ERROR_INVALID_PARAMETER) 才算死。</summary>
    static bool ParentAlive()
    {
        IntPtr h = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)ParentPid);
        if (h != IntPtr.Zero)
        {
            try
            {
                // 句柄拿到了再看它有没有真的退出（pid 可能被复用）
                using (var p = Process.GetProcessById(ParentPid))
                {
                    if (p.HasExited) return false;
                }
            }
            catch
            {
                // GetProcessById 出错但句柄是有效的 ⇒ 进程在，只是查询受限
                return true;
            }
            finally { CloseHandle(h); }
            return true;
        }
        int err = Marshal.GetLastWin32Error();
        // 没有权限 ≠ 不存在（这是本机进程，权限错误说明它还占着 pid）
        if (err == ERROR_ACCESS_DENIED) return true;
        return false;
    }

    /// <summary>抓父进程 pid。取不到就返回 false（那就退化成只靠状态文件）。</summary>
    static bool ResolveParentPid()
    {
        try
        {
            // 优先用 WMI 查真正的父进程（比 "父 pid = 我 pid" 那套猜测可靠得多）
            string q = "SELECT ParentProcessId FROM Win32_Process WHERE ProcessId = " + Process.GetCurrentProcess().Id;
            var mo = new System.Management.ManagementObjectSearcher(q);
            foreach (System.Management.ManagementObject o in mo.Get())
            {
                object v = o["ParentProcessId"];
                if (v != null) { int pid = Convert.ToInt32(v); if (pid > 0) { ParentPid = pid; return true; } }
            }
        }
        catch (Exception ex) { Log("parent pid resolve EXC: " + ex.Message); }
        return false;
    }

    static void StartParentWatch()
    {
        try
        {
            if (!ResolveParentPid())
            {
                Log("parent watch: 拿不到父 pid，退化为只靠状态文件");
                return;
            }
            if (ParentPid <= 4) { Log("parent watch: 父 pid 可疑(" + ParentPid + ")，不启用"); return; }
            Log("parent watch: parent pid=" + ParentPid);
            var t = new DispatcherTimer();
            t.Interval = TimeSpan.FromSeconds(2);
            t.Tick += (s, e) =>
            {
                try
                {
                    if (ParentAlive()) { ParentMisses = 0; return; }
                    ParentMisses++;
                    if (ParentMisses < 3) return;   // 连续 3 次（≈6 秒）都确认没了才动手
                    Log("parent pid=" + ParentPid + " gone -> exit now");
                    try { if (DiaryWin != null) DiaryWin.Close(); } catch { }
                    try
                    {
                        foreach (Window w in Application.Current.Windows) { try { w.Close(); } catch { } }
                    }
                    catch { }
                    try { Application.Current.Shutdown(0); } catch { }
                }
                catch (Exception ex2) { Log("parent watch EXC: " + ex2.Message); }
            };
            t.Start();
        }
        catch (Exception ex) { Log("parent watch start EXC: " + ex.Message); }
    }

    /* ══════════════════════════════════════════════════════════════════
     * ⭐⭐ 2026-10-26 修「桌面点不了」
     *
     * ## 现象
     *   开着全屏弹幕时，**整个桌面点不动** —— 浏览器、任务栏、所有应用都点不到。
     *
     * ## 真因
     *   原来给弹幕层加了 **WS_EX_TRANSPARENT** 就以为"点击穿透"了。
     *   ⚠️ 但 WS_EX_TRANSPARENT 只影响**绘制顺序**（谁先画），
     *      **完全不影响命中测试** ⇒ 一个满屏 Topmost 窗口照样吃掉所有点击。
     *
     * ## 修法
     *   接管 **WM_NCHITTEST**，命中测试一律返回 **HTTRANSPARENT**
     *   ⇒ Windows 认为"这个窗口不关心这个点" ⇒ 点击穿到下层窗口。
     *   （这是 Win32 里做"点击穿透覆盖层"的标准做法。）
     * ══════════════════════════════════════════════════════════════════ */
    static IntPtr DanmakuPrevWndProc = IntPtr.Zero;
    // ⚠️ C#5 的编译器要**具体的委托类型**（不能直接传方法组给
    //    Marshal.GetFunctionPointerForDelegate）⇒ 显式声明一个。
    internal delegate IntPtr WndProcDelegate(IntPtr h, uint msg, IntPtr wp, IntPtr lp);
    static WndProcDelegate DanmakuWndProcDelegate = DanmakuWndProc;

    static IntPtr DanmakuWndProc(IntPtr h, uint msg, IntPtr wp, IntPtr lp)
    {
        try
        {
            // 命中测试：永远"透明" ⇒ 点击穿到下层
            if (msg == WM_NCHITTEST) return new IntPtr(HTTRANSPARENT);
        }
        catch { }
        if (DanmakuPrevWndProc == IntPtr.Zero) return IntPtr.Zero;
        return CallWindowProc(DanmakuPrevWndProc, h, msg, wp, lp);
    }

    /* 2026-11-02：DWM 玻璃窗不�?layered 窗，单靠 SetWindowLongPtr 子类�?
       某些 WPF/DPI 组合下会�?HwndSource 的命中测试绕开；再挂一�?
       HwndSourceHook，确�?WM_NCHITTEST 一定回�?HTTRANSPARENT�?*/
    static IntPtr DanmakuHwndHook(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == (int)WM_NCHITTEST)
        {
            handled = true;
            return new IntPtr(HTTRANSPARENT);
        }
        return IntPtr.Zero;
    }

    /* ══════════════════════════════════════════════════════════════════
     * ⭐⭐ 2026-10-26 修「点全屏弹幕，等了 10 秒才出来」
     *
     * ## 实测证据（开着 full 之后的 dm:perf 采样）
     *     taskMed=4.5 taskMax=13499.2 dom=48 onScreen=0 off=0   <- 一条都没在屏上
     *     taskMed=4.5 taskMax=10496.4 dom=48 onScreen=0 off=0
     *     taskMed=4.5 taskMax=7499.2  dom=48 onScreen=0 off=0
     *     taskMed=4.5 taskMax=4499.9  dom=48 onScreen=0 off=0
     *     taskMed=4.5 taskMax=1497    dom=48 onScreen=0 off=0
     *     taskMed=4.5 taskMax=5.3     dom=48 onScreen=0 off=0
     *     taskMed=4.4 taskMax=5.5     dom=48 onScreen=1 off=0
     *     taskMed=4.5 taskMax=5.6     dom=48 onScreen=8 off=0
     * => 前 5 拍 onScreen=0，taskMax 一路 13 秒 => 页面里的**定时器被拖住**。
     *
     * ## 真因
     *   Chromium 会把**不可见**的 WebView 当后台标签页**节流**
     *   （setTimeout 压到 1 秒一次）。原来关弹幕走的是 DanmakuWin.Hide()
     *   => 下次开时它还是"不可见" => 要等它被唤醒 => 主人体感"等了 10 秒"。
     *
     * ## 修法
     *   **不要 Hide()**：改成把窗口"藏"到屏幕外 + 全透明
     *   => WebView 一直保持"可见" => **不被节流** => 下次开立刻就能动。
     * ══════════════════════════════════════════════════════════════════ */
    static double DanmakuSavedLeft = 0, DanmakuSavedTop = 0, DanmakuSavedW = 0, DanmakuSavedH = 0;
    static DispatcherTimer DanmakuClickTimer = null;
    static int DanmakuClickLastX = -99999, DanmakuClickLastY = -99999;
    /* 🔴🔴 2026-11-13 修「鼠标放下面又看不见字幕」：
     *   2026-11-03 的做法是：鼠标一进屏幕底部 320px，就把**整条底边**从弹幕窗区域里挖掉
     *   （为了避免播放器字幕菜单跟着小洞反复重排/闪烁）。
     *   代价是底部 4~5 条弹幕轨道直接消失；而且 `SetWindowRgn` 缩了再放大时，
     *   WPF 不会重画重新露出来的区域 —— 鼠标离开后底部仍是一片空白，像"字幕没了"。
     *   现在改成：**任何位置都不挖整条**，只用光标周围的 32×32 小洞做点击穿透。
     */
    static bool DanmakuHoleDirty = false;
    static int DanmakuHoleX = 0, DanmakuHoleY = 0;
    /* 🔴 2026-11-13 修「点设置要点两下」：
     *   8×8 的洞对鼠标来说太小——拖动时 30ms 的刷新只要慢一拍，第一下就点在弹幕窗上。
     *   现在洞放大到 32×32（光标周围 ±16px），并且移动按 50ms + 4px 节流刷新；
     *   鼠标停在按钮上再点，洞一定在按钮范围内。 */
    static int DanmakuHoleAppliedX = -99999, DanmakuHoleAppliedY = -99999;
    static int DanmakuLastRegionAt = 0;
    static bool DanmakuRegionFull = true;

    static void ApplyDanmakuHoleRegion(IntPtr h, int w, int ht, int x, int y)
    {
        IntPtr full = CreateRectRgn(0, 0, w, ht);
        IntPtr hole = CreateRectRgn(x - 16, y - 16, x + 16, y + 16);
        CombineRgn(full, full, hole, RGN_DIFF);
        SetWindowRgn(h, full, true); // 系统接管 full 的生命周期
        DeleteObject(hole);
        DanmakuHoleAppliedX = x;
        DanmakuHoleAppliedY = y;
        DanmakuLastRegionAt = Environment.TickCount;
        DanmakuRegionFull = false;
    }

    /* 2026-11-02：HTTRANSPARENT 只对同线程窗口有效（微软文档），
       全屏弹幕窗在另一个进程之上时，单纯返回 -1 仍会吃掉点击。
       这里用“窗口区域减去光标附近 32×32 小洞”的办法：光标所在点永远不属于
       弹幕窗，点击自然落到下层 DSH/桌面/浏览器；其余区域的弹幕照常显示。 */
    static void StartDanmakuClickThrough()
    {
        if (DanmakuClickTimer != null) return;
        Log("danmaku clickthrough timer start");
        DanmakuClickTimer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(30)
        };
        DanmakuClickTimer.Tick += (s, e) => UpdateDanmakuClickThroughRegion();
        DanmakuClickTimer.Start();
        UpdateDanmakuClickThroughRegion();
    }

    static bool DanmakuClickTickLogged = false;
    static bool DanmakuClickErrLogged = false;
    /* 🔴 2026-11-14 修「鼠标放在弹幕上面会有空格」：穿透洞跟着光标走，
       光标压在弹幕文字上时正好把文字抠掉一块（看着就是字中间空了一格）。
       这里判断光标是否压在某条弹幕上（画布坐标是 DIP）。
       ⚠️ 滚动条目的实际位置 = Canvas.GetLeft + RenderTransform(Translate) 的动画值。 */
    static bool DanmakuPointOverText(double xDip, double yDip)
    {
        try
        {
            if (DanmakuCanvas == null || DanmakuNativeItems.Count == 0) return false;
            const double pad = 6.0;
            for (int i = DanmakuNativeItems.Count - 1; i >= 0; i--)
            {
                var el = DanmakuNativeItems[i];
                if (el == null || el.Opacity <= 0.05) continue;
                double l = Canvas.GetLeft(el), t = Canvas.GetTop(el);
                if (double.IsNaN(l) || double.IsNaN(t)) continue;
                var tt = el.RenderTransform as TranslateTransform;
                if (tt != null && !double.IsNaN(tt.X)) l += tt.X;
                double w2 = el.ActualWidth, h2 = el.ActualHeight;
                if (w2 <= 0 || h2 <= 0) continue;
                if (xDip >= l - pad && xDip <= l + w2 + pad && yDip >= t - pad && yDip <= t + h2 + pad) return true;
            }
        }
        catch { }
        return false;
    }
    static void UpdateDanmakuClickThroughRegion()
    {
        try
        {
            if (!DanmakuClickTickLogged) { DanmakuClickTickLogged = true; Log("danmaku clickthrough tick"); }
            if (DanmakuWin == null || !DanmakuWin.IsVisible) return;
            POINT cur;
            if (!GetCursorPos(out cur)) return;
            bool moved = cur.X != DanmakuClickLastX || cur.Y != DanmakuClickLastY;
            /* 2026-11-14 REVERTED to the pre-trouble behavior (master: one known
               problem beats many new ones). The hole follows the cursor again
               exactly like before tonight: 32x32, 50ms+4px throttle, no hole over
               danmaku text. The "progress bar pops up on mouse move" issue returns
               with it - that is the original, known behavior. Any anti-disturb
               feature comes back only as a separately tested option. */
            if (!moved && !DanmakuHoleDirty) return;
            var h = new WindowInteropHelper(DanmakuWin).Handle;
            RECT wr;
            if (h == IntPtr.Zero || !GetWindowRect(h, out wr)) return;
            int w = wr.R - wr.L, ht = wr.B - wr.T;
            if (w <= 0 || ht <= 0) return;
            int x = cur.X - wr.L, y = cur.Y - wr.T;
            if (x < 0 || y < 0 || x >= w || y >= ht)
            {
                if (moved) { DanmakuClickLastX = cur.X; DanmakuClickLastY = cur.Y; }
                DanmakuHoleDirty = false;
                if (!DanmakuRegionFull)
                {
                    IntPtr fullOnly = CreateRectRgn(0, 0, w, ht);
                    SetWindowRgn(h, fullOnly, true);
                    DanmakuRegionFull = true;
                }
                return;
            }
            double dipX = x, dipY = y;
            try
            {
                double aw = DanmakuWin.ActualWidth, ah = DanmakuWin.ActualHeight;
                if (aw > 1 && ah > 1) { dipX = x * aw / w; dipY = y * ah / ht; }
            }
            catch { }
            if (DanmakuPointOverText(dipX, dipY))
            {
                if (moved) { DanmakuClickLastX = cur.X; DanmakuClickLastY = cur.Y; }
                DanmakuHoleDirty = false;
                if (!DanmakuRegionFull)
                {
                    IntPtr fullOnly = CreateRectRgn(0, 0, w, ht);
                    SetWindowRgn(h, fullOnly, true);
                    DanmakuRegionFull = true;
                }
                return;
            }
            if (moved)
            {
                DanmakuClickLastX = cur.X;
                DanmakuClickLastY = cur.Y;
                DanmakuHoleX = x;
                DanmakuHoleY = y;
                DanmakuHoleDirty = true;
            }
            if (!DanmakuHoleDirty) return;
            if (!DanmakuRegionFull
                && Math.Abs(DanmakuHoleX - DanmakuHoleAppliedX) + Math.Abs(DanmakuHoleY - DanmakuHoleAppliedY) < 4)
            {
                DanmakuHoleDirty = false;
                return;
            }
            if (DanmakuLastRegionAt != 0 && Environment.TickCount - DanmakuLastRegionAt < 50) return;
            DanmakuHoleDirty = false;
            ApplyDanmakuHoleRegion(h, w, ht, DanmakuHoleX, DanmakuHoleY);
        }
        catch (Exception ex)
        {
            if (!DanmakuClickErrLogged) { DanmakuClickErrLogged = true; Log("danmaku clickthrough EXC: " + ex.Message); }
        }
    }

    static void EnsureDanmakuWindow(bool show)
    {
        try
        {
            /* Plan B2: the visible pixels live in DanmakuOverlayB2's own window.
               The WPF DanmakuWin below is only the hidden WebView2 controller,
               so we just show/hide the B2 overlay and leave the controller parked
               off-screen (hiding it would throttle Chromium's timers). */
            if (DanmakuOverlayB2.Enabled)
            {
                if (show)
                {
                    /* The B2 renderer lives in its own Win32 window, but the
                       WebView2 controller still needs BuildDanmakuWindow() to
                       exist (it feeds dm:spawn). Build once, then just show. */
                    if (DanmakuWin == null) BuildDanmakuWindow();
                    DanmakuOverlayB2.Show();
                    try { DanmakuOverlayB2.StartRenderLoop(); } catch { }
                }
                else
                {
                    try { DanmakuNativeClear(); } catch { }
                    try { DanmakuOverlayB2.StopRenderLoop(); } catch { }
                    DanmakuOverlayB2.Hide();
                    /* Park the WebView2 controller off-screen too (same rule as
                       the WPF renderer: never Hide() it, or Chromium throttles
                       its timers and the next open takes 10s to wake up). */
                    try
                    {
                        if (DanmakuWin != null)
                        {
                            DanmakuWin.Opacity = 0;
                            DanmakuWin.Left = -32000;
                            DanmakuWin.Top = -32000;
                        }
                    }
                    catch { }
                }
                return;
            }
            if (show)
            {
                if (DanmakuWin != null)
                {
                    // 从"藏起来"的状态恢复：挪回屏幕内 + 恢复不透明
                    DanmakuWin.Opacity = 1.0;
                    DanmakuWin.Left = DanmakuSavedLeft;
                    DanmakuWin.Top = DanmakuSavedTop;
                    DanmakuWin.Width = DanmakuSavedW;
                    DanmakuWin.Height = DanmakuSavedH;
                    if (!DanmakuWin.IsVisible) DanmakuWin.Show();
                    DanmakuWin.Topmost = true;
                    /* 2026-11-02：WPF Show/Topmost 可能把扩展样式刷回去 ⇒ 重新钉一遍
                       点击穿透，避免"全屏弹幕一开，桌面又点不了"。 */
                    try
                    {
                        var hShow = new WindowInteropHelper(DanmakuWin).Handle;
                        long exShow = GetWindowLongPtr(hShow, GWL_EXSTYLE).ToInt64();
                        exShow |= WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT;
                        SetWindowLongPtr(hShow, GWL_EXSTYLE, new IntPtr(exShow));
                        SetWindowPos(hShow, IntPtr.Zero, 0, 0, 0, 0,
                            SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
                    }
                    catch { }
                    // 立刻让页面把弹幕铺上（别等它自己下一次 tick）
                    try { PushDanmakuModeWith(DanmakuMode); } catch { }
                    Log("danmaku overlay shown (unthrottled)");
                    return;
                }
                BuildDanmakuWindow();
            }
            else
            {
                if (DanmakuWin != null)
                {
                    try { DanmakuNativeClear(); } catch { }
                    // ⚠️ **不要 Hide()** —— 隐藏的 WebView 会被 Chromium 节流
                    //    （定时器压到 1 秒一次）=> 下次打开要等它醒 => 主人等 10 秒。
                    //    => 改成"藏到屏幕外 + 全透明"，WebView 保持可见 => 不节流。
                    try
                    {
                        DanmakuSavedLeft = DanmakuWin.Left;
                        DanmakuSavedTop = DanmakuWin.Top;
                        DanmakuSavedW = DanmakuWin.Width;
                        DanmakuSavedH = DanmakuWin.Height;
                        DanmakuWin.Opacity = 0;
                        DanmakuWin.Left = -32000;
                        DanmakuWin.Top = -32000;
                    }
                    catch { }
                    Log("danmaku overlay hidden (moved offscreen, not Hide())");
                }
            }
        }
        catch (Exception ex) { Log("danmaku win EXC: " + ex.Message); }
    }

    /* ══════════════════════════════════════════════════════════════════
       �?2026-11-02 原生弹幕文字�?
       背景：透明 WebView2CompositionControl �?GraphicsCaptureSession 只有
       ~30-35fps；页面本�?60fps。这里把「画字」从 WebView2 拿回 WPF�?
       页面只负责队�?文案/模式，通过 dm:spawn 消息把一条弹幕交给宿主；
       宿主�?TextBlock + TranslateTransform 画，不拷贝整屏纹理�?
       ══════════════════════════════════════════════════════════════════ */
    static Brush DanmakuBrush(string hex)
    {
        try
        {
            var o = ColorConverter.ConvertFromString(hex);
            if (o is Color) return new SolidColorBrush((Color)o);
        }
        catch { }
        return Brushes.White;
    }

    static long DanmakuNowMs()
    {
        return DateTime.UtcNow.Ticks / TimeSpan.TicksPerMillisecond;
    }

    static void ResetDanmakuLaneArrays()
    {
        for (int i = 0; i < DanmakuNativeLaneFree.Length; i++) DanmakuNativeLaneFree[i] = 0;
        for (int i = 0; i < DanmakuNativeLaneTail.Length; i++) DanmakuNativeLaneTail[i] = 0;
        for (int i = 0; i < DanmakuNativeLaneTail2.Length; i++) DanmakuNativeLaneTail2[i] = 0;
        for (int i = 0; i < DanmakuNativeTopFree.Length; i++) DanmakuNativeTopFree[i] = 0;
        for (int i = 0; i < DanmakuNativeBottomFree.Length; i++) DanmakuNativeBottomFree[i] = 0;
        for (int i = 0; i < DanmakuNativePopFree.Length; i++) DanmakuNativePopFree[i] = 0;
    }

    static void AddDanmakuReservation(DanmakuNativeItem it, string form, int slot)
    {
        if (it == null || slot < 0) return;
        long now = DanmakuNowMs();
        /* 过期记录顺手清掉，列表不会无限长大。 */
        DanmakuNativeReservations.RemoveAll(r => r == null || r.EndAt <= now - 1500);
        long endAt = now + (long)(form == "scroll" ? it.DurationMs
            : (it.HoldMs > 0 ? it.HoldMs : it.DurationMs)) + 120;
        DanmakuNativeReservations.Add(new DanmakuNativeReservation
        {
            Kind = String.IsNullOrEmpty(it.Kind) ? "" : it.Kind,
            Form = form,
            Slot = slot,
            EndAt = endAt,
            Tail1 = form == "scroll" ? now + (long)(it.DurationMs / 3.0) : endAt,
            Tail2 = form == "scroll" ? now + (long)(it.DurationMs * 2.0 / 3.0) : endAt,
        });
    }

    static void RecomputeDanmakuLaneArrays()
    {
        ResetDanmakuLaneArrays();
        long now = DanmakuNowMs();
        foreach (var r in DanmakuNativeReservations)
        {
            if (r == null || r.EndAt <= now || r.Slot < 0) continue;
            if (r.Form == "scroll")
            {
                if (r.Slot < DanmakuNativeLaneFree.Length)
                {
                    DanmakuNativeLaneFree[r.Slot] = Math.Max(DanmakuNativeLaneFree[r.Slot], r.EndAt);
                    DanmakuNativeLaneTail[r.Slot] = Math.Max(DanmakuNativeLaneTail[r.Slot], r.Tail1);
                    DanmakuNativeLaneTail2[r.Slot] = Math.Max(DanmakuNativeLaneTail2[r.Slot], r.Tail2);
                }
            }
            else if (r.Form == "top" && r.Slot < DanmakuNativeTopFree.Length)
                DanmakuNativeTopFree[r.Slot] = Math.Max(DanmakuNativeTopFree[r.Slot], r.EndAt);
            else if (r.Form == "bottom" && r.Slot < DanmakuNativeBottomFree.Length)
                DanmakuNativeBottomFree[r.Slot] = Math.Max(DanmakuNativeBottomFree[r.Slot], r.EndAt);
            else if (r.Form == "pop" && r.Slot < DanmakuNativePopFree.Length)
                DanmakuNativePopFree[r.Slot] = Math.Max(DanmakuNativePopFree[r.Slot], r.EndAt);
        }
    }

    static void DanmakuNativeClear(string kind = "")
    {
        try
        {
            bool onlyKind = !string.IsNullOrEmpty(kind);
            if (DanmakuOverlayB2.Enabled)
            {
                if (onlyKind) { try { DanmakuOverlayB2.ClearKind(kind); } catch { } }
                else { try { DanmakuOverlayB2.Clear(); } catch { } }
            }
            if (!onlyKind)
            {
                if (DanmakuCanvas != null) DanmakuCanvas.Children.Clear();
                DanmakuNativeItems.Clear();
                DanmakuNativeQueue.Clear();
                DanmakuNativeReservations.Clear();
                ResetDanmakuLaneArrays();
                return;
            }
            /* WPF fallback：只移除匹配来源的现场元素 */
            if (DanmakuCanvas != null)
            {
                for (int i = DanmakuNativeItems.Count - 1; i >= 0; i--)
                {
                    var el = DanmakuNativeItems[i];
                    var ni = el != null ? el.Tag as DanmakuNativeItem : null;
                    if (ni == null || !string.Equals(ni.Kind, kind, StringComparison.OrdinalIgnoreCase)) continue;
                    try { DanmakuCanvas.Children.Remove(el); } catch { }
                    DanmakuNativeItems.RemoveAt(i);
                }
            }
            /* 排队中的同类条目：取出来重建队列，保留其它来源 */
            if (DanmakuNativeQueue.Count > 0)
            {
                var keep = new List<DanmakuNativeItem>();
                while (DanmakuNativeQueue.Count > 0)
                {
                    var it = DanmakuNativeQueue.Dequeue();
                    if (it == null || !string.Equals(it.Kind, kind, StringComparison.OrdinalIgnoreCase)) keep.Add(it);
                }
                foreach (var it in keep) DanmakuNativeQueue.Enqueue(it);
            }
            DanmakuNativeReservations.RemoveAll(r => r != null && string.Equals(r.Kind, kind, StringComparison.OrdinalIgnoreCase));
            RecomputeDanmakuLaneArrays();
        }
        catch { }
    }

    static void DanmakuNativeSpawn(string text, string colorHex, double fontSize,
        double durationMs, double opacity, string form, double holdMs, int lane = -1, int slot = -1, string density = "", string kind = "")
    {
        try
        {
            if (string.IsNullOrEmpty(text)) return;
            /* form 只认四种；未知值退回 scroll（老消息没有 form 字段时行为完全不变）。 */
            string f = string.IsNullOrEmpty(form) ? "scroll" : form.Trim().ToLowerInvariant();
            if (f == "hero") f = "pop";
            if (f != "scroll" && f != "top" && f != "bottom" && f != "pop") f = "scroll";
            DanmakuNativeQueue.Enqueue(new DanmakuNativeItem
            {
                Text = text,
                Color = colorHex,
                FontSize = Math.Max(10, Math.Min(80, fontSize)),
                DurationMs = Math.Max(1000, Math.Min(30000, durationMs)),
                Opacity = 1.0,   // 局域弹幕观感：满色，不再叠一层透明
                Form = f,
                HoldMs = holdMs > 0 ? Math.Max(600, Math.Min(20000, holdMs)) : 0,
                Density = density,
                Kind = kind,
                Lane = lane,
                Slot = slot,
            });
            if (DanmakuNativeQueue.Count > 600)
            {
                DanmakuNativeQueue.Dequeue(); // 极端积压时丢最旧，不无限吃内存
            }
            DanmakuNativeDrain();
        }
        catch (Exception ex) { Log("danmaku native spawn EXC: " + ex.Message); }
    }

    /// <summary>
    /// 弹幕文字视觉：黑色偏移阴影 + 主文字。
    /// ⚠️ 不用 DropShadowEffect —— 每条弹幕一个位图效果会把 CPU 吃爆
    /// （主人实测"比之前更卡"）。用一条偏移的黑色 TextBlock 做低成本阴影。
    /// </summary>
    static FrameworkElement BuildDanmakuTextVisual(DanmakuNativeItem it, double maxWidth, out double textW, out double textH)
    {
        /* 🔴 2026-11-05 主人：「全屏弹幕白字看不清，改帧数反而把字体弄坏了」。
         *  旧版只写 Noto Sans SC（可变字体在 WPF 里不稳定），且只有 1.5px 单方向阴影。
         *  现在用系统里稳定的 Microsoft YaHei UI，并加四向廉价阴影（不是 DropShadowEffect）。
         *  ⚠️ 透明窗口里 Grayscale 比 ClearType 更稳；清晰度靠字族 + 描边，不靠特效。 */
        FontFamily font;
        try { font = new FontFamily("Microsoft YaHei UI, Microsoft YaHei"); }
        catch { font = new FontFamily("Microsoft YaHei"); }
        var grid = new Grid { IsHitTestVisible = false, Opacity = it.Opacity, UseLayoutRounding = true };
        /* 🔴 2026-11-13 修「全屏弹幕好卡」：
         *   每条弹幕原来是 5 个 TextBlock（主字 + 4 向描边），WPF 每帧都要重新排版/栅格化整屏文字。
         *   实测 full 模式 PetHost CPU 46.9%（off 25.0%）⇒ 多出来的 22 个点几乎全是重复画字。
         *   整条弹幕只会**平移**，内容不会变 ⇒ 用 BitmapCache 把这条文字缓存成位图，
         *   之后每帧只移动位图（GPU 合成），不再重画文字。
         *   RenderAtScale 用实际 DPI，1.8 倍屏上字不会糊。 */
        try { grid.CacheMode = new BitmapCache(PxPerDip()); } catch { }

        /* 4 向黑色偏移：白字在亮背景上也有轮廓；每条弹幕只多 4 个 TextBlock，
         *  不用 DropShadowEffect（之前 CPU 爆过）。 */
        double s = Math.Max(1.2, Math.Min(2.2, it.FontSize / 16.0));
        double[,] offsets = new double[,] { { -s, 0 }, { s, 0 }, { 0, -s }, { 0, s } };
        for (int i = 0; i < 4; i++)
        {
            var shadow = new TextBlock
            {
                Text = it.Text,
                FontFamily = font,
                FontSize = it.FontSize,
                FontWeight = FontWeights.Bold,
                Foreground = Brushes.Black,
                Opacity = 0.95,
                IsHitTestVisible = false,
                TextWrapping = maxWidth > 0 ? TextWrapping.Wrap : TextWrapping.NoWrap,
                RenderTransform = new TranslateTransform(offsets[i, 0], offsets[i, 1])
            };
            if (maxWidth > 0) shadow.MaxWidth = maxWidth;
            TextOptions.SetTextRenderingMode(shadow, TextRenderingMode.Grayscale);
            TextOptions.SetTextFormattingMode(shadow, TextFormattingMode.Display);
            grid.Children.Add(shadow);
        }
        var main = new TextBlock
        {
            Text = it.Text,
            FontFamily = font,
            FontSize = it.FontSize,
            FontWeight = FontWeights.Bold,
            Foreground = DanmakuBrush(it.Color),
            Opacity = 1.0,
            IsHitTestVisible = false,
            TextWrapping = maxWidth > 0 ? TextWrapping.Wrap : TextWrapping.NoWrap
        };
        if (maxWidth > 0) main.MaxWidth = maxWidth;
        TextOptions.SetTextRenderingMode(main, TextRenderingMode.Grayscale);
        TextOptions.SetTextFormattingMode(main, TextFormattingMode.Display);
        grid.Children.Add(main);
        grid.Measure(new Size(maxWidth > 0 ? maxWidth : double.PositiveInfinity, double.PositiveInfinity));
        textW = Math.Max(20, Math.Min(maxWidth > 0 ? maxWidth : double.PositiveInfinity, grid.DesiredSize.Width));
        textH = Math.Max(10, grid.DesiredSize.Height);
        return grid;
    }

    static void DanmakuNativeDrain()
    {
        try
        {
            if (DanmakuCanvas == null) return;
            double cw = DanmakuCanvas.ActualWidth;
            double ch = DanmakuCanvas.ActualHeight;
            /* 🔴 2026-11-15 卡顿+叠字根治：B2 模式下 WPF 窗只是 32×32 的隐藏壳
               （DanmakuWin 被挪到 -32000），用它算轨道数会得到 floor(32/34)=0
               ⇒ 钳到 6 条轨道 ⇒ 吞吐掉到 0.7 条/秒，弹幕全挤在屏幕上部。
               B2 的可视面积是整块工作区，必须按工作区算。 */
            if (DanmakuOverlayB2.Enabled)
            {
                var wab = SystemParameters.WorkArea;
                cw = wab.Width;
                ch = wab.Height;
            }
            else
            {
                if (cw <= 1) cw = DanmakuWin != null ? DanmakuWin.Width : 1325;
                if (ch <= 1) ch = DanmakuWin != null ? DanmakuWin.Height : 878;
            }
            long now = DanmakuNowMs();

            /* 🔴 2026-11-12：队列里是**预生成的一大把**（最多几百条）。
             *   旧写法队头撞到"这个形态槽满"就 return，把后面还能发的全堵死。
             *   现在最多转 60 条：这条发不出去就挪到队尾，继续看下一条。
             *   ⇒ 同一时刻 top 满、pop 空，pop 照样能发，屏幕上不会断流。 */
            int attempts = Math.Min(DanmakuNativeQueue.Count, 60);
            while (attempts-- > 0 && DanmakuNativeQueue.Count > 0)
            {
                var it = DanmakuNativeQueue.Peek();
                string form = string.IsNullOrEmpty(it.Form) ? "scroll" : it.Form;
                bool dense = it.Density == "high" || it.Density == "shield";
                int slot = -1;

                if (form == "top" || form == "bottom")
                {
                    long[] free = (form == "top") ? DanmakuNativeTopFree : DanmakuNativeBottomFree;
                    if (it.Slot >= 0 && it.Slot < free.Length && free[it.Slot] <= now) slot = it.Slot;
                    else
                    {
                        for (int i = 0; i < free.Length; i++)
                            if (free[i] <= now) { slot = i; break; }
                    }
                    if (slot < 0)
                    {
                        DanmakuNativeQueue.Dequeue(); DanmakuNativeQueue.Enqueue(it);
                        continue;
                    }
                }
                else if (form == "pop")
                {
                    if (it.Slot >= 0 && it.Slot < DanmakuNativePopFree.Length && DanmakuNativePopFree[it.Slot] <= now) slot = it.Slot;
                    else
                    {
                        int startIdx = DanmakuNativeRng.Next(DanmakuNativePopFree.Length);
                        for (int i = 0; i < DanmakuNativePopFree.Length; i++)
                        {
                            int idx = (startIdx + i) % DanmakuNativePopFree.Length;
                            if (DanmakuNativePopFree[idx] <= now) { slot = idx; break; }
                        }
                    }
                    if (slot < 0)
                    {
                        DanmakuNativeQueue.Dequeue(); DanmakuNativeQueue.Enqueue(it);
                        continue;
                    }
                }
                else
                {
                    /* 🔴 2026-11-13：轨道数**按窗口实际高度算**，不写死 24。
                     *   全屏工作区 878 DIP ⇒ 24 条轨道（每条 36.6px，字高 24~38px 刚好放得下）；
                     *   窗口被系统压小时自动减轨，避免叠字。
                     *   ⚠️ 只影响"用哪条轨道"，不改任何吞吐参数。 */
                    /* 轨道几何用屏幕基准字号算，不能每条按自己的字号变 ——
                       否则旧弹幕还在飞时 laneCount 变了，slot 会落到别的行上。 */
                    int laneCount = DanmakuLaneCount(ch, DanmakuFit.FontSizeFor(cw, ch));
                    int lane = -1;
                    if (it.Lane >= 0 && it.Lane < laneCount)
                    {
                        if (DanmakuNativeLaneFree[it.Lane] <= now
                            || (dense && DanmakuNativeLaneTail[it.Lane] <= now)
                            || (dense && DanmakuNativeLaneTail2[it.Lane] <= now)) lane = it.Lane;
                    }
                    else
                    {
                        for (int i = 0; i < laneCount; i++)
                            if (DanmakuNativeLaneFree[i] <= now) { lane = i; break; }
                        /* 全占着：高密度允许"上一条已飞过 1/3 / 2/3 屏"的轨道再进一条（错开不叠字） */
                        if (lane < 0 && dense)
                        {
                            for (int i = 0; i < laneCount; i++)
                                if (DanmakuNativeLaneTail[i] <= now) { lane = i; break; }
                        }
                        if (lane < 0 && dense)
                        {
                            for (int i = 0; i < laneCount; i++)
                                if (DanmakuNativeLaneTail2[i] <= now) { lane = i; break; }
                        }
                    }
                    if (lane < 0)
                    {
                        DanmakuNativeQueue.Dequeue(); DanmakuNativeQueue.Enqueue(it);
                        continue;
                    }
                    slot = lane;
                }

                DanmakuNativeQueue.Dequeue();
                /* Plan B2: hand the scheduled line to the DirectComposition
                   renderer instead of building a WPF TextBlock + animation. */
                if (DanmakuOverlayB2.Enabled)
                {
                    /* Reserve the slot/lane exactly like the WPF path does.
                       Skipping this was why every B2 danmaku got slot 0 and
                       they all piled up on the top row. */
                    /* 🔴 2026-11-15：把轨道数同步给 B2 —— PetHost 用哪个数分槽，
                       B2 就用同一个数画行，两边永远一致（单一来源在这里刷新）。 */
                    try { DanmakuOverlayB2.SetLaneCount(DanmakuLaneCount(ch, DanmakuFit.FontSizeFor(cw, ch))); } catch { }
                    long endAtB2 = now + (long)(form == "scroll" ? it.DurationMs
                        : (it.HoldMs > 0 ? it.HoldMs : it.DurationMs)) + 120;
                    if (form == "scroll")
                    {
                        DanmakuNativeLaneFree[slot] = endAtB2;
                        DanmakuNativeLaneTail[slot] = now + (long)(it.DurationMs / 3.0);
                        DanmakuNativeLaneTail2[slot] = now + (long)(it.DurationMs * 2.0 / 3.0);
                    }
                    else if (form == "top") DanmakuNativeTopFree[slot] = endAtB2;
                    else if (form == "bottom") DanmakuNativeBottomFree[slot] = endAtB2;
                    else DanmakuNativePopFree[slot] = endAtB2;
                    it.Lane = slot;
                    it.Slot = slot;
                    AddDanmakuReservation(it, form, slot);
                    try { DanmakuOverlayB2.Add(it.Text, it.Color, it.FontSize, it.DurationMs, form, it.HoldMs, slot, it.Density, DanmakuFit.MaxTextWidth(cw, it.FontSize), it.Kind); }
                    catch { }
                    break;
                }
                double fs = it.FontSize;
                double duration = it.DurationMs;
                double textW, textH;
                /* ⭐ 2026-11-23 屏幕适配：最大文字宽度由真实窗口宽度算，长句在原生层换行。 */
                double fitMaxWidth = DanmakuFit.MaxTextWidth(cw, fs);
                var item = BuildDanmakuTextVisual(it, fitMaxWidth, out textW, out textH);
                item.Tag = it;
                it.Lane = slot;
                it.Slot = slot;
                AddDanmakuReservation(it, form, slot);

                if (form == "scroll")
                {
                    /* 滚动：轨道数按窗口高度算（见 DanmakuLaneCount），同轨高密度可前后两条 */
                    int laneN = DanmakuLaneCount(ch, DanmakuFit.FontSizeFor(cw, ch));
                    double laneH = ch / laneN;
                    Canvas.SetLeft(item, cw);
                    Canvas.SetTop(item, slot * laneH + Math.Max(0, (laneH - textH) / 2));
                    var tx = new TranslateTransform(0, 0);
                    item.RenderTransform = tx;
                    DanmakuCanvas.Children.Add(item);
                    DanmakuNativeItems.Add(item);
                    if (DanmakuNativeItems.Count > 200)
                    {
                        var old = DanmakuNativeItems[0];
                        DanmakuNativeItems.RemoveAt(0);
                        DanmakuCanvas.Children.Remove(old);
                    }

                    int laneSlot = slot;
                    /* free 记"整条飞完"，tail 记"飞到 1/3"，tail2 记"飞到 2/3"：
                     * 同轨最多 3 条，按 1/3 间距依次进，永不叠字。
                     * ⇒ 24 轨 × 3 条 = 72 条在飞，吞吐才是 10+ 条/秒。 */
                    DanmakuNativeLaneFree[laneSlot] = now + (long)duration;
                    DanmakuNativeLaneTail[laneSlot] = now + (long)(duration / 3.0);
                    DanmakuNativeLaneTail2[laneSlot] = now + (long)(duration * 2.0 / 3.0);
                    var anim = new DoubleAnimation(0, -(cw + textW + 80), TimeSpan.FromMilliseconds(duration));
                    anim.FillBehavior = FillBehavior.Stop;
                    anim.Completed += (s, e) =>
                    {
                        try { DanmakuCanvas.Children.Remove(item); } catch { }
                        try { DanmakuNativeItems.Remove(item); } catch { }
                        /* ⚠️ 不能在这里把 LaneFree 清 0：同轨可能已有第二条在飞，
                         *   清 0 会让第三条立刻挤进来叠字。时间戳到点自然会空。 */
                        try { DanmakuNativeDrain(); } catch { }
                    };
                    tx.BeginAnimation(TranslateTransform.XProperty, anim);
                }
                else
                {
                    /* 固定形态（top/bottom/pop）：淡入 → 停留 holdMs → 淡出。
                       pop 额外做缩放；top/bottom 固定在槽位不动。 */
                    double hold = it.HoldMs > 0 ? it.HoldMs : duration;
                    hold = Math.Max(600, Math.Min(20000, hold));

                    if (form == "top" || form == "bottom")
                    {
                        Canvas.SetLeft(item, Math.Max(8, Math.Min(cw - textW - 8, (cw - textW) / 2)));
                        double y = (form == "top")
                            ? ch * (0.08 + slot * 0.09)
                            : ch * (0.66 + slot * 0.08);
                        Canvas.SetTop(item, Math.Max(8, Math.Min(ch - textH - 8, y)));
                    }
                    else
                    {
                        /* pop：6×4 随机网格，格子内再加一点抖动，避免压在一起 */
                        int col = slot % DanmakuNativePopCols;
                        int row = slot / DanmakuNativePopCols;
                        double cellW = cw / DanmakuNativePopCols;
                        double cellH = (ch * 0.72) / DanmakuNativePopRows;
                        double cx = cellW * (col + 0.5) + (DanmakuNativeRng.NextDouble() - 0.5) * cellW * 0.35;
                        double cy = ch * 0.12 + cellH * (row + 0.5) + (DanmakuNativeRng.NextDouble() - 0.5) * cellH * 0.3;
                        Canvas.SetLeft(item, Math.Max(8, Math.Min(cw - textW - 8, cx - textW / 2)));
                        Canvas.SetTop(item, Math.Max(8, Math.Min(ch - textH - 8, cy - textH / 2)));
                        item.RenderTransformOrigin = new Point(0.5, 0.5);
                        var scale = new ScaleTransform(0.55, 0.55);
                        item.RenderTransform = scale;
                        double inAt = Math.Min(220, Math.Max(60, hold / 4));
                        double settleAt = Math.Min(380, Math.Max(inAt + 1, hold / 3));
                        var sx = new DoubleAnimationUsingKeyFrames();
                        sx.FillBehavior = FillBehavior.Stop;
                        sx.Duration = TimeSpan.FromMilliseconds(hold);
                        sx.KeyFrames.Add(new LinearDoubleKeyFrame(0.55, KeyTime.FromTimeSpan(TimeSpan.Zero)));
                        sx.KeyFrames.Add(new LinearDoubleKeyFrame(1.08, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(inAt))));
                        sx.KeyFrames.Add(new LinearDoubleKeyFrame(1.0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(settleAt))));
                        sx.KeyFrames.Add(new LinearDoubleKeyFrame(1.0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(Math.Max(settleAt + 1, hold - 260)))));
                        sx.KeyFrames.Add(new LinearDoubleKeyFrame(0.9, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(hold))));
                        scale.BeginAnimation(ScaleTransform.ScaleXProperty, sx);
                        scale.BeginAnimation(ScaleTransform.ScaleYProperty, sx);
                    }

                    double fadeIn = Math.Min(220, Math.Max(60, hold / 4));
                    double fadeOutAt = Math.Max(fadeIn + 1, hold - 300);
                    var fade = new DoubleAnimationUsingKeyFrames();
                    fade.FillBehavior = FillBehavior.Stop;
                    fade.Duration = TimeSpan.FromMilliseconds(hold);
                    fade.KeyFrames.Add(new LinearDoubleKeyFrame(0.0, KeyTime.FromTimeSpan(TimeSpan.Zero)));
                    fade.KeyFrames.Add(new LinearDoubleKeyFrame(1.0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(fadeIn))));
                    fade.KeyFrames.Add(new LinearDoubleKeyFrame(1.0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(fadeOutAt))));
                    fade.KeyFrames.Add(new LinearDoubleKeyFrame(0.0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(hold))));

                    DanmakuCanvas.Children.Add(item);
                    DanmakuNativeItems.Add(item);
                    if (DanmakuNativeItems.Count > 200)
                    {
                        var old = DanmakuNativeItems[0];
                        DanmakuNativeItems.RemoveAt(0);
                        DanmakuCanvas.Children.Remove(old);
                    }

                    long endAt = now + (long)hold + 100;
                    if (form == "top") DanmakuNativeTopFree[slot] = endAt;
                    else if (form == "bottom") DanmakuNativeBottomFree[slot] = endAt;
                    else DanmakuNativePopFree[slot] = endAt;

                    int fixedSlot = slot;
                    string fixedForm = form;
                    fade.Completed += (s, e) =>
                    {
                        try { DanmakuCanvas.Children.Remove(item); } catch { }
                        try { DanmakuNativeItems.Remove(item); } catch { }
                        try
                        {
                            if (fixedForm == "top") DanmakuNativeTopFree[fixedSlot] = 0;
                            else if (fixedForm == "bottom") DanmakuNativeBottomFree[fixedSlot] = 0;
                            else DanmakuNativePopFree[fixedSlot] = 0;
                        }
                        catch { }
                        try { DanmakuNativeDrain(); } catch { }
                    };
                    item.BeginAnimation(UIElement.OpacityProperty, fade);
                }
                /* ⭐ 2026-11-12 反"齐发"：一次 drain 只放 1 条。
                 *   以前一次循环最多发 60 条 ⇒ 积压后一瞬间满屏炸开，这就是主人说的"齐发"。
                 *   页面本来每 65–95ms 才推一条，这里一条一条接就正好是正常弹幕的节奏。 */
                break;
            }
        }
        catch (Exception ex) { Log("danmaku native drain EXC: " + ex.Message); }
    }

    /* ══════════════════════════════════════════════════════════════════
     * ⭐ 2026-11-04 电影 dm:effect 轻量特效层
     *   shield/ocean/blood/climb/sand 五种简单视觉：
     *     · shield = 屏幕淡色边框 + 沿边粒子
     *     · ocean  = 蓝色气泡向上飘
     *     · blood  = 红色粒子向下落
     *     · climb  = 绿色粒子从底部往上飘
     *     · sand   = 黄色沙粒横向飘
     *   全部画在 DanmakuCanvas 上（IsHitTestVisible=false，窗口仍点击穿透），
     *   粒子数按 intensity 限制 ≤120，动画结束自动移除整层。
     *   未知类型 / 参数缺失 / 没有特效 ⇒ 安静返回，不报错。
     * ══════════════════════════════════════════════════════════════════ */
    static void DanmakuNativeEffect(string type, double intensity, double durationMs)
    {
        try
        {
            if (DanmakuOverlayB2.Enabled)
            {
                try { DanmakuOverlayB2.AddEffect(type, intensity, durationMs); } catch { }
                return;
            }
            if (DanmakuCanvas == null) return;
            string t = string.IsNullOrEmpty(type) ? "" : type.Trim().ToLowerInvariant();
            if (t != "shield" && t != "ocean" && t != "blood" && t != "climb" && t != "sand") return;

            double dur = durationMs > 0 ? durationMs : 2200;
            dur = Math.Max(600, Math.Min(8000, dur));
            if (intensity < 0) intensity = 0;
            if (intensity > 1) intensity = 1;
            /* 粒子数量按 intensity 限制，最多 120 个 */
            int count = Math.Min(120, Math.Max(4, (int)Math.Round(120 * intensity)));

            double cw = DanmakuCanvas.ActualWidth;
            double ch = DanmakuCanvas.ActualHeight;
            if (cw <= 1) cw = DanmakuWin != null ? DanmakuWin.Width : 1325;
            if (ch <= 1) ch = DanmakuWin != null ? DanmakuWin.Height : 878;

            var layer = new Canvas { IsHitTestVisible = false, Width = cw, Height = ch, Opacity = 0 };
            Canvas.SetLeft(layer, 0);
            Canvas.SetTop(layer, 0);
            DanmakuCanvas.Children.Add(layer);

            Color c1, c2;
            if (t == "ocean") { c1 = Color.FromRgb(0x3F, 0xA9, 0xFF); c2 = Color.FromRgb(0x9F, 0xE6, 0xFF); }
            else if (t == "blood") { c1 = Color.FromRgb(0xFF, 0x3B, 0x3B); c2 = Color.FromRgb(0xB3, 0x00, 0x00); }
            else if (t == "climb") { c1 = Color.FromRgb(0x4C, 0xFF, 0x9E); c2 = Color.FromRgb(0xB7, 0xFF, 0x7F); }
            else if (t == "sand") { c1 = Color.FromRgb(0xFF, 0xD2, 0x4A); c2 = Color.FromRgb(0xE8, 0xB8, 0x5C); }
            else { c1 = Color.FromRgb(0x7F, 0xE3, 0xFF); c2 = Color.FromRgb(0xB7, 0xFF, 0x7F); }

            if (t == "shield")
            {
                /* 全屏淡色边框（不用 Effect，纯 Stroke） */
                var border = new System.Windows.Shapes.Rectangle
                {
                    Width = Math.Max(1, cw - 24),
                    Height = Math.Max(1, ch - 24),
                    Stroke = new SolidColorBrush(c1),
                    StrokeThickness = 2 + 6 * intensity,
                    RadiusX = 16,
                    RadiusY = 16,
                    Opacity = 0.25 + 0.45 * intensity,
                    IsHitTestVisible = false
                };
                Canvas.SetLeft(border, 12);
                Canvas.SetTop(border, 12);
                layer.Children.Add(border);
            }

            for (int i = 0; i < count; i++)
            {
                double size = 2.0 + DanmakuNativeRng.NextDouble() * (t == "ocean" ? 6.0 : 4.0);
                var dot = new System.Windows.Shapes.Ellipse
                {
                    Width = size,
                    Height = size,
                    Fill = new SolidColorBrush((i % 3 == 0) ? c2 : c1),
                    Opacity = 0.3 + DanmakuNativeRng.NextDouble() * 0.6,
                    IsHitTestVisible = false
                };
                double x = DanmakuNativeRng.NextDouble() * Math.Max(1, cw);
                double y = DanmakuNativeRng.NextDouble() * Math.Max(1, ch);
                double dx, dy;
                if (t == "ocean")
                {
                    dx = 30 + DanmakuNativeRng.NextDouble() * 120;
                    dy = -(40 + DanmakuNativeRng.NextDouble() * 120);
                }
                else if (t == "blood")
                {
                    dx = -40 + DanmakuNativeRng.NextDouble() * 80;
                    dy = 40 + DanmakuNativeRng.NextDouble() * 140;
                }
                else if (t == "climb")
                {
                    y = ch + DanmakuNativeRng.NextDouble() * 40;
                    dx = -30 + DanmakuNativeRng.NextDouble() * 60;
                    dy = -(ch * 0.45 + DanmakuNativeRng.NextDouble() * ch * 0.4);
                }
                else if (t == "sand")
                {
                    dx = -60 + DanmakuNativeRng.NextDouble() * 120;
                    dy = 10 + DanmakuNativeRng.NextDouble() * 50;
                }
                else
                {
                    /* shield 粒子沿四边分布，缓慢向中心飘 */
                    int edge = i % 4;
                    if (edge == 0) { x = DanmakuNativeRng.NextDouble() * cw; y = 8; }
                    else if (edge == 1) { x = cw - 8; y = DanmakuNativeRng.NextDouble() * ch; }
                    else if (edge == 2) { x = DanmakuNativeRng.NextDouble() * cw; y = ch - 8; }
                    else { x = 8; y = DanmakuNativeRng.NextDouble() * ch; }
                    dx = (cw / 2 - x) * 0.06;
                    dy = (ch / 2 - y) * 0.06;
                }
                Canvas.SetLeft(dot, Math.Max(0, Math.Min(cw - size, x)));
                Canvas.SetTop(dot, Math.Max(0, Math.Min(ch - size, y)));
                layer.Children.Add(dot);

                var tr = new TranslateTransform(0, 0);
                dot.RenderTransform = tr;
                var ax = new DoubleAnimation(0, dx, TimeSpan.FromMilliseconds(dur));
                ax.FillBehavior = FillBehavior.Stop;
                var ay = new DoubleAnimation(0, dy, TimeSpan.FromMilliseconds(dur));
                ay.FillBehavior = FillBehavior.Stop;
                tr.BeginAnimation(TranslateTransform.XProperty, ax);
                tr.BeginAnimation(TranslateTransform.YProperty, ay);
            }

            /* 整层淡入 → 停留 → 淡出；Completed 自动清掉整层（生命周期结束自动移除） */
            var fade = new DoubleAnimationUsingKeyFrames();
            fade.FillBehavior = FillBehavior.Stop;
            fade.Duration = TimeSpan.FromMilliseconds(dur);
            fade.KeyFrames.Add(new LinearDoubleKeyFrame(0.0, KeyTime.FromTimeSpan(TimeSpan.Zero)));
            fade.KeyFrames.Add(new LinearDoubleKeyFrame(1.0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(Math.Min(260, dur / 4)))));
            fade.KeyFrames.Add(new LinearDoubleKeyFrame(1.0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(Math.Max(261, dur - 320)))));
            fade.KeyFrames.Add(new LinearDoubleKeyFrame(0.0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(dur))));
            fade.Completed += (s, e) =>
            {
                try { layer.Children.Clear(); } catch { }
                try { DanmakuCanvas.Children.Remove(layer); } catch { }
            };
            layer.BeginAnimation(UIElement.OpacityProperty, fade);
        }
        catch (Exception ex) { Log("danmaku effect EXC: " + ex.Message); }
    }

    static void BuildDanmakuWindow()
    {
        /* 🔴🔴 2026-11-13 修「全屏弹幕不是全屏」：
         *   ⚠️ 上一版把 `SystemParameters.WorkArea` 当成物理像素、又除了一次 PxPerDip，
         *      1325×878 DIP 的工作区被缩成 735×487 DIP（约半屏）。
         *   实测这台机器：屏幕物理 2388×1668，DPI 173（1.80 倍）
         *      ⇒ 工作区 DIP 正好 = 1325×878（扣掉任务栏）。
         *   `SystemParameters.WorkArea` 在 WPF 里**本来就是 DIP**（WPF 的窗口尺寸也全是 DIP），
         *   直接拿它设置 Window.Width/Height 才是铺满整个工作区。
         *   ⇒ 这里**不做任何单位换算**。 */
        var wa = SystemParameters.WorkArea;
        Log("danmaku window DIP = " + (int)wa.Width + "x" + (int)wa.Height
            + " (screen=" + (int)SystemParameters.PrimaryScreenWidth + "x"
            + (int)SystemParameters.PrimaryScreenHeight + " k=" + PxPerDip().ToString("0.00") + ")");
        DanmakuWin = new Window();
        DanmakuWin.WindowStyle = WindowStyle.None;
        /* 2026-11-02：保留 DWM 玻璃硬件窗（性能好）。点击穿透另走
           SetWindowRgn / 分层辅助窗口方案，不能只靠 HTTRANSPARENT——它只对同线程有效。 */
        DanmakuWin.AllowsTransparency = false;
        DanmakuWin.Background = Brushes.Transparent;
        DanmakuWin.Topmost = true;
        DanmakuWin.ShowInTaskbar = false;
        DanmakuWin.ShowActivated = false;   // 弹幕层永不抢焦点
        DanmakuWin.IsHitTestVisible = false; // WPF 层也不接鼠标，穿透更稳
        DanmakuWin.ResizeMode = ResizeMode.NoResize;
        DanmakuWin.Left = wa.Left;
        DanmakuWin.Top = wa.Top;
        DanmakuWin.Width = wa.Width;
        DanmakuWin.Height = wa.Height;
        /* Plan B2: in B2 mode this WPF window only hosts the hidden WebView2
           controller (danmaku.html). All pixels are drawn by DanmakuOverlayB2,
           so the controller window is parked off-screen at 32x32 and never
           shown to the user. */
        if (DanmakuOverlayB2.Enabled)
        {
            DanmakuWin.Left = -32000;
            DanmakuWin.Top = -32000;
            DanmakuWin.Width = 32;
            DanmakuWin.Height = 32;
        }
        DanmakuWin.Title = "deskpet-danmaku";

        DanmakuCanvas = new Canvas
        {
            IsHitTestVisible = false,
            ClipToBounds = true,
            Background = Brushes.Transparent
        };
        TextOptions.SetTextRenderingMode(DanmakuCanvas, TextRenderingMode.Grayscale);
        TextOptions.SetTextFormattingMode(DanmakuCanvas, TextFormattingMode.Display);
        DanmakuWv = new WebView2();
        DanmakuWv.AllowExternalDrop = false;
        DanmakuWv.IsHitTestVisible = false;
        /* 页面只当队列控制器：缩成 32×32 并挪到窗口外，保�?visible 以免定时器被节流�?
           真正上屏的文字由 DanmakuCanvas 画�?*/
        DanmakuWv.Width = 32;
        DanmakuWv.Height = 32;
        DanmakuWv.HorizontalAlignment = HorizontalAlignment.Left;
        DanmakuWv.VerticalAlignment = VerticalAlignment.Top;
        DanmakuWv.Margin = new Thickness(-200, -200, 0, 0);
        var danmakuHost = new Grid();
        danmakuHost.IsHitTestVisible = false;
        danmakuHost.Children.Add(DanmakuWv);
        danmakuHost.Children.Add(DanmakuCanvas);
        DanmakuWin.Content = danmakuHost;

        DanmakuWin.SourceInitialized += (s, e) =>
        {
            try
            {
                var h = new WindowInteropHelper(DanmakuWin).Handle;
                // 2026-11-02：普通硬件窗 + DWM 玻璃扩展做逐像素透明
                try
                {
                    var margins = new MARGINS { Left = -1, Right = -1, Top = -1, Bottom = -1 };
                    DwmExtendFrameIntoClientArea(h, ref margins);
                    var hs = HwndSource.FromHwnd(h);
                    if (hs != null && hs.CompositionTarget != null)
                        hs.CompositionTarget.BackgroundColor = Colors.Transparent;
                    if (hs != null) hs.AddHook(DanmakuHwndHook);
                }
                catch (Exception exDwm) { Log("danmaku DWM transparent EXC: " + exDwm.Message); }
                // ① TOOLWINDOW：不进 Alt+Tab
                long ex = GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64();
                ex |= WS_EX_TOOLWINDOW;
                ex |= WS_EX_NOACTIVATE;
                ex |= WS_EX_TRANSPARENT;   // 双保险：DWM 玻璃窗也整层穿�?
                SetWindowLongPtr(h, GWL_EXSTYLE, new IntPtr(ex));
                /* 🔴🔴 2026-10-26 修「桌面点不了」——
                 *   原来这里加了 **WS_EX_TRANSPARENT** 就以为"点击穿透"了。
                 *   ⚠️ 但 WS_EX_TRANSPARENT 只管**绘制顺序**（谁先画），
                 *      **完全不管命中测试** ⇒ 满屏 Topmost 窗口照样吃掉所有点击
                 *      ⇒ 主人的桌面、浏览器、所有应用全点不动。
                 *   ✅ 真正让窗口点击穿透的办法：**接管 WM_NCHITTEST**，
                 *      命中测试一律返回 HTTRANSPARENT ⇒ 点击穿到下层窗口。
                 *   （WS_EX_LAYERED + 透明色也能配合，但 NCHITTEST 是决定性的。）
                 */
                DanmakuPrevWndProc = SetWindowLongPtr(h, GWL_WNDPROC, Marshal.GetFunctionPointerForDelegate(DanmakuWndProcDelegate));
                SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0,
                    SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
                Log("danmaku overlay ex=0x" + GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64().ToString("X8")
                    + " screen=" + (int)wa.Width + "x" + (int)wa.Height
                    + " nchittest=passthrough");
            }
            catch (Exception ex2) { Log("danmaku style EXC: " + ex2.Message); }
        };
        DanmakuWin.Show();
        if (DanmakuOverlayB2.Enabled)
        {
            /* Plan B2: start the DirectComposition/Direct2D overlay and its
               60fps render pump. The WPF window above stays alive off-screen
               only so the WebView2 danmaku controller is not throttled. */
            try
            {
                var wa2 = SystemParameters.WorkArea;
                DanmakuOverlayB2.Logger = (s) => { try { Log("B2 " + s); } catch { } };
                double pxd = PxPerDip();
                DanmakuOverlayB2.Init((int)Math.Round(wa2.Width * pxd),
                                      (int)Math.Round(wa2.Height * pxd), pxd);
                /* 轨道几何单一来源：PetHost 用 DanmakuLaneCount() 算，B2 只认这个值。
                   两边不一致时 slot 会对不上行（叠字的根源之一）。 */
                DanmakuOverlayB2.SetLaneCount(DanmakuLaneCount(wa2.Height, DanmakuFit.FontSizeFor(wa2.Width, wa2.Height)));
                DanmakuOverlayB2.Show();
                /* 🔴 2026-11-15 卡顿根治：独立渲染线程（Present(1) 自锁 vblank）。
                   DispatcherTimer 只留作线程起不来的兜底。 */
                DanmakuOverlayB2.StartRenderLoop();
                if (!DanmakuOverlayB2.RenderThreadAlive)
                {
                    DanmakuRenderTimer = new DispatcherTimer(DispatcherPriority.Render);
                    DanmakuRenderTimer.Interval = TimeSpan.FromMilliseconds(16);
                    DanmakuRenderTimer.Tick += (sR, eR) => { try { if (!DanmakuOverlayB2.RenderThreadAlive) DanmakuOverlayB2.Render(); } catch { } };
                    DanmakuRenderTimer.Start();
                }
                Log("danmaku B2 renderer started (DComp+D2D, thread=" + DanmakuOverlayB2.RenderThreadAlive + ")"
                    + (string.IsNullOrEmpty(DanmakuOverlayB2.LastError) ? "" : " WARN: " + DanmakuOverlayB2.LastError));
            }
            catch (Exception exB2) { Log("danmaku B2 init EXC: " + exB2.Message); }
        }
        // The old SetWindowRgn "hole" mouse pass-through belongs to the WPF
        // renderer only; B2 uses WS_EX_TRANSPARENT on its own window instead.
        if (!DanmakuOverlayB2.Enabled) StartDanmakuClickThrough();
        Log("danmaku overlay shown " + (int)wa.Width + "x" + (int)wa.Height);

        string exeDir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
        string udf = Path.Combine(exeDir, "pet-udf-danmaku" + Suffix);
        try { if (!Directory.Exists(udf)) Directory.CreateDirectory(udf); } catch { }
        var opts = new CoreWebView2EnvironmentOptions(
            "--autoplay-policy=no-user-gesture-required " +
            "--disable-background-timer-throttling --disable-renderer-backgrounding " +
            "--disable-backgrounding-occluded-windows");
        CoreWebView2Environment.CreateAsync(null, udf, opts).ContinueWith(t =>
        {
            if (t.IsFaulted) { Log("danmaku env FAULT: " + t.Exception.GetBaseException().Message); return; }
            DanmakuWin.Dispatcher.BeginInvoke(new Action(() =>
            {
                DanmakuWv.EnsureCoreWebView2Async(t.Result).ContinueWith(t2 =>
                {
                    if (t2.IsFaulted) { Log("danmaku core FAULT: " + t2.Exception.GetBaseException().Message); return; }
                    DanmakuWin.Dispatcher.BeginInvoke(new Action(() =>
                    {
                        try
                        {
                            DanmakuWv.DefaultBackgroundColor = System.Drawing.Color.FromArgb(0, 0, 0, 0);
                            var st = DanmakuWv.CoreWebView2.Settings;
                            st.AreDefaultContextMenusEnabled = false;
                            st.IsStatusBarEnabled = false;
                            st.AreDevToolsEnabled = false;
                            DanmakuWv.CoreWebView2.NavigationCompleted += (s3, e3) =>
                            {
                                Log("danmaku nav completed ok=" + e3.IsSuccess);
                                // ⭐ 2026-11-23：先把真实屏幕尺寸推过去（B2 的 WebView 只有 32×32）
                                PushDanmakuScreen(true);
                                // 立刻告诉她当前该不该显示弹幕
                                PushDanmakuMode();
                                // 页面加载前她说过的话，现在补发
                                FlushPendingSayDm();
                                /* �?2026-11-02：页面保�?visible 但缩�?32×32 挪到窗外�?
                                   避免 Chromium �?setInterval 节流；真正上屏的是原�?Canvas�?*/
                            };
                            // 弹幕页回报状态（链路自证：页面真的起来、模式真的切了）
                            DanmakuWv.CoreWebView2.WebMessageReceived += (s4, e4) =>
                            {
                                try
                                {
                                    string dm = e4.TryGetWebMessageAsString();
                                    /* dm:clear = 全清（关闭弹幕层时用）；
                                       dm:clear:movie = 只清电影来源，游戏/聊天不动。
                                       必须精确区分：旧代码 StartsWith("dm:clear") 会把
                                       dm:clear:movie 也当成全清。 */
                                    if (string.Equals(dm, "dm:clear", StringComparison.Ordinal))
                                    {
                                        DanmakuNativeClear();
                                        return;
                                    }
                                    if (!string.IsNullOrEmpty(dm) && dm.StartsWith("dm:clear:", StringComparison.Ordinal))
                                    {
                                        string clearKind = dm.Substring("dm:clear:".Length).Trim();
                                        if (!string.IsNullOrEmpty(clearKind))
                                        {
                                            DanmakuNativeClear(clearKind);
                                            return;
                                        }
                                    }
                                    /* ⭐ 2026-11-04 电影特效：单独通道 dm:effect:{type,intensity,durationMs}。
                                       页面只在 effect 变化 / 时间窗到了才发，不是每条弹幕都发。 */
                                    if (!string.IsNullOrEmpty(dm) && dm.StartsWith("dm:effect:", StringComparison.Ordinal))
                                    {
                                        try
                                        {
                                            var oe = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(
                                                dm.Substring("dm:effect:".Length));
                                            string etype = oe != null && oe.ContainsKey("type") ? Convert.ToString(oe["type"]) : "";
                                            double intensity = oe != null && oe.ContainsKey("intensity") ? Convert.ToDouble(oe["intensity"]) : 0.6;
                                            double edur = oe != null && oe.ContainsKey("durationMs") ? Convert.ToDouble(oe["durationMs"]) : 2200;
                                            DanmakuNativeEffect(etype, intensity, edur);
                                        }
                                        catch (Exception exe) { Log("danmaku effect parse EXC: " + exe.Message); }
                                        return;
                                    }
                                    if (!string.IsNullOrEmpty(dm) && dm.StartsWith("dm:spawn:", StringComparison.Ordinal))
                                    {
                                        try
                                        {
                                            var o = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(
                                                dm.Substring("dm:spawn:".Length));
                                            string text = o != null && o.ContainsKey("text") ? Convert.ToString(o["text"]) : "";
                                            string color = o != null && o.ContainsKey("color") ? Convert.ToString(o["color"]) : "#FFFFFF";
                                            double fs = o != null && o.ContainsKey("fs") ? Convert.ToDouble(o["fs"]) : 22;
                                            double dur = o != null && o.ContainsKey("dur") ? Convert.ToDouble(o["dur"]) : 9000;
                                            double op = o != null && o.ContainsKey("opacity") ? Convert.ToDouble(o["opacity"]) : 0.9;
                                            string form = o != null && o.ContainsKey("form") ? Convert.ToString(o["form"]) : "scroll";
                                            double holdMs = o != null && o.ContainsKey("holdMs") ? Convert.ToDouble(o["holdMs"]) : 0;
                                            int lane = o != null && o.ContainsKey("lane") ? Convert.ToInt32(o["lane"]) : -1;
                                            int slot = o != null && o.ContainsKey("slot") ? Convert.ToInt32(o["slot"]) : -1;
                                            string density = o != null && o.ContainsKey("density") ? Convert.ToString(o["density"]) : "";
                                            string kind = o != null && o.ContainsKey("kind") ? Convert.ToString(o["kind"]) : "";
                                            DanmakuNativeSpawn(text, color, fs, dur, op, form, holdMs, lane, slot, density, kind);
                                        }
                                        catch (Exception exs) { Log("danmaku spawn parse EXC: " + exs.Message); }
                                        return;
                                    }
                                    if (!string.IsNullOrEmpty(dm))
                                    {
                                        Log("danmaku page: " + dm);
                                        /* 🔴 2026-11-13：页面报告"启动计划被取消了"⇒ 清掉去重，
                                           允许重推一次。只在真的取消时发生，不会每拍重推。 */
                                        if (dm.StartsWith("danmaku-state:launch-cancelled:", StringComparison.Ordinal))
                                        {
                                            string cid = dm.Substring("danmaku-state:launch-cancelled:".Length).Trim();
                                            if (!string.IsNullOrEmpty(cid) && cid == LastLaunchBurstId)
                                            {
                                                Log("launch burst cancelled by page, allow re-push: " + cid);
                                                LastLaunchBurstId = null;
                                            }
                                        }
                                    }
                                }
                                catch { }
                            };
                            // ⭐ 2026-10-26：全屏弹幕的**性能自测**通道
                            //   （主人报「全屏弹幕看上去有点卡」⇒ 卡不卡要用**数字**说）
                            //   页面暴露 window.__dmPerf()，宿主**定时**问它要数据。
                            //   ⚠️ 为什么是"定时�?而不�?页面喊一�?�?
                            //      页面 postMessage 是发给**它自己那个窗**（主窗口），
                            //      全屏弹幕窗是另一个 WebView ⇒ 收不到。
                            var dmPerfTimer = new DispatcherTimer();
                            dmPerfTimer.Interval = TimeSpan.FromSeconds(3);
                            dmPerfTimer.Tick += (s5, e5) =>
                            {
                                try
                                {
                                    if (DanmakuWv == null || DanmakuWv.CoreWebView2 == null) return;
                                    DanmakuWv.CoreWebView2.ExecuteScriptAsync(
                                        "(function(){"
                                        + "if(!window.__dmPerf)return 0;"
                                        + "window.__dmPerf().then(function(v){"
                                        // 顺带量"运动连续性"：同一条弹幕在 300ms 内挪了多少
                                        + "var L=document.getElementById('layer');"
                                        + "var el=Array.prototype.slice.call(L.children).filter(function(c){"
                                        + "return c.style.display!=='none' && Number(c.__until||0)>performance.now();})[0];"
                                        + "var onScreen=0,off=0;"
                                        + "for(var ci=0;ci<L.children.length;ci++){var cc=L.children[ci];"
                                        + "if(Number(cc.__until||0)<=performance.now())continue;"
                                        + "var rr=cc.getBoundingClientRect();"
                                        + "if(rr.right>0&&rr.left<innerWidth)onScreen++;else off++;}"
                                        + "v.onScreen=onScreen;v.offScreen=off;"
                                        // 观感指标：时长 / 字号 / 轨道间距 / 速度（像素每秒）
                                        + "var now=performance.now(),durs=[],fss=[],tops=[],ws=[];"
                                        + "for(var qi=0;qi<L.children.length;qi++){var qc=L.children[qi];"
                                        + "if(Number(qc.__until||0)<=now)continue;"
                                        + "var qs=getComputedStyle(qc),qr=qc.getBoundingClientRect();"
                                        + "durs.push(parseFloat(qs.animationDuration));"
                                        + "fss.push(parseFloat(qs.fontSize));"
                                        + "tops.push(Math.round(qr.top));ws.push(Math.round(qr.width));}"
                                        + "v.durMin=durs.length?Math.min.apply(null,durs):0;"
                                        + "v.durMax=durs.length?Math.max.apply(null,durs):0;"
                                        + "v.fsMin=fss.length?Math.min.apply(null,fss):0;"
                                        + "v.fsMax=fss.length?Math.max.apply(null,fss):0;"
                                        + "tops.sort(function(a,b){return a-b});"
                                        + "var gaps=[];for(var gi=1;gi<tops.length;gi++)gaps.push(tops[gi]-tops[gi-1]);"
                                        + "v.laneGapMin=gaps.length?Math.min.apply(null,gaps):0;"
                                        + "v.laneGapMax=gaps.length?Math.max.apply(null,gaps):0;"
                                        + "v.vh=innerHeight;"
                                        + "var sp=[];for(var si=0;si<ws.length;si++)sp.push(Math.round((ws[si]+innerWidth)/Math.max(0.1,durs[si])));"
                                        + "v.speedMin=sp.length?Math.min.apply(null,sp):0;"
                                        + "v.speedMax=sp.length?Math.max.apply(null,sp):0;"
                                        // 元素到底有没有文字？在不在屏上？多大？
                                        + "var firstOn=null;"
                                        + "for(var fi=0;fi<L.children.length;fi++){var fc=L.children[fi];"
                                        + "if(Number(fc.__until||0)<=now)continue;"
                                        + "var fr=fc.getBoundingClientRect();"
                                        + "if(fr.right>0&&fr.left<innerWidth){"
                                        + "firstOn={txt:String(fc.textContent||'').slice(0,12),"
                                        + "w:Math.round(fr.width),h:Math.round(fr.height),"
                                        + "left:Math.round(fr.left),top:Math.round(fr.top),"
                                        + "disp:fc.style.display,vis:getComputedStyle(fc).visibility,"
                                        + "op:getComputedStyle(fc).opacity,color:getComputedStyle(fc).color};"
                                        + "break;}}"
                                        + "v.firstOn=firstOn;"
                                        + "v.layerDisp=getComputedStyle(L).display;"
                                        + "v.layerVis=getComputedStyle(L).visibility;"
                                        + "v.layerOp=getComputedStyle(L).opacity;"
                                        + "v.bodyBg=getComputedStyle(document.body).backgroundColor;"
                                        + "if(!el){v.sample='no-flying';}"
                                        + "else{var a=Math.round(el.getBoundingClientRect().left);"
                                        + "setTimeout(function(){var b=Math.round(el.getBoundingClientRect().left);"
                                        + "v.move300ms=(b-a);v.leftA=a;v.leftB=b;},300);}"
                                        + "window.chrome.webview.postMessage('dm:perf:'+JSON.stringify(v))"
                                        + "}).catch(function(e){});return 0})()");
                                }
                                catch { }
                            };
                            /* �?2026-11-01 默认不跑性能采样；要排障时设 DESKPET_DIAG=1�?*/
                            if (DiagEnabled) dmPerfTimer.Start();
                            else Log("danmaku perf timer OFF (DESKPET_DIAG!=1)");
                            // 🔴 复用**主静态服务**（8611 那条，它的根就是插件根）：
                            //    实测 8611 能直接取到 danmaku.html，没必要为弹幕层再开一个端口
                            //    —— 独立端口意味着还要再写一套一模一样的 TcpListener 循环。
                            int port = StaticServerPort;
                            if (port <= 0) { Log("danmaku: 主静态服务未就绪（StaticServerPort=0）"); return; }
                            string url = "http://127.0.0.1:" + port + "/tools/pet-page/danmaku.html?instance=" + Instance + "&t=" + DateTime.Now.Ticks;
                            Log("danmaku navigating: " + url);
                            DanmakuWv.Source = new Uri(url);
                        }
                        catch (Exception ex3) { Log("danmaku post-core EXC: " + ex3.Message); }
                    }), DispatcherPriority.Background);
                });
            }), DispatcherPriority.Background);
        });
    }

    /* ══════════════════════════════════════════════════════════════════
     * ⭐⭐ 鲸鱼层（2026-10-30 V1）——「蓝色鲸鱼电脑助理」的虚拟指针层
     * ──────────────────────────────────────────────────────────────────
     *  · 跟全屏弹幕窗同一套骨架：置顶无边框透明窗 + WM_NCHITTEST 全穿透
     *    （鲸鱼是【看得见摸不着】的动画层，绝不吃任何点击 —— 她不是鼠标，
     *    真正的输入永远走 Windows-MCP 的门控通道）。
     *  · 显隐权威在状态文件的 whale 字段（'on'/'off'，插件任务机写），
     *    actTimer 每 500ms 看一眼 —— 跟 PushActivity 同一拍。
     *  · 🔴 复用弹幕层 2026-10-26 的教训：隐藏用「挪出屏幕 + 全透明」，
     *    绝不 Hide()（隐藏的 WebView 会被 Chromium 节流，再开会卡 10 秒）。
     *  · 页面自己 250ms 轮询插件 HTTP 拿坐标/模式，宿主不推数据（零耦合）；
     *    接口地址用 ?api= 传进去（静态服务端口 ≠ API 端口，相对路径够不着）。 */
    public static Window WhaleWin;
    public static WebView2CompositionControl WhaleWv;
    static IntPtr WhaleHwnd = IntPtr.Zero;   // 鲸鱼层 hwnd（每拍按回置顶层用）
    static double WhaleSavedLeft = 0, WhaleSavedTop = 0, WhaleSavedW = 0, WhaleSavedH = 0;
    static string LastWhale = null;
    static bool WhalePageUp = false;          // 鲸鱼层页面真的起来了（导航已发起/完成）
    static DateTime WhaleLastTry = DateTime.MinValue;
    static IntPtr WhalePrevWndProc = IntPtr.Zero;
    static WndProcDelegate WhaleWndProcDelegate = WhaleWndProc;
    /* ⭐ v0.5.23 小小鱼可点（双击她=取消当前任务）：鲸鱼页每 250ms 报包围盒
     *  （覆盖层 CSS px + dpr），换算物理矩形供 NCHITTEST 放行——只有小小鱼
     *  身上可点（HTCLIENT），其余照旧全穿透（桌面不受扰）。
     *  ⚠️ 鲸鱼层窗口原点 = 工作区左上（本机 0,0 物理），覆盖层 CSS × dpr 即屏幕坐标。 */
    static double WhaleBoxX = -1, WhaleBoxY = 0, WhaleBoxW = 0, WhaleBoxH = 0, WhaleBoxDpr = 1.0;
    static bool WhaleBoxValid = false;
    static bool WhaleMsgHooked = false;
    /* ⭐ 目标点豁免区：任务机的合成点击落在当前目标上，必须穿透小小鱼
     *  （不然她的身体吃掉点击=动作演戏）。页面每拍上报目标坐标。 */
    static double WhaleTgtX = 0, WhaleTgtY = 0;
    static bool WhaleTgtValid = false;

    /* ⭐⭐ 2026-11-09 小窗跟随（主人：「粉色小鱼就很流畅，把美术轨迹搬到它身上」）
     *  ──────────────────────────────────────────────────────────────
     *  旧实现是**整块工作区**的透明分层窗（2388×1583 物理），每帧要重新合成
     *  14.4MB 的逐像素 alpha 表面；粉色小鱼是一个 ~78×64 的原生小窗。
     *  ⇒ 现在鲸鱼窗只开 360×260 DIP 的一块**视口**，由后台线程跟着鱼走。
     *  ⇒ 页面仍用 1325×878 的**虚拟画布**算坐标（美术/轨迹一个字不改），
     *     只是每帧把视口平移过去（见 whale.js 的 FOLLOW 段）。
     *  `whaleWin` 状态字段 = "follow"（默认）/ "full"（一键回退旧全屏窗）。 */
    static string WhaleWinMode = "follow";
    static bool WhaleFollowWant = false;                 // 只有显示时才跟随（藏起来时别把它拽回屏幕）
    static double WhaleFishX = double.NaN, WhaleFishY = double.NaN;   // 鱼在虚拟画布里的 CSS 坐标
    static double WhaleDpi = 1.0, WhalePxW = 0, WhalePxH = 0;         // 鲸鱼窗自己的物理尺寸/缩放
    static System.Threading.Thread WhaleFollowThread = null;
    static DateTime WhaleLastPosAt = DateTime.MinValue;
    const double WhaleViewW = 360, WhaleViewH = 260;     // DIP，够放 60×36 的鱼 + 280 宽气泡

    /* ⭐ 「叫她回来」（2026-10-31）：面板 posReset 信号 → 摆回默认可见位。
     *  配套"拖动范围不限制"——拖丢了也能一键找回来。 */
    static string LastPosReset = "";
    /// <summary>光标是否已离开整个窗口矩形 —— 变了才通知页面（pet:cursor-out）。
    /// 🔴 2026-11-10：状态栏「鼠标移走要消失」靠这条。页面自己判断不出来
    /// （窗口 793×1081 物理，远大于她身体；而 mousemove 只在窗口内派发）。
    /// ⚠️ 只在**状态变化**时发一条，不刷消息通道。</summary>
    static void PushCursorOut()
    {
        try
        {
            if (Hwnd == IntPtr.Zero || Win == null || !Win.IsVisible) return;
            POINT cp;
            if (!GetCursorPos(out cp)) return;
            RECT wr;
            if (!GetWindowRect(Hwnd, out wr)) return;
            if (wr.R <= wr.L || wr.B <= wr.T) return;
            bool outside = cp.X < wr.L || cp.X > wr.R || cp.Y < wr.T || cp.Y > wr.B;
            /* 🔴🔴 2026-11-10 主人：「播放长条气泡，就是很多字的时候的测试，确保无bug」
             *
             * ## 为什么光加高窗口还不够
             *   气泡带是"她头顶到窗口顶"那条空白（现在 290 DIP）。可她一旦被拖到
             *   屏幕上半部分，**窗口顶就被推出屏幕外** —— 那 290px 里有一部分
             *   根本不在屏幕上。气泡按 290 算高度，多出来的那截主人**看不见**。
             *   这不是理论问题：夹取规则是"人物矩形留在工作区内"，人物头顶贴屏幕顶时
             *   窗口顶正好在屏幕顶上方 290px ⇒ 气泡可用高度 = 0。
             *
             * ## 修法
             *   宿主算出"这条气泡带**在屏幕上**还剩多少"（CSS px），报给页面：
             *     avail = (窗口顶物理Y - 工作区顶物理Y) / 缩放比 + BubbleBand
             *   夹在 [0, BubbleBand]。页面拿它当 max-height 的硬上限 ——
             *   屏幕上没空间就内部滚动，绝不让字长到屏幕外去。
             * ⚠️ 必须放在**光标去重之前**：窗口被拖走时光标可能一动不动，
             *    放在后面会漏报，气泡就按旧的（过大的）高度算，字还是跑出屏幕。
             * ⚠️ 自己内部按 2px 去重，不刷通道。 */
            double kBand = (double)(wr.R - wr.L) / Math.Max(1.0, WW);
            PushBubbleBandAvail(wr, kBand);
            /* 🔴 关键（2026-11-10 实测踩到）：
               光标在窗口的**透明留白**上时（她身体左右两侧、下方空白），
               那里 WM_NCHITTEST 返回 HTTRANSPARENT ⇒ 消息穿到桌面，
               **WebView2 收不到 mousemove** ⇒ 页面永远以为鼠标还在热区。
               所以这里必须把**光标在窗口内的 CSS 坐标**一起报给页面，
               页面拿它当"最后一次已知位置"来判热区。
               ⚠️ 只在**位置或内外状态变化**时发，不刷通道（200ms 一次，去重后很少）。 */
            double k = (double)(wr.R - wr.L) / Math.Max(1.0, WW);
            int px = (int)Math.Round((cp.X - wr.L) / k);
            int py = (int)Math.Round((cp.Y - wr.T) / k);
            if (!outside)
            {
                /* 窗口内：位置变了就报（透明区也算，这正是页面拿不到的那种情况）。 */
                if (CursorStateKnown && !CursorWasOutside
                    && Math.Abs(px - CursorLastX) <= 2 && Math.Abs(py - CursorLastY) <= 2) return;
                CursorLastX = px; CursorLastY = py;
            }
            else
            {
                if (CursorStateKnown && CursorWasOutside) return;
            }
            CursorStateKnown = true;
            CursorWasOutside = outside;
            if (Wv == null || Wv.CoreWebView2 == null) return;
            Wv.CoreWebView2.PostWebMessageAsString(
                "pet:cursor:" + (outside ? "out" : "in") + ":" + px + "," + py);
        }
        catch { }
    }

    /// <summary>气泡带**在屏幕上**还剩多少（CSS px）—— 她被推到屏幕上半部分时，
    /// 窗口顶会跑到屏幕外，那截气泡空间是虚的。
    /// 页面拿它当 max-height 的硬上限：屏幕上没空间就内部滚动，绝不让字长到看不见的地方。</summary>
    static void PushBubbleBandAvail(RECT wr, double k)
    {
        try
        {
            if (Wv == null || Wv.CoreWebView2 == null) return;
            RECT wa = PhysicalWorkArea();
            /* 气泡带在窗口里的位置：窗口顶往下 BubbleBand 那么高的一条。
               它在屏幕上还剩多少 = 窗口顶（物理）相对工作区顶的偏移 + 整条带高。 */
            double bandBottomPx = wr.T - wa.T + DipToPx(BubbleBand);   // 物理
            int avail = (int)Math.Round(bandBottomPx / (k > 0.01 ? k : 1.0));
            if (avail < 0) avail = 0;
            if (avail > BubbleBand) avail = BubbleBand;
            if (BubbleBandAvailSent >= 0 && Math.Abs(avail - BubbleBandAvailSent) <= 2) return;
            BubbleBandAvailSent = avail;
            Wv.CoreWebView2.PostWebMessageAsString("pet:band:" + avail);
        }
        catch { }
    }

    static int BubbleBandAvailSent = -1;

    static void PushPosReset()
    {
        try
        {
            string s = StateStr("posReset");
            if (string.IsNullOrEmpty(s)) s = "0";
            if (s == LastPosReset) return;
            LastPosReset = s;
            if (s != "1" || Win == null) return;
            var wa = SystemParameters.WorkArea;
            /* 🔴 2026-11-10：原来是写死的 470/640（按当时 440×600 的窗口凑出来的数）。
             *   气泡带 170→290 之后窗口变成 520×720，那两个常数会把她摆到屏幕外一截。
             *   ⇒ 改成跟 RestorePlacement 同一套算法：**让人物贴右下**，
             *     而不是让窗口贴右下（否则左右气泡余量一变，她就漂了）。 */
            Win.Left = wa.Right - WW + BubbleWiden;      // 人物贴右边
            Win.Top = Math.Max(wa.Top + 40, wa.Bottom - WH + BubbleBand);   // 人物贴底
            Log("posReset: 面板「叫她回来」→ 摆回默认可见位 (" + (int)Win.Left + "," + (int)Win.Top + ")"
                + " win=" + WW + "x" + WH);
        }
        catch { }
    }

    static IntPtr WhaleWndProc(IntPtr h, uint msg, IntPtr wp, IntPtr lp)
    {
        try
        {
            if (msg == WM_NCHITTEST)
            {
                // ⭐ v0.5.23 小小鱼身上 = 可点（双击她取消任务），其余照旧全穿透
                if (WhaleBoxValid)
                {
                    POINT cp; GetCursorPos(out cp);
                    double bx = WhaleBoxX * WhaleBoxDpr, by = WhaleBoxY * WhaleBoxDpr;
                    double bw = WhaleBoxW * WhaleBoxDpr, bh = WhaleBoxH * WhaleBoxDpr;
                    if (cp.X >= bx && cp.X <= bx + bw && cp.Y >= by && cp.Y <= by + bh)
                    {
                        // ⭐ 目标点周围 24 物理px = 任务机合成点击的落点 ⇒ 穿透放行给
                        //  底层应用（不然小小鱼的身体吃掉真实点击——动作演戏）；
                        //  她身体其余部分保持可点（双击她=取消任务）。
                        if (WhaleTgtValid)
                        {
                            double txp = WhaleTgtX * WhaleBoxDpr, typ = WhaleTgtY * WhaleBoxDpr;
                            double ddx = cp.X - txp, ddy = cp.Y - typ;
                            if (Math.Sqrt(ddx * ddx + ddy * ddy) <= 24) return new IntPtr(HTTRANSPARENT);
                        }
                        return new IntPtr(1 /*HTCLIENT*/);
                    }
                }
                return new IntPtr(HTTRANSPARENT);
            }
        }
        catch { }
        if (WhalePrevWndProc == IntPtr.Zero) return IntPtr.Zero;
        return CallWindowProc(WhalePrevWndProc, h, msg, wp, lp);
    }

    /* ⭐ 2026-10-31 主人报"桌面还是点不了"：真凶不是鲸鱼层本体（探针实测它早已
     *  ht=-1 全穿透），而是 WebView2CompositionControl 在浏览器进程里的「影子窗」
     *  —— 顶层 Chrome_WidgetWin_1（title 同宿主窗，如 deskpet-whale），矩形=整个
     *  工作区，可见、未遮蔽、无 WS_EX_TRANSPARENT、NCHITTEST=HTCLIENT。
     *  全屏层宿主一放行，点击顺着 Z 序掉进影子窗，桌面（Progman）永远轮不到。
     *  小窗（桌�?心事本）没事：宿主窗压在自己影子上面，点击先被宿主吃掉�?
     *  修法：鲸鱼/弹幕/棋标都是纯视觉层（页面无任何点击处理），每拍把影子窗也
     *  打成全穿透。webview 崩溃重建后 hwnd 会变 ⇒ 每拍都扫，无变化零写入。 */
    static void EnsureWhaleShadowPassthrough()
    {
        try
        {
            uint me = (uint)Process.GetCurrentProcess().Id;
            EnumWindows((h, l) =>
            {
                try
                {
                    if (!IsWindowVisible(h)) return true;
                    uint p; GetWindowThreadProcessId(h, out p);
                    if (p == me) return true;
                    var tb = new StringBuilder(64);
                    GetWindowText(h, tb, 64);
                    string t = tb.ToString();
                    /* �?2026-11-01 主人报「点击不了游戏」：
                     *   小窗 deskpet-page �?WebView2 影子窗也要放行—�?
                     *   主窗 NCHITTEST 在透明留白返回 HTTRANSPARENT 后，点击会落�?
                     *   同矩形的 Chrome_WidgetWin_1 影子窗；它不透明吃点�?�?游戏被挡住�?
                     *   （以前注释说“小窗没事”，只在主窗从不放行时才成立；实测放行后会掉进影子窗。） */
                    if (t != "deskpet-whale" && t != "deskpet-danmaku" && t != "deskpet-marker" && t != "deskpet-page") return true;
                    var cb = new StringBuilder(64);
                    GetClassName(h, cb, 64);
                    if (cb.ToString() != "Chrome_WidgetWin_1") return true;
                    long ex = GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64();
                    if ((ex & WS_EX_TRANSPARENT) != 0) return true;
                    SetWindowLongPtr(h, GWL_EXSTYLE, new IntPtr(ex | WS_EX_TRANSPARENT));
                    Log("shadow passthrough: " + t + " hwnd=0x" + h.ToInt64().ToString("X")
                        + " ex=0x" + ex.ToString("X8") + "->0x" + (ex | WS_EX_TRANSPARENT).ToString("X8"));
                }
                catch { }
                return true;
            }, IntPtr.Zero);
        }
        catch { }
    }

    /// <summary>状态文件 whale 字段变化 → 显示/隐藏鲸鱼层。500ms 一拍，没变就零开销。</summary>
    static void PushWhale()
    {
        try
        {
            EnsureWhaleShadowPassthrough();   // 影子窗放行（见函数注释，2026-10-31）
            /* ⭐ 2026-11-09：窗口形态可切（follow 小窗 / full 全屏）。
             *  改了状态字段就重建窗口 —— 旧全屏窗是一条随时可退的备用路径。 */
            string wm = StateStr("whaleWin");
            if (string.IsNullOrEmpty(wm)) wm = "follow";
            if (wm != WhaleWinMode)
            {
                WhaleWinMode = wm;
                Log("whale window mode -> " + wm + " (rebuild)");
                if (WhaleWin != null) DestroyWhaleWindow();
            }
            string s = StateStr("whale");
            if (string.IsNullOrEmpty(s)) s = "off";
            if (s != LastWhale)
            {
                LastWhale = s;
                EnsureWhaleWindow(s == "on");
            }
            /* ⭐ v0.5.20 主人报"右键桌宠/菜单里选择，小小鱼一闪一闪"：小小鱼的视觉
             *  是从浏览器进程**采样**来的 DWM 表面——每对鲸鱼层做一次 SetWindowPos
             *  重插队，DWM 就重排一次，采样表面闪一帧。原逻辑"谁压到鲸鱼上面就把
             *  鲸鱼重新插回最顶"：右键菜单的弹出窗压上来 ⇒ 每 500ms 重插 ⇒ 闪；
             *  菜单项悬停高亮又让弹出窗抢顶 ⇒ 两个窗打架 ⇒ 一闪一闪。
             *  ✅ 改成**鲸鱼层永远一动不动**：发现桌宠爬到鲸鱼上面（点她会抬 z），
             *  就把**桌宠**插回鲸鱼层正下方（仍在置顶带、仍在别的应用之上——桌宠
             *  是普通渲染窗口，动它不闪）。菜单弹出窗压在上面则随它去（菜单本来
             *  就该盖着她），我方不再应战 ⇒ 不打架 = 不闪。 */
            if (s == "on" && WhaleHwnd != IntPtr.Zero && Hwnd != IntPtr.Zero)
            {
                IntPtr above = GetWindow(WhaleHwnd, 3 /*GW_HWNDPREV*/);
                bool petAbove = false;
                for (int i = 0; i < 12 && above != IntPtr.Zero; i++)
                {
                    if (above == Hwnd) { petAbove = true; break; }
                    above = GetWindow(above, 3);
                }
                if (petAbove)
                    SetWindowPos(Hwnd, WhaleHwnd, 0, 0, 0, 0,
                        SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
            }
            /* ⭐ 2026-10-31 自愈：env/core 创建失败（热重载后 udf 被旧实例短暂占用是常事）
             *  原来失败就永久放弃 ⇒ 鲸鱼层永远透明、小小鱼"看不见"。
             *  现在页面没起来就每 3 秒重试，直到导航真正成功。 */
            if (s == "on" && !WhalePageUp && (DateTime.Now - WhaleLastTry).TotalSeconds >= 3)
            {
                WhaleLastTry = DateTime.Now;
                if (WhaleWin == null) EnsureWhaleWindow(true);
                else StartWhaleEnv();
            }
        }
        catch { }
    }

    static void EnsureWhaleWindow(bool show)
    {
        try
        {
            if (show)
            {
                if (WhaleWin != null)
                {
                    // 从"藏起来"的状态恢复：挪回屏幕内 + 恢复不透明（防节流，同弹幕层）
                    WhaleWin.Opacity = 1.0;
                    WhaleWin.Left = WhaleSavedLeft;
                    WhaleWin.Top = WhaleSavedTop;
                    WhaleWin.Width = WhaleSavedW;
                    WhaleWin.Height = WhaleSavedH;
                    if (!WhaleWin.IsVisible) WhaleWin.Show();
                    WhaleWin.Topmost = true;
                    WhaleFollowWant = true;   // 恢复跟随（藏起来时是关的）
                    Log("whale overlay shown (unthrottled)");
                    return;
                }
                BuildWhaleWindow();
            }
            else
            {
                if (WhaleWin != null)
                {
                    try
                    {
                        WhaleFollowWant = false;   // 先停跟随，否则刚挪到 -32000 又被拽回来
                        WhaleSavedLeft = WhaleWin.Left; WhaleSavedTop = WhaleWin.Top;
                        WhaleSavedW = WhaleWin.Width; WhaleSavedH = WhaleWin.Height;
                        WhaleWin.Opacity = 0;
                        WhaleWin.Left = -32000; WhaleWin.Top = -32000;
                    }
                    catch { }
                    Log("whale overlay hidden (moved offscreen, not Hide())");
                }
            }
        }
        catch (Exception ex) { Log("whale win EXC: " + ex.Message); }
    }

    static void BuildWhaleWindow()
    {
        var wa = SystemParameters.WorkArea;
        bool follow = WhaleWinMode != "full";
        WhaleWin = new Window();
        WhaleWin.WindowStyle = WindowStyle.None;
        WhaleWin.AllowsTransparency = true;
        WhaleWin.Background = Brushes.Transparent;
        WhaleWin.Topmost = true;
        WhaleWin.ShowInTaskbar = false;
        WhaleWin.ShowActivated = false;   // 鲸鱼层永不抢焦点
        WhaleWin.ResizeMode = ResizeMode.NoResize;
        if (follow)
        {
            /* ⭐ 2026-11-09 小窗跟随：只开一块视口，位置由 WhaleFollowLoop 每 8ms 跟。
             *  先摆在屏幕中间偏上，等页面第一拍报坐标后立刻归位。 */
            WhaleWin.Left = wa.Left + Math.Max(0, (wa.Width - WhaleViewW) / 2);
            WhaleWin.Top = wa.Top + Math.Max(0, (wa.Height - WhaleViewH) / 2);
            WhaleWin.Width = WhaleViewW; WhaleWin.Height = WhaleViewH;
            Log("whale build: FOLLOW small window " + WhaleViewW + "x" + WhaleViewH + " DIP");
        }
        else
        {
            WhaleWin.Left = wa.Left; WhaleWin.Top = wa.Top;
            WhaleWin.Width = wa.Width; WhaleWin.Height = wa.Height;
            Log("whale build: FULL workarea " + (int)wa.Width + "x" + (int)wa.Height + " DIP");
        }
        WhaleWin.Title = "deskpet-whale";

        WhaleWv = new WebView2CompositionControl();
        WhaleWv.AllowExternalDrop = false;
        WhaleWin.Content = WhaleWv;

        WhaleWin.SourceInitialized += (s, e) =>
        {
            try
            {
                var h = new WindowInteropHelper(WhaleWin).Handle;
                WhaleHwnd = h;
                /* ⭐ 2026-11-09：量一次鲸鱼窗自己的物理尺寸/DPI（小窗跟随要用它算物理坐标）。
                 *  从**实际窗口矩形**算，比读系统 DPI 稳（同 PxPerDip 的思路）。 */
                try
                {
                    RECT wr0; GetWindowRect(h, out wr0);
                    WhalePxW = wr0.R - wr0.L; WhalePxH = wr0.B - wr0.T;
                    WhaleDpi = (WhaleWin.Width > 0.1) ? WhalePxW / WhaleWin.Width : 1.0;
                    Log("whale dpi=" + WhaleDpi.ToString("F3") + " px=" + WhalePxW + "x" + WhalePxH);
                }
                catch { }
                long ex = GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64();
                ex |= WS_EX_TOOLWINDOW;
                ex |= WS_EX_NOACTIVATE;
                /* 🔴 2026-10-31 主人报"桌面又点不了"：HTTRANSPARENT 只在同线程内转发，
                 *  跨进程的桌面点击会被这一层吞掉。整层加 WS_EX_TRANSPARENT =
                 *  系统级点击穿透（这层是纯视觉，不需要任何点击）。 */
                ex |= 0x20;   // WS_EX_TRANSPARENT
                SetWindowLongPtr(h, GWL_EXSTYLE, new IntPtr(ex));
                // 全穿透：命中测试一律 HTTRANSPARENT（同弹幕层，WS_EX_TRANSPARENT 没用）
                WhalePrevWndProc = SetWindowLongPtr(h, GWL_WNDPROC, Marshal.GetFunctionPointerForDelegate(WhaleWndProcDelegate));
                SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0,
                    SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
                Log("whale overlay ex=0x" + GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64().ToString("X8")
                    + " screen=" + (int)wa.Width + "x" + (int)wa.Height
                    + " nchittest=passthrough");
            }
            catch (Exception ex2) { Log("whale style EXC: " + ex2.Message); }
        };
        WhaleWin.Show();
        Log("whale overlay shown " + (int)WhaleWin.Width + "x" + (int)WhaleWin.Height + " dip");
        if (follow)
        {
            WhaleFollowWant = true;
            if (WhaleFollowThread == null || !WhaleFollowThread.IsAlive)
            {
                WhaleFollowThread = new System.Threading.Thread(WhaleFollowLoop);
                WhaleFollowThread.IsBackground = true;
                WhaleFollowThread.Start();
                Log("whale follow thread started");
            }
        }

        StartWhaleEnv();
    }

    /// <summary>把鲸鱼窗挪到鱼身上（虚拟 CSS 坐标 → 物理像素）。
    ///  ⚠️ 不读 WhaleWin.Width/Left（WPF 线程亲和性），只用创建时缓存的 WhalePxW/H。</summary>
    static void MoveWhaleWindowTo(double fx, double fy)
    {
        try
        {
            /* ⭐ P0 止血（2026-11-09）：拖桌宠的三秒是渲染线程最紧的时候，
             *  小小鱼的跟随窗如果还跟着每帧 SetWindowPos，就会跟拖动抢同一根
             *  UI 线程 ⇒ 主人实测"越快越卡"。拖动期间直接不挪，松手后
             *  DragLoop 的 300ms 位置上报 + WhaleFollowLoop 兜底会把它接回来。 */
            if (Dragging) return;
            IntPtr h = WhaleHwnd;
            if (h == IntPtr.Zero || !WhaleFollowWant) return;
            if (WhalePxW <= 0 || WhalePxH <= 0) return;
            double dpi = WhaleDpi > 0.1 ? WhaleDpi : 1.0;
            int left = (int)Math.Round(fx * dpi - WhalePxW / 2.0);
            int top = (int)Math.Round(fy * dpi - WhalePxH * 0.62);
            SetWindowPos(h, IntPtr.Zero, left, top, 0, 0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER);
        }
        catch { }
    }

    /// <summary>后台线程：兜底跟随（页面 250ms 没报坐标时才用缓存值重钉一次）。
    ///  正常路径是 whale:pos 消息直达 MoveWhaleWindowTo，延迟更低。</summary>
    static void WhaleFollowLoop()
    {
        while (true)
        {
            try
            {
                if (!WhaleFollowWant || WhaleHwnd == IntPtr.Zero || WhaleWin == null)
                {
                    System.Threading.Thread.Sleep(60);
                    continue;
                }
                if ((DateTime.Now - WhaleLastPosAt).TotalMilliseconds < 200)
                {
                    System.Threading.Thread.Sleep(40);
                    continue;   // 页面正在正常报坐标，不用兜底
                }
                double fx = WhaleFishX, fy = WhaleFishY;
                if (!double.IsNaN(fx) && !double.IsNaN(fy)) MoveWhaleWindowTo(fx, fy);
                System.Threading.Thread.Sleep(40);
            }
            catch { System.Threading.Thread.Sleep(80); }
        }
    }

    /// <summary>销毁鲸鱼窗（切换 follow/full 形态时用）。环境对象 WhaleEnvCached 保留复用。</summary>
    static void DestroyWhaleWindow()
    {
        try
        {
            WhaleFollowWant = false;
            WhaleMsgHooked = false;
            WhaleBoxValid = false;
            WhalePageUp = false;
            LastWhale = null;                 // 否则 PushWhale 看到 "on"==LastWhale 就不重建
            if (WhaleWin != null) { try { WhaleWin.Close(); } catch { } }
        }
        catch { }
        WhaleWin = null; WhaleWv = null; WhaleHwnd = IntPtr.Zero;
        WhaleFishX = double.NaN; WhaleFishY = double.NaN;
    }

    /// <summary>创建 WebView2 环境 → 挂到 WhaleWv → 导航 whale.html（2026-10-31 自愈改造）。
    /// 任何一步失败都只是"这次没成"——PushWhale 每 3 秒重试，直到页面真正起来。
    /// 🔴 环境对象**创建成功必须缓存复用**：每次重试都 CreateAsync(同一个 udf) 会
    ///    撞"目录被占用"全灭（真机踩过 ⇒ 页面永远 about:blank + 浏览器进程泄漏）。</summary>
    static CoreWebView2Environment WhaleEnvCached = null;

    static void StartWhaleEnv()
    {
        try
        {
            if (WhaleWv == null || WhaleWin == null) return;
            if (WhaleEnvCached != null) { EnsureWhaleCore(); return; }
            string exeDir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
            string udf = Path.Combine(exeDir, "pet-udf-whale" + Suffix);
            try { if (!Directory.Exists(udf)) Directory.CreateDirectory(udf); } catch { }
            var opts = new CoreWebView2EnvironmentOptions(
                "--autoplay-policy=no-user-gesture-required --remote-debugging-port=9224");
            CoreWebView2Environment.CreateAsync(null, udf, opts).ContinueWith(t =>
            {
                if (t.IsFaulted) { Log("whale env FAULT (will retry): " + t.Exception.GetBaseException().Message); return; }
                WhaleEnvCached = t.Result;
                WhaleWin.Dispatcher.BeginInvoke(new Action(() => EnsureWhaleCore()), DispatcherPriority.Background);
            });
        }
        catch (Exception ex0) { Log("whale start EXC: " + ex0.Message); }
    }

    static void EnsureWhaleCore()
    {
        try
        {
            WhaleWv.EnsureCoreWebView2Async(WhaleEnvCached).ContinueWith(t2 =>
            {
                if (t2.IsFaulted) { Log("whale core FAULT (will retry): " + t2.Exception.GetBaseException().Message); return; }
                WhaleWin.Dispatcher.BeginInvoke(new Action(() =>
                {
                    try
                    {
                        WhaleWv.DefaultBackgroundColor = System.Drawing.Color.FromArgb(0, 0, 0, 0);
                        var st = WhaleWv.CoreWebView2.Settings;
                        st.AreDefaultContextMenusEnabled = false;
                        st.IsStatusBarEnabled = false;
                        st.AreDevToolsEnabled = false;
                        WhaleWv.CoreWebView2.NavigationCompleted += (s3, e3) =>
                        {
                            Log("whale nav completed ok=" + e3.IsSuccess);
                            WhalePageUp = e3.IsSuccess;   // 失败拨回 false ⇒ 3 秒后重试
                        };
                        // ⭐ v0.5.23 小小鱼可点：页面每 250ms 报包围盒 + 双击转发取消。
                        //  ⚠️ 只挂一次（EnsureWhaleCore 重试会重进这里，重复挂 = 双击转发两次）
                        if (!WhaleMsgHooked)
                        {
                            WhaleMsgHooked = true;
                            WhaleWv.CoreWebView2.WebMessageReceived += (s4, e4) =>
                            {
                                try
                                {
                                    string m = e4.TryGetWebMessageAsString();
                                    if (m.StartsWith("whale:box:"))
                                    {
                                        var jbox = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(m.Substring(10));
                                        WhaleBoxX = Convert.ToDouble(jbox["x"]); WhaleBoxY = Convert.ToDouble(jbox["y"]);
                                        WhaleBoxW = Convert.ToDouble(jbox["w"]); WhaleBoxH = Convert.ToDouble(jbox["h"]);
                                        WhaleBoxDpr = Convert.ToDouble(jbox["dpr"]);
                                        WhaleBoxValid = true;
                                        WhaleTgtX = Convert.ToDouble(jbox["tx"]); WhaleTgtY = Convert.ToDouble(jbox["ty"]);
                                        WhaleTgtValid = Convert.ToInt32(jbox["tv"]) == 1;
                                    }
                                    else if (m.StartsWith("whale:pos:"))
                                    {
                                        /* ⭐ 2026-11-09 小窗跟随：页面每帧报鱼在**虚拟画布**里的
                                         *  CSS 坐标；跟随线程据此把窗口挪过去。
                                         *  ⚠️ 必须是虚拟坐标（1325×878 那套），不是视口坐标 ——
                                         *    否则一挪窗口坐标就跟着变，会自激振荡。 */
                                        string[] xy = m.Substring(10).Split(',');
                                        if (xy.Length == 2)
                                        {
                                            double px, py;
                                            if (double.TryParse(xy[0], out px) && double.TryParse(xy[1], out py))
                                            {
                                                WhaleFishX = px; WhaleFishY = py;
                                                WhaleLastPosAt = DateTime.Now;
                                                /* ⭐ 直达：收到就挪，不再等 8ms 轮询 ——
                                                 *  少一跳延迟，窗口更新就跟页面 60fps 一拍不落。 */
                                                MoveWhaleWindowTo(px, py);
                                            }
                                        }
                                    }
                                    else if (m == "whale:dblclick")
                                    {
                                        Log("whale: 双击小小鱼 → 中断当前任务");
                                        System.Threading.ThreadPool.QueueUserWorkItem(_ => PostTaskInterrupt());
                                    }
                                }
                                catch (Exception ex5) { Log("whale msg EXC: " + ex5.Message); }
                            };
                        }
                        int port = StaticServerPort;
                        if (port <= 0) { Log("whale: 主静态服务未就绪（StaticServerPort=0），稍后重试"); return; }
                        // 接口地址随 URL 传给页面（静态服务端口 ≠ API 端口，相对路径够不着）
                        // 🔴 whale.html 本体也加时间戳 —— WebView2 会缓存 HTML，
                        //    改了页面里的 <script src> 版本号都不生效（真机踩过）
                        string url = "http://127.0.0.1:" + port + "/tools/pet-page/whale.html?api="
                            + Uri.EscapeDataString(ApiBase())
                            + "&vw=" + ((int)Math.Round(SystemParameters.WorkArea.Width)).ToString()
                            + "&vh=" + ((int)Math.Round(SystemParameters.WorkArea.Height)).ToString()
                            + "&follow=" + (WhaleWinMode == "full" ? "0" : "1")
                            + "&t=" + DateTime.Now.Ticks;
                        Log("whale navigating: " + url);
                        WhalePageUp = true;   // 导航已发起；成败由 NavigationCompleted 定
                        WhaleWv.Source = new Uri(url);
                    }
                    catch (Exception ex3) { Log("whale post-core EXC: " + ex3.Message); }
                }), DispatcherPriority.Background);
            });
        }
        catch (Exception exE) { Log("whale core EXC: " + exE.Message); }
    }

    /* ══════════════════════════════════════════════════════════════════
     * ⭐⭐ 棋局标记层（2026-10-30 V1.1）—— 五子棋推荐落子的独立红圈
     * ──────────────────────────────────────────────────────────────────
     *  · 全屏透明置顶窗 + WM_NCHITTEST 全穿透（同弹幕/鲸鱼层）——
     *    红圈是【看得见摸不着】的建议标记，绝不抢点击、绝不改游戏内容。
     *  · 位置由插件写状态文件 marker 字段（JSON 字符串：on/x/y/r/reason，
     *    x/y/r 是屏幕物理像素），500ms 一拍 → 物理像素换算成窗口 CSS 坐标
     *    推给页面画圈。识别不可靠时插件侧直接给 {"on":false} —— 不标比标错强。
     * ══════════════════════════════════════════════════════════════════ */
    public static Window MarkerWin;
    public static WebView2CompositionControl MarkerWv;
    static double MarkerSavedLeft = 0, MarkerSavedTop = 0, MarkerSavedW = 0, MarkerSavedH = 0;
    static double MarkerWaLeft = 0, MarkerWaTop = 0, MarkerDpi = 1.0;   // 工作区 DIP 原点 + DPI（物理→CSS 换算）
    static string LastMarker = "";
    static IntPtr MarkerPrevWndProc = IntPtr.Zero;
    static WndProcDelegate MarkerWndProcDelegate = MarkerWndProc;

    static IntPtr MarkerWndProc(IntPtr h, uint msg, IntPtr wp, IntPtr lp)
    {
        try { if (msg == WM_NCHITTEST) return new IntPtr(HTTRANSPARENT); }
        catch { }
        if (MarkerPrevWndProc == IntPtr.Zero) return IntPtr.Zero;
        return CallWindowProc(MarkerPrevWndProc, h, msg, wp, lp);
    }

    static void PushMarker()
    {
        try
        {
            string s = StateStr("marker");
            if (string.IsNullOrEmpty(s)) s = "";
            bool nowOn = s.Contains("\"on\":true");
            bool wasOn = LastMarker.Contains("\"on\":true");
            if (s == LastMarker) return;
            LastMarker = s;
            if (!nowOn)
            {
                if (MarkerWin != null) EnsureMarkerWindow(false);
                return;
            }
            if (MarkerWin == null) { LastMarker = ""; EnsureMarkerWindow(true); return; }   // 建窗异步，下一拍再推位置
            EnsureMarkerWindow(true);
            double sx = 0, sy = 0, r = 16; string reason = "";
            try
            {
                var m = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(s);
                if (m != null)
                {
                    if (m.ContainsKey("x")) sx = Convert.ToDouble(m["x"]);
                    if (m.ContainsKey("y")) sy = Convert.ToDouble(m["y"]);
                    if (m.ContainsKey("r")) r = Convert.ToDouble(m["r"]);
                    if (m.ContainsKey("reason") && m["reason"] is string) reason = (string)m["reason"];
                }
            }
            catch { }
            // 物理像素 → 工作区 CSS 坐标：css = 物理 / DPI − 工作区DIP原点
            double cx = sx / Math.Max(0.1, MarkerDpi) - MarkerWaLeft;
            double cy = sy / Math.Max(0.1, MarkerDpi) - MarkerWaTop;
            double cr = Math.Max(8, r / Math.Max(0.1, MarkerDpi));
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            string json = "{\"on\":true,\"x\":" + cx.ToString("F1", inv) + ",\"y\":" + cy.ToString("F1", inv)
                + ",\"r\":" + cr.ToString("F1", inv) + ",\"reason\":" + JsString(reason) + "}";
            if (MarkerWv != null && MarkerWv.CoreWebView2 != null)
                MarkerWv.CoreWebView2.ExecuteScriptAsync("window.__markerSet && window.__markerSet(" + JsString(json) + ");");
        }
        catch { }
    }

    static void EnsureMarkerWindow(bool show)
    {
        try
        {
            if (show)
            {
                if (MarkerWin != null)
                {
                    MarkerWin.Opacity = 1.0;
                    MarkerWin.Left = MarkerSavedLeft; MarkerWin.Top = MarkerSavedTop;
                    MarkerWin.Width = MarkerSavedW; MarkerWin.Height = MarkerSavedH;
                    if (!MarkerWin.IsVisible) MarkerWin.Show();
                    MarkerWin.Topmost = true;
                    return;
                }
                BuildMarkerWindow();
            }
            else
            {
                if (MarkerWin != null)
                {
                    try
                    {
                        MarkerSavedLeft = MarkerWin.Left; MarkerSavedTop = MarkerWin.Top;
                        MarkerSavedW = MarkerWin.Width; MarkerSavedH = MarkerWin.Height;
                        MarkerWin.Opacity = 0;
                        MarkerWin.Left = -32000; MarkerWin.Top = -32000;
                    }
                    catch { }
                    Log("marker overlay hidden (moved offscreen)");
                }
            }
        }
        catch (Exception ex) { Log("marker win EXC: " + ex.Message); }
    }

    static void BuildMarkerWindow()
    {
        var wa = SystemParameters.WorkArea;
        MarkerWaLeft = wa.Left; MarkerWaTop = wa.Top;
        MarkerWin = new Window();
        MarkerWin.WindowStyle = WindowStyle.None;
        MarkerWin.AllowsTransparency = true;
        MarkerWin.Background = Brushes.Transparent;
        MarkerWin.Topmost = true;
        MarkerWin.ShowInTaskbar = false;
        MarkerWin.ShowActivated = false;
        MarkerWin.ResizeMode = ResizeMode.NoResize;
        MarkerWin.Left = wa.Left; MarkerWin.Top = wa.Top;
        MarkerWin.Width = wa.Width; MarkerWin.Height = wa.Height;
        MarkerWin.Title = "deskpet-marker";

        MarkerWv = new WebView2CompositionControl();
        MarkerWv.AllowExternalDrop = false;
        MarkerWin.Content = MarkerWv;

        MarkerWin.SourceInitialized += (s, e) =>
        {
            try
            {
                var h = new WindowInteropHelper(MarkerWin).Handle;
                long ex = GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64();
                ex |= WS_EX_TOOLWINDOW;
                ex |= WS_EX_NOACTIVATE;
                SetWindowLongPtr(h, GWL_EXSTYLE, new IntPtr(ex));
                MarkerPrevWndProc = SetWindowLongPtr(h, GWL_WNDPROC, Marshal.GetFunctionPointerForDelegate(MarkerWndProcDelegate));
                SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0,
                    SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
                // DPI：DIP→物理的换算系数（物理 = DIP × dpi）
                try
                {
                    var src = System.Windows.PresentationSource.FromVisual(MarkerWin);
                    if (src != null && src.CompositionTarget != null)
                        MarkerDpi = src.CompositionTarget.TransformToDevice.M11;
                }
                catch { MarkerDpi = 1.0; }
                Log("marker overlay ex=0x" + GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64().ToString("X8") + " dpi=" + MarkerDpi.ToString("F2"));
            }
            catch (Exception ex2) { Log("marker style EXC: " + ex2.Message); }
        };
        MarkerWin.Show();
        Log("marker overlay shown " + (int)wa.Width + "x" + (int)wa.Height);

        string exeDir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
        string udf = Path.Combine(exeDir, "pet-udf-marker" + Suffix);
        try { if (!Directory.Exists(udf)) Directory.CreateDirectory(udf); } catch { }
        var opts = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
        CoreWebView2Environment.CreateAsync(null, udf, opts).ContinueWith(t =>
        {
            if (t.IsFaulted) { Log("marker env FAULT: " + t.Exception.GetBaseException().Message); return; }
            MarkerWin.Dispatcher.BeginInvoke(new Action(() =>
            {
                MarkerWv.EnsureCoreWebView2Async(t.Result).ContinueWith(t2 =>
                {
                    if (t2.IsFaulted) { Log("marker core FAULT: " + t2.Exception.GetBaseException().Message); return; }
                    MarkerWin.Dispatcher.BeginInvoke(new Action(() =>
                    {
                        try
                        {
                            MarkerWv.DefaultBackgroundColor = System.Drawing.Color.FromArgb(0, 0, 0, 0);
                            var st = MarkerWv.CoreWebView2.Settings;
                            st.AreDefaultContextMenusEnabled = false;
                            st.IsStatusBarEnabled = false;
                            st.AreDevToolsEnabled = false;
                            int port = StaticServerPort;
                            if (port <= 0) { Log("marker: 主静态服务未就绪"); return; }
                            string url = "http://127.0.0.1:" + port + "/tools/pet-page/marker.html";
                            Log("marker navigating: " + url);
                            MarkerWv.Source = new Uri(url);
                        }
                        catch (Exception ex3) { Log("marker post-core EXC: " + ex3.Message); }
                    }), DispatcherPriority.Background);
                });
            }), DispatcherPriority.Background);
        });
    }

    /// <summary>刚从页面收到 pet:danmaku 时要优先用的模式（状态文件可能慢一拍）。</summary>
    static string DanmakuModePreferred = null;
    /// <summary>刚从页面收到预设开关时要优先用的值（状态文件可能慢一拍）。</summary>
    static bool? PresetDanmakuPreferred = null;
    /// <summary>上一次推给全屏页的出现方式（用来判断要不要再推一次）。</summary>
    static string LastPushedDanmakuForm = null;

    /// <summary>把"现在该显示什么弹幕"推给全屏弹幕页：mode = 'full' 才铺满，其它一律空。</summary>
    static void PushDanmakuMode()
    {
        string preferred = DanmakuModePreferred;
        bool? presetPreferred = PresetDanmakuPreferred;
        try
        {
            /* 窗口还没好就先别清“刚点”的值：等窗口起来后的 Push 再用它。 */
            if (DanmakuWv == null || DanmakuWv.CoreWebView2 == null) return;
            DanmakuModePreferred = null;
            PresetDanmakuPreferred = null;
            // ⭐ 2026-10-26：把**字幕模式**也推过去 ——
            //   全屏弹幕窗是**另一套实现**（不加载 pet.js）⇒ 它自己不知道现在是哪个模式
            //   ⇒ 切到直播间模式，全屏还是满屏"主人加油呀～"（主人当场报的）。
            // 🔴 2026-10-27 修：这里原来**只信内存里那个 SubtitleMode** ——
            //   那是页面 postMessage 通知来的。⇒ **宿主重启后**内存是 "normal"，
            //   页面还没来得及通知（或者通知丢了）⇒ 全屏窗就按普通模式飘。
            //   ⇒ 现在先从**状态文件**读一次（那儿是权威），读不到再信内存。
            string sub = SubtitleModeFromState() ?? SubtitleMode;
            // 🔴 2026-10-27：弹幕三态**也一样**从状态文件取权威值 ——
            //   DanmakuMode / DanmakuPersona 原来只存内存（页面 postMessage 通知来的）
            //   ⇒ 宿主重启后是 "off" / "infp" ⇒ 全屏窗按错的模式开、按错的人格飘。
            string mode = preferred ?? DanmakuModeFromState() ?? DanmakuMode;
            string persona = DanmakuPersonaFromState() ?? DanmakuPersona ?? "infp";
            /* ⭐ 2026-11-07：出现方式一起推 —— 主人点「飘过/突然出现/停一下/混合」
             *   要**立刻**看到变化，不能等全屏页那 5 秒一次的 /state 轮询。 */
            string form = DanmakuFormFromState() ?? DanmakuForm ?? "mix";
            /* ⭐ 2026-11-11：预设开关也一起推。全屏页之前是另一套实现，
               只看 /state 不够快，而且旧代码根本不读这个字段。 */
            bool presetOff = presetPreferred ?? PresetDanmakuOffFromState() ?? PresetDanmakuOff;
            PresetDanmakuOff = presetOff;
            if (mode != "full")
            {
                DanmakuNativeClear();
                lock (PendingSayDm) PendingSayDm.Clear();
            }
            DanmakuWv.CoreWebView2.ExecuteScriptAsync(
                "window.__dmSetPreset && window.__dmSetPreset(" + (presetOff ? "true" : "false") + ");"
                + "window.__dmSetMode && window.__dmSetMode(" + JsString(mode) + "," + JsString(persona) + "," + JsString(sub) + ");"
                + "window.__dmSetForm && window.__dmSetForm(" + JsString(form) + ");");
            LastPushedDanmakuForm = form;
        }
        catch { }
    }

    /// <summary>页面刚报来的模式优先，避免状态文件还没写入时把旧模式推回去。</summary>
    static void PushDanmakuModeWith(string mode)
    {
        DanmakuModePreferred = mode;
        PushDanmakuMode();
    }

    /// <summary>预设开关刚被点：用内存里的新值推，别被还没写完的状态文件顶回去。</summary>
    static void PushDanmakuPresetWith(bool off)
    {
        PresetDanmakuPreferred = off;
        PushDanmakuMode();
    }

    static string LastPushedDanmakuScreen = null;
    /// <summary>把真实工作区（DIP）推给全屏页；B2 的 32×32 隐藏 WebView 靠它排版。
    /// 同时把 B2 覆盖层/轨道数按当前屏幕更新（多显示器/DPI/任务栏变化都能自愈）。</summary>
    static void PushDanmakuScreen(bool force = false)
    {
        try
        {
            var wa = SystemParameters.WorkArea;
            double k = PxPerDip();
            int pw = (int)Math.Round(wa.Width * (k > 0 ? k : 1.0));
            int ph = (int)Math.Round(wa.Height * (k > 0 ? k : 1.0));
            if (DanmakuOverlayB2.Enabled)
            {
                try { DanmakuOverlayB2.UpdateScreen(pw, ph, k); } catch { }
                try { DanmakuOverlayB2.SetLaneCount(DanmakuLaneCount(wa.Height, DanmakuFit.FontSizeFor(wa.Width, wa.Height))); } catch { }
            }
            else if (DanmakuWin != null && DanmakuWin.IsVisible)
            {
                DanmakuWin.Left = wa.Left;
                DanmakuWin.Top = wa.Top;
                DanmakuWin.Width = wa.Width;
                DanmakuWin.Height = wa.Height;
            }
            var wv = DanmakuWv;
            if (wv == null || wv.CoreWebView2 == null) return;
            var payload = new Dictionary<string, object>
            {
                { "width", Math.Round(wa.Width, 1) },
                { "height", Math.Round(wa.Height, 1) },
                { "dpr", Math.Round(k, 3) },
                { "left", Math.Round(wa.Left, 1) },
                { "top", Math.Round(wa.Top, 1) },
            };
            string json = new JavaScriptSerializer().Serialize(payload);
            if (!force && json == LastPushedDanmakuScreen) return;
            LastPushedDanmakuScreen = json;
            wv.CoreWebView2.ExecuteScriptAsync(
                "window.__dmScreen && window.__dmScreen(" + json + ");");
        }
        catch (Exception ex) { Log("push danmaku screen EXC: " + ex.Message); }
    }

    /// <summary>把她日常说的话转发给全屏页；页面没 ready 就先排队，导航完成后补发。</summary>
    static void PushSayDm(string text)
    {
        if (string.IsNullOrEmpty(text)) return;
        var wv = DanmakuWv;
        if (wv == null || wv.CoreWebView2 == null)
        {
            lock (PendingSayDm)
            {
                if (PendingSayDm.Count >= 40) PendingSayDm.Dequeue();
                PendingSayDm.Enqueue(text);
            }
            return;
        }
        try
        {
            wv.CoreWebView2.ExecuteScriptAsync(
                "window.__dmSay && window.__dmSay(" + JsString(text) + ");");
        }
        catch (Exception ex) { Log("saydm 转发 EXC: " + ex.Message); }
    }

    /// <summary>全屏页导航完成后，把等着的“她说的话”补发出去。</summary>
    static void FlushPendingSayDm()
    {
        var wv = DanmakuWv;
        if (wv == null || wv.CoreWebView2 == null) return;
        while (true)
        {
            string text = null;
            lock (PendingSayDm)
            {
                if (PendingSayDm.Count == 0) break;
                text = PendingSayDm.Dequeue();
            }
            if (string.IsNullOrEmpty(text)) continue;
            try
            {
                wv.CoreWebView2.ExecuteScriptAsync(
                    "window.__dmSay && window.__dmSay(" + JsString(text) + ");");
            }
            catch { }
        }
    }

    /// <summary>只把出现方式推给全屏页（主人点了按钮要立刻生效，不等 5 秒轮询）。</summary>
    static void PushDanmakuFormIfChanged()
    {
        try
        {
            if (DanmakuWv == null || DanmakuWv.CoreWebView2 == null) return;
            string form = DanmakuFormFromState();
            if (string.IsNullOrEmpty(form)) return;
            if (form == LastPushedDanmakuForm) return;
            LastPushedDanmakuForm = form;
            DanmakuForm = form;
            DanmakuWv.CoreWebView2.ExecuteScriptAsync(
                "window.__dmSetForm && window.__dmSetForm(" + JsString(form) + ");");
        }
        catch { }
    }

    /// <summary>⭐ 2026-11-12：启动弹幕计划变化时立刻推给全屏页。
    ///  状态文件每 500ms 读一次；按 burstId 去重，同一轮不会重复执行。
    ///  🔴 2026-11-13 修「弹幕一条都不出来」：
    ///    切模式时页面会 `LaunchBurst.cancel('mode-change')`（danmaku.html:892），
    ///    但这里 `LastLaunchBurstId` 还记着那个 id ⇒ 同一个 burst **永远不会再推**
    ///    ⇒ 实测 state 卡在 `cancelled:true, lastError:"mode-change", spawned:0`。
    ///    修法：页面取消时**主动上报** `danmaku-state:launch-cancelled:<id>`，
    ///    宿主收到就把去重记录清掉，允许重推一次。
    ///    ⚠️ 为什么不让宿主自己读 cancelled：后端**从不写**这个字段（只在页面内存里），
    ///       按它判断会永远不触发；而且那样会变成每 500ms 重推一次的死循环。
    ///       只有"页面真的取消了"这一个事件才清 —— 一次取消清一次，不会重复。
    static string LastLaunchBurstId = null;
    static void PushDanmakuLaunchIfChanged()
    {
        try
        {
            if (DanmakuWv == null || DanmakuWv.CoreWebView2 == null) return;
            if (!File.Exists(StateFile)) return;
            string txt = ReadSharedText(StateFile).TrimStart('\uFEFF');
            var ser = new JavaScriptSerializer();
            var j = ser.Deserialize<Dictionary<string, object>>(txt);
            if (j == null || !j.ContainsKey("launchBurst") || j["launchBurst"] == null) return;
            var lb = j["launchBurst"] as Dictionary<string, object>;
            if (lb == null) return;
            string id = lb.ContainsKey("burstId") ? Convert.ToString(lb["burstId"]) : "";
            if (string.IsNullOrEmpty(id) || id == LastLaunchBurstId) return;
            LastLaunchBurstId = id;
            string json = ser.Serialize(lb);
            DanmakuWv.CoreWebView2.ExecuteScriptAsync(
                "window.__dmLaunch && window.__dmLaunch(" + JsString(json) + ");");
            Log("launch burst -> full: " + id);
        }
        catch (Exception ex) { Log("launch burst push EXC: " + ex.Message); }
    }

    /// <summary>从状态文件里读一个字符串字段。读不到返回 null。</summary>
    static string StateStr(string key)
    {
        try
        {
            if (!File.Exists(StateFile)) return null;
            string txt = ReadSharedText(StateFile).TrimStart('\uFEFF');
            var j = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(txt);
            if (j == null) return null;
            if (j.ContainsKey(key) && j[key] is string) return (string)j[key];
        }
        catch { }
        return null;
    }

    /// <summary>宿主配置文件（跟状态文件同目录的 config.json）。</summary>
    static string CfgFile
    {
        get { try { return Path.Combine(Path.GetDirectoryName(StateFile) ?? "", "config.json"); } catch { return ""; } }
    }

    /// <summary>从 config.json 读一个字段（原生对象，读不到返回 null）。
    /// 🔴 2026-11-15「模式混用」根治：config.json 是 /state 端点的**同源权威**
    /// （页面 5 秒轮询认它），而状态文件里的镜像值可能滞后一拍 ——
    /// 宿主开机推 A、5 秒后被页面拉回 B，主人看到的就是模式来回翻。
    /// ⇒ 宿主也认 config.json，状态文件只做兜底。</summary>
    static object CfgValue(string key)
    {
        try
        {
            string f = CfgFile;
            if (string.IsNullOrEmpty(f) || !File.Exists(f)) return null;
            string txt = ReadSharedText(f).TrimStart('\uFEFF');
            var j = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(txt);
            if (j == null) return null;
            return j.ContainsKey(key) ? j[key] : null;
        }
        catch { return null; }
    }

    /// <summary>读字幕模式（normal / live）。config.json 权威，状态文件兜底。</summary>
    static string SubtitleModeFromState()
    {
        string s = Convert.ToString(CfgValue("petSubtitleMode") ?? "");
        if (s == "live" || s == "normal") return s;
        s = StateStr("subtitleMode");
        if (s == null) return null;
        return (s == "live") ? "live" : "normal";
    }

    /// <summary>读弹幕三态（off / local / full）。config.json 的 petDanmakuMode
    /// 是权威（/state 同源），状态文件镜像只做兜底。</summary>
    static string DanmakuModeFromState()
    {
        string s = Convert.ToString(CfgValue("petDanmakuMode") ?? "");
        if (s == "full" || s == "local") return s;
        if (s == "off") return "off";
        s = StateStr("danmakuMode");
        if (s == null) return null;
        if (s == "full" || s == "local") return s;
        return "off";
    }

    /// <summary>从状态文件里读人格 id。读不到返回 null。</summary>
    static string DanmakuPersonaFromState()
    {
        string s = StateStr("persona");
        if (string.IsNullOrEmpty(s)) return null;
        return s;
    }

    /// <summary>读"预设弹幕是否已关"。config.json 的 petDanmakuPresetOff 是权威
    /// （/state 同源），状态文件镜像只做兜底。读不到返回 null。</summary>
    static bool? PresetDanmakuOffFromState()
    {
        try
        {
            object cv = CfgValue("petDanmakuPresetOff");
            if (cv is bool) return (bool)cv;
            if (!File.Exists(StateFile)) return null;
            string txt = ReadSharedText(StateFile).TrimStart('\uFEFF');
            var j = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(txt);
            if (j == null) return null;
            if (j.ContainsKey("danmakuPresetOff") && j["danmakuPresetOff"] is bool)
                return (bool)j["danmakuPresetOff"];
        }
        catch { }
        return null;
    }

    /// <summary>读当前弹幕出现方式（scroll/pop/fixed/mix）。
    /// 🔴 2026-11-15：config.json 的 petDanmakuForm 是权威（/state 同源），
    /// 状态文件的 danmakuForm 只是镜像，可能滞后 —— 只做兜底。</summary>
    static string DanmakuFormFromState()
    {
        string s = Convert.ToString(CfgValue("petDanmakuForm") ?? "");
        if (s == "scroll" || s == "pop" || s == "fixed" || s == "mix") return s;
        s = StateStr("danmakuForm");
        if (s == "scroll" || s == "pop" || s == "fixed" || s == "mix") return s;
        return null;
    }

    /// <summary>上次处理 pet:focus 的时刻（防抖，防 Activate ↔ focus 死循环）。</summary>
    static long LastFocusAt = 0;

    /// <summary>当前弹幕模式：'off' | 'local' | 'full'。由页面经 pet-cmd 同步过来。</summary>
    static string DanmakuMode = "off";
    static string DanmakuPersona = "infp";
    /* ⭐⭐ 字幕模式：'normal'（普通）/ 'live'（直播间）。2026-10-26 主人加的。
     *   ⚠️ 跟 DanmakuMode 是**两个维度**：
     *      DanmakuMode  = 弹幕飘在哪（关 / 她身边 / 满屏）
     *      SubtitleMode = 她的嘴说什么（自己的话 / 直播间的观众的话）
     *   原生右键菜单里那枚「字幕模式」二级要标 ✔ ⇒ 得知道现在在哪个。 */
    static string SubtitleMode = "normal";
    /* ⭐⭐ 2026-10-27 主人：「在右键菜单里，弹幕的二级添加关闭预设弹幕的功能，
     *   关闭之后飘的弹幕都是联动弹幕」
     *   true = 预设弹幕**已关**（只飘联动）。
     *   ⚠️ 权威值在状态文件里（`danmakuPresetOff`），这里只是给菜单标 ✔ 用的缓存
     *      —— 跟 DanmakuMode 同一个套路（菜单每次打开要现读，源在自己的状态文件）。 */
    static bool PresetDanmakuOff = false;
    /* ⭐ 2026-11-07 弹幕出现方式：scroll（飘过）/ pop（突然出现）/ fixed（停一下）/ mix（混合）。
     *   🔴 2026-11-15：权威值在 config.json（`petDanmakuForm`，/state 同源）——
     *      状态文件里的同名键只是镜像，可能滞后一拍，宿主曾经信它 ⇒
     *      开机推一个值、页面 5 秒后拉回另一个值，主人看到模式来回翻。 */
    static string DanmakuForm = "scroll";

    // ── ⑥ 原生右键菜单：点完把 act 回灌给页面执行（页面 doAction 是唯一实现） ──
    // 🔴 2026-10-25 主人：「人格应该有二级选项可以选择」
    //    原来只有一项「人格：下一任」，点一次循环换一个 —— 看不到有哪几种，也无法直选。
    //    现在人格做成**子菜单**：4 个档案一览无遗，点哪个换哪个。
    //    弹幕同理（主人要求区分全屏/局域），也做成子菜单。
    /// <summary>P4: HTML glass menu is the default. State field petNativeMenu=true keeps the old Win32 menu as fallback.</summary>
    static bool PetNativeMenuEnabled()
    {
        try
        {
            if (!File.Exists(StateFile)) return false;
            string txt = ReadSharedText(StateFile).TrimStart('\uFEFF');
            var j = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(txt);
            if (j == null || !j.ContainsKey("petNativeMenu")) return false;
            object v = j["petNativeMenu"];
            if (v is bool) return (bool)v;
            string s = Convert.ToString(v);
            return s == "on" || s == "true" || s == "1";
        }
        catch { return false; }
    }

    /* ══════════════════════════════════════════════════════════════════════
       🔴 2026-11-10：右键菜单「点不动 / 关不掉」的宿主侧修复
       ──────────────────────────────────────────────────────────────────────
       页面把菜单矩形当 cm 报上来（IsPointOnPet 认它），同时发 pet:ctxmenu-open
       让整窗临时可点 —— 这两件事一起做才成立：
         · 只报矩形：二级菜单展开后比初测尺寸高，边缘仍会穿；
         · 只开整窗：菜单关掉后如果不立刻退出，桌面点击就被 793×1049 吃掉。
       ⚠️ 退出必须**三重保险**：页面主动 close + 15 秒看门狗 + 点窗口外自动关。
       ══════════════════════════════════════════════════════════════════════ */
    /// <summary>聊天框是否打开着。
    /// 🔴 2026-11-10：打开期间**不许**把 NOACTIVATE 装回去 ——
    /// 装回去之后输入法不再组字（只能打英文）；关闭聊天框时才恢复。</summary>
    static bool ChatOpen = false;

    static void SetMenuModal(bool on)
    {
        try
        {
            if (on)
            {
                MenuModal = true;
                if (MenuModalTimer == null)
                {
                    MenuModalTimer = new DispatcherTimer();
                    MenuModalTimer.Interval = TimeSpan.FromSeconds(15);
                    MenuModalTimer.Tick += (s, e) =>
                    {
                        try { MenuModalTimer.Stop(); } catch { }
                        Log("ctxmenu modal 超时 15 秒 -> 强制退出（防桌面点击被吃掉）");
                        SetMenuModal(false);
                        try
                        {
                            if (Wv != null && Wv.CoreWebView2 != null)
                                Wv.CoreWebView2.PostWebMessageAsString("pet:ctxmenu-forceclose");
                        }
                        catch { }
                    };
                }
                try { MenuModalTimer.Stop(); MenuModalTimer.Start(); } catch { }
                /* 摘掉 NOACTIVATE 并激活 —— 窗口成为前台后，点别处系统必发
                   WM_ACTIVATE(WA_INACTIVE)，那是"取消菜单"最可靠的信号。 */
                if (!MenuHadActivate)
                {
                    try
                    {
                        long ex = GetEx();
                        MenuPrevNoActivate = (ex & WS_EX_NOACTIVATE) != 0;
                        if (MenuPrevNoActivate) SetWindowLongPtr(Hwnd, GWL_EXSTYLE, new IntPtr(ex & ~WS_EX_NOACTIVATE));
                        Win.Activate();
                        MenuHadActivate = true;
                        Log("ctxmenu: 临时激活（点别处会收到 WM_ACTIVATE 取消菜单）");
                    }
                    catch (Exception exh) { Log("ctxmenu activate EXC: " + exh.Message); }
                }
                Log("ctxmenu modal ON (整窗可点，菜单关掉立刻退出)");
            }
            else
            {
                MenuModal = false;
                try { if (MenuModalTimer != null) MenuModalTimer.Stop(); } catch { }
                /* 立刻把 NOACTIVATE 装回去（否则打完字窗口一直"可激活"，小小鱼会闪）。 */
                try
                {
                    if (MenuHadActivate)
                    {
                        if (MenuPrevNoActivate)
                        {
                            long ex = GetEx();
                            SetWindowLongPtr(Hwnd, GWL_EXSTYLE, new IntPtr(ex | WS_EX_NOACTIVATE));
                        }
                        MenuHadActivate = false;
                    }
                }
                catch { }
                Log("ctxmenu modal OFF");
            }
        }
        catch (Exception ex) { Log("SetMenuModal EXC: " + ex.Message); }
    }

    /// <summary>P4: forward page right-click coordinates back to the page as pet:ctxmenu:x,y.</summary>
    static void PostCtxMenu(string msg)    {
        int x = 0, y = 0;
        try
        {
            string[] parts = msg.Split(':');
            if (parts.Length >= 3)
            {
                string[] xy = parts[2].Split(',');
                int.TryParse(xy[0], out x);
                if (xy.Length > 1) int.TryParse(xy[1], out y);
            }
        }
        catch { }
        try
        {
            if (Wv == null || Wv.CoreWebView2 == null) return;
            string payload = "pet:ctxmenu:" + x + "," + y;
            Log("ctxmenu -> page " + payload);
            Wv.CoreWebView2.PostWebMessageAsString(payload);
        }
        catch (Exception ex)
        {
            Log("ctxmenu post EXC: " + ex.Message);
            try
            {
                if (Wv != null && Wv.CoreWebView2 != null)
                    Wv.CoreWebView2.ExecuteScriptAsync("window.__petCtxMenu && window.__petCtxMenu(" + x + "," + y + ");");
            }
            catch { }
        }
    }

    static void ShowNativeMenu()
    {
        /* 🔴 2026-10-26：表情清单要**现问页面**（每个人格不一样）。
         *   ExecuteScriptAsync 是异步的 ⇒ 分两段：先问，拿到再画菜单。
         *   问不到（页面没起�?超时）⇒ 用一个静态兜底清单，不让菜单开不出来�?*/
        try
        {
            if (Wv != null && Wv.CoreWebView2 != null)
            {
                var q = Wv.CoreWebView2.ExecuteScriptAsync(
                    "JSON.stringify((window.__petExpressions && window.__petExpressions()) || [])");
                q.ContinueWith(tq =>
                {
                    try
                    {
                        var arr = ParseExprList(tq.IsFaulted ? "" : tq.Result);
                        Win.Dispatcher.BeginInvoke(new Action(() => { BuildNativeMenu(arr); }));
                    }
                    catch (Exception ex) { Log("expr list EXC: " + ex.Message); }
                });
                return;
            }
        }
        catch (Exception ex) { Log("expr query EXC: " + ex.Message); }
        BuildNativeMenu(null);
    }

    /// <summary>解析页面回的表情清单 JSON：[{"name":"smile","label":"笑"}]</summary>
    static List<string[]> ParseExprList(string json)
    {
        var outv = new List<string[]>();
        try
        {
            string s = (json ?? "").Trim();
            // ExecuteScriptAsync 回的是**已经求值**的 JSON 文本。
            // 但页面那句是 JSON.stringify(...) 的结果 ⇒ 外层是引号，里面是转义引号。
            // ⇒ 先剥外层引号，再把 \" 还原成 "，否则 JSON 解析器直接炸
            //   （实测报错：传入的对象无效，应为":"或"}"）。
            if (s.StartsWith("\"") && s.EndsWith("\"") && s.Length >= 2) s = s.Substring(1, s.Length - 2);
            s = s.Replace("\\\"", "\"");
            if (string.IsNullOrEmpty(s) || s == "null" || s == "[]") return outv;
            var ser = new JavaScriptSerializer();
            var arr = ser.Deserialize<object[]>(s);
            if (arr == null) return outv;
            foreach (var o in arr)
            {
                var d = o as Dictionary<string, object>;
                if (d == null) continue;
                string nm = d.ContainsKey("name") ? Convert.ToString(d["name"]) : "";
                if (string.IsNullOrEmpty(nm)) continue;
                string lb = d.ContainsKey("label") ? Convert.ToString(d["label"]) : nm;
                outv.Add(new string[] { lb, "expr-" + nm });
            }
        }
        catch (Exception ex) { Log("ParseExprList EXC: " + ex.Message); }
        return outv;
    }

    /// <summary>兜底表情清单（页面问不到时用；参数来自官方 7 个预设）</summary>
    static readonly string[][] FallbackExprs = new string[][]
    {
        new string[] { "平静", "expr-neutral" },
        new string[] { "笑", "expr-smile" },
        new string[] { "笑眼", "expr-usume" },
        new string[] { "吃惊", "expr-surprise" },
        new string[] { "ジト目", "expr-jito" },
    };

    /// <summary>画菜单（exprs = 当前人格的表情清单；null = 用兜底）。</summary>
    static void BuildNativeMenu(List<string[]> exprs)
    {
        /* ⭐ 2026-10-27：菜单里的 ✔ 要标"当前状态"，所以每次打开都**现读**状态文件。
           跟弹幕三态/字幕模式同一个做法（它们也是在 BuildNativeMenu 外面读的），
           这里补上"预设弹幕关了没有"这一项。 */
        try
        {
            var p = PresetDanmakuOffFromState();
            if (p.HasValue) PresetDanmakuOff = p.Value;
            var df = DanmakuFormFromState();
            if (!string.IsNullOrEmpty(df)) DanmakuForm = df;
        }
        catch { }
        /* �?2026-11-01 换成 Win32 原生菜单�?
         *   �?WPF ContextMenu �?WS_EX_NOACTIVATE 的桌宠窗上拿不到“点外面”的
         *   鼠标捕获 �?必须点回桌宠窗口才关�?
         *   TrackPopupMenuEx 由系统管 dismissal：点桌面/别的程序/�?Esc 都自动关�?*/
        IntPtr menu = CreatePopupMenu();
        var actions = new List<string>();
        int nextId = 1;
        /* ⭐（B5）搭档窗口只留没有全局副作用的项（表情/退出/日记）。
         *   语音/弹幕/字幕/人格这些开关改的都是全局 cfg —— 在搭档上点会打到主宠身上，
         *   还不如不放，主人要调就回主宠右键或面板。 */
        bool isMain = (Instance == "main");

        Action<string, string> addAct = (text, act) =>
        {
            int id = nextId++;
            actions.Add(act);
            AppendMenu(menu, MF_STRING, new IntPtr(id), text);
        };
        Action addSep = () => AppendMenu(menu, MF_SEPARATOR, IntPtr.Zero, null);
        // 子菜单：text -> [(label, act)]
        Action<string, string[][]> addSub = (title, items) =>
        {
            IntPtr sub = CreatePopupMenu();
            foreach (var pair in items)
            {
                int id = nextId++;
                actions.Add(pair[1]);
                AppendMenu(sub, MF_STRING, new IntPtr(id), pair[0]);
            }
            AppendMenu(menu, MF_POPUP, sub, title);
        };

        if (isMain) { addAct("跟她说话", "chat"); addAct("摸摸她", "pat"); addSep(); }   //（B5）搭档不露全局聊天入口
        /* ⭐⭐ 表情（2026-10-26 新做）——
         *   主人：「动作表情太少了…预设写表情功能啊…这个表情是不是该绑定在毒舌模式，
         *          每个模式都应该有，专属表情」
         *   ⇒ 原生菜单里加一个「表情」二级，里面是**当前人格**的表情。
         *     ⚠️ 人格不同，表情项不同 ⇒ 菜单每次打开都**现问页面**要当前清单
         *        （不能写死，否则换人格后菜单还对不上）。
         *   再点同一个表情 = 取消（官方 Anime2.5DRig 的 togglePreset 机制）。 */
        /* 表情清单 = **当前人格**的（主人：「每个模式都应该有，专属表情」）。
         *   页面问不到才用兜底那份（官方 7 个预设的通用子集）。 */
        var exprItems = new List<string[]>();
        exprItems.Add(new string[] { "🎲 随机来一个", "expr-random" });
        var useExprs = (exprs != null && exprs.Count > 0) ? exprs : new List<string[]>(FallbackExprs);
        foreach (var pair in useExprs) exprItems.Add(pair);
        addSub("表情", exprItems.ToArray());
        // ⭐ 弹幕：两种（主人 2026-10-25 要求区分）
        //    + 弹幕聊天模式（主人当晚第 6 条：「我输入对话，她就用弹幕回我」）
        // ⭐ 2026-10-26：菜单里**标出当前是哪个**（主人之前不知道
        //   那枚 📺 按钮会盲循环 ⇒ 以为"弹幕自己消失"）。
        /* ⭐⭐⭐ 2026-10-27 主人：「在右键菜单里，**弹幕的二级**添加关闭预设弹幕的功能，
           关闭之后飘的弹幕都是联动弹幕」

           ## 我第一版加错了地方（必须记下来）
             加到了 `index.html` 的 `<div id="menu">` 里 —— 那是**浏览器预览用的兜底菜单**，
             而主人用的是 WebView2 宿主，右键弹的是**这个 WPF 原生菜单**
             ⇒ 我加的那两项主人**根本看不到**（`AreDefaultContextMenusEnabled = false`，
                页面内菜单不会弹）。
           ⇒ 弹幕相关的东西**必须加在这个 addSub("弹幕", …) 里**。

           ## 这个开关跟上面三个是**两个维度**
             上面三个 = 弹幕飘在**哪**（关 / 她身边 / 满屏）
             下面两个 = 弹幕飘**什么**（要不要那些预设的人格台词）
             关掉之后只飘联动：她说的话 / 观众评论 / 她的短评吐槽 / 她的思考。
           ⚠️ 名字前面留空行（空 Header 当分隔）在 WPF 里不好使，
              所以就用两条普通项 + ❗ 标记当前状态。 */
        if (isMain) addSub("弹幕", new string[][]
        {
            new string[] { "全屏弹幕（铺满整个屏幕）" + (DanmakuMode == "full" ? " ✔" : ""), "danmaku-full" },
            new string[] { "局域弹幕（只在她身边）" + (DanmakuMode == "local" ? " ✔" : ""), "danmaku-local" },
            new string[] { "关掉弹幕" + (DanmakuMode == "off" ? " ✔" : ""), "danmaku-off" },
            /* ⭐ 2026-10-27：预设弹幕开关（主人要的）。
               ✔ 标在**当前生效的那一个**上（跟上面三态同一个写法）。 */
            new string[] { "关闭预设弹幕（只飘联动）" + (PresetDanmakuOff ? " ✔" : ""), "danmaku-preset-off" },
            new string[] { "恢复预设弹幕" + (PresetDanmakuOff ? "" : " ✔"), "danmaku-preset-on" },
        });
        /* ⭐ 2026-11-07 主人要的「字幕出现方式」——
         *   不拽术语，菜单直接写效果名。 */
        if (isMain) addSub("弹幕出现方式", new string[][]
        {
            new string[] { "飘过（从右往左）" + (DanmakuForm == "scroll" ? " ✔" : ""), "danmaku-form-scroll" },
            new string[] { "突然出现（原地冒出来）" + (DanmakuForm == "pop" ? " ✔" : ""), "danmaku-form-pop" },
            new string[] { "停一下（顶部/底部）" + (DanmakuForm == "fixed" ? " ✔" : ""), "danmaku-form-fixed" },
            new string[] { "混合（自动搭配）" + (DanmakuForm == "mix" ? " ✔" : ""), "danmaku-form-mix" },
        });
        /* ⭐⭐ 字幕模式 · 二级（2026-10-26 主人：「现在是默认模式，直播间模式，
         *   主人原话：「我要的是自动开启跟关闭……把识别到的内容联网搜索，攻略不就出来了�?
         *   �?不在这里放搜索框，只放开关；攻略�?gameHub 自动生成�?*/
        /* ⭐⭐ 字幕模式 · 二级（2026-10-26 主人：「现在是默认模式，直播间模式，
         *   这两个要有按钮，右键有个字幕模式，它二级菜单要有普通模式跟直播间模式」）
         *
         * ⚠️ 跟上面那个「弹幕」是**两个维度**，别混：
         *    弹幕     = 飘在哪（关 / 她身边 / 满屏）
         *    字幕模式 = 弹幕飘**什么文字**
         *      普通模式   = 她自己那套（对主人说的话）
         *      直播间模式 = 给观众看的那套（**没有一个"主人"**）
         */
        /* ⭐ 2026-11-11：右键不再放「字幕模式」二级 —— 面板里已经有，
           同一个功能两个入口。 */
        // ⭐ 人格：二级，4 个档案直选（主人 2026-10-25 要求）
        if (isMain) addSub("人格", new string[][]
        {
            new string[] { "INFP · 治愈小鱼（温柔）", "persona-infp" },
            new string[] { "ENTP · 毒舌本鱼（嘴毒）", "persona-entp" },
            new string[] { "ESFP · 元气小鱼（活泼）", "persona-esfp" },
            new string[] { "ISTJ · 维修工小鱼（认真）", "persona-istj" },
            new string[] { "ESTJ · 法官小鱼（认真）", "persona-estj" },
            new string[] { "自定义小鱼（名字/口吻由你定）", "persona-custom" },
        });
        /* 🔴 2026-11-09 整改：原生兜底菜单也不放语音/按钮条/小小鱼这些设置型开关。
         *   设置统一在 DSH 面板；右键只留动作 + 选择型二级。 */
        addSep();
        if (isMain) {
            addAct("隐藏", "hide");
            addAct("退出（结束本次陪伴）", "quit");
        }
        addSep();
        // ⭐ 彩蛋（主人 2026-10-25：「日记功能我要的是彩蛋形式，只在右键宠物的时候有
        //    这个选项，插件面板要保持干净」）—— 放最底下、不显眼，像个只有主人知道的小秘密。
        addAct("📔 今天的日记（翻开本子）", "diary");

        /* TrackPopupMenuEx 会阻塞到用户选完/点外面；
         * TPM_RETURNCMD = 返回被点项的 id（不给我们发 WM_COMMAND）�?*/
        IntPtr hOwner = Hwnd;
        if (hOwner == IntPtr.Zero) hOwner = new WindowInteropHelper(Win).Handle;
        try
        {
            /* 桌宠�?WS_EX_NOACTIVATE：右键时系统前台仍是游戏/桌面�?
             * 原生菜单要正常收“点外面”和 Esc，必须先�?owner 成为前台�?
             * 只在菜单这一小段时间�?NOACTIVATE，关掉立刻恢复（不破坏“不抢焦点”）�?*/
            long exBefore = GetEx();
            try
            {
                SetWindowLongPtr(hOwner, GWL_EXSTYLE, new IntPtr(exBefore & ~WS_EX_NOACTIVATE));
                Win.Activate();
                SetForegroundWindow(hOwner);
            }
            catch { }
            POINT cp;
            GetCursorPos(out cp);
            Log("native menu opened items=" + actions.Count);
            int cmd = TrackPopupMenuEx(menu,
                TPM_LEFTALIGN | TPM_TOPALIGN | TPM_RIGHTBUTTON | TPM_RETURNCMD,
                cp.X, cp.Y, hOwner, IntPtr.Zero);
            // 经典收尾：让菜单真正释放鼠标捕获（不然后续点击可能被吞）�?
            PostMessage(hOwner, WM_NULL, IntPtr.Zero, IntPtr.Zero);
            if (cmd > 0 && cmd <= actions.Count)
            {
                string act = actions[cmd - 1];
                Log("native menu picked: id=" + cmd + " act=" + act);
                SendAct(act);
            }
            else
            {
                Log("native menu dismissed (cmd=" + cmd + ")");
            }
        }
        finally
        {
            try { SetWindowLongPtr(hOwner, GWL_EXSTYLE, new IntPtr(GetWindowLongPtr(hOwner, GWL_EXSTYLE).ToInt64() | WS_EX_NOACTIVATE)); } catch { }
            try { DestroyMenu(menu); } catch { }
        }
    }

    /// <summary>把动作回灌给页面 —— 页面里的 doAction() 是唯一实现，不重复写逻辑。</summary>
    static void SendAct(string act)
    {
        try
        {
            // ⭐ 日记是**宿主动作**：要开一个真正的阅读窗（日记本），
            //    页面里没有窗口能力，所以这一条不往页面发，宿主自己办。
            //    主人 2026-10-25：「日记点击打不开，日记要不要弄个简单的阅读页面弄成日记本的形状」
            if (act == "diary") { ToggleDiaryWindow(); return; }
            if (Wv == null || Wv.CoreWebView2 == null) return;
            string js = "window.__petAct && window.__petAct(" + JsString(act) + ");";
            Log("send act: " + act);
            Wv.CoreWebView2.ExecuteScriptAsync(js);
        }
        catch (Exception ex) { Log("SendAct EXC: " + ex.Message); }
    }

    /// <summary>页面动作 → 写 pet-cmd.json，keeper 下一拍（≤10 秒）读它并应用配置。</summary>
    static void WriteCmd(string json)
    {
        try
        {
            var ser = new JavaScriptSerializer();
            var obj = ser.Deserialize<Dictionary<string, object>>(json);
            if (obj == null) { Log("WriteCmd: 空对象"); return; }
            obj["at"] = DateTime.UtcNow.ToString("o");
            string path = CmdFile;   // 双实例：partner 写 pet-cmd-partner.json，不跟主宠抢
            string text = ser.Serialize(obj);
            // 🔴 2026-10-25：DSH 那边（keeper 的 petApplyCmd）同一时刻在**读并删**这个文件，
            //    直接写会撞 "访问被拒绝"（实测连报 5 次）。重试 6 次、每次隔 60ms 基本都能进去。
            bool ok = false;
            string lastErr = "(none)";
            for (int i = 0; i < 2 && !ok; i++)
            {
                try
                {
                    File.WriteAllText(path, text, new UTF8Encoding(false));   // 无 BOM（Node 读）
                    ok = true;
                }
                catch (IOException ex) { lastErr = ex.GetType().Name + " hr=0x" + ex.HResult.ToString("X8"); System.Threading.Thread.Sleep(60); }
                catch (UnauthorizedAccessException ex) { lastErr = ex.GetType().Name + " hr=0x" + ex.HResult.ToString("X8"); System.Threading.Thread.Sleep(60); }
                catch (Exception ex) { lastErr = ex.GetType().Name + " hr=0x" + ex.HResult.ToString("X8"); System.Threading.Thread.Sleep(60); }
            }
            if (ok) { Log("WriteCmd ok -> " + text); WriteCmdFailed = false; }
            else
            {
                /* 🔴 2026-10-26：这条路对 PetHost 是**死的**（实测 UnauthorizedAccessException
                 *   hr=0x80070005 —— 它对家目录没有写权限）。
                 *   而页面的**主路**是 HTTP（POST /pet/cmd，实测有效）⇒
                 *   这里的失败不影响功能，只是**别把日志刷满**。
                 *   ⇒ 第一次失败把真实原因记下来，之后就安静（只第一次报）。 */
                if (!WriteCmdFailed)
                {
                    WriteCmdFailed = true;
                    Log("WriteCmd 走不通（真实原因：" + lastErr + "）⇒ 指令改走页面 HTTP（cmdWrite），此处不再重试");
                }
            }
        }
        catch (Exception ex) { Log("WriteCmd EXC: " + ex.Message); }
    }

    /// <summary>把状态文件推给页面（页面 stateRead() 用）。
    /// 🔴 2026-10-24：主人要的是「看见她在干嘛」。原来 2 秒推一次 + activity 被 keeper
    /// 覆盖 ⇒ 她说的话根本到不了页面。现在两个补丁：
    ///   ① 页面可以调 window.__petSay() 主动要最新一句（立刻回，不等 2 秒拍）
    ///   ② 主循环 500ms 看一次状态文件里 activity 变没变，变了立刻单独推</summary>
    /// <remarks>
    /// 🔴🔴 2026-10-25 重大修复（主人：「日记点击打不开」「对话功能你还是没加上去」）：
    ///    原来这里注入的是
    ///        window.chrome.webview.postMessage('state:' + json);
    ///    但 `window.chrome.webview.postMessage` 是**页面 → 宿主**方向的 API！
    ///    宿主自己执行它，等于把消息发给自己：WebMessageReceived 收到 'state:...'，
    ///    所有前缀分支都不匹配 ⇒ 被静默丢弃。**页面永远收不到状态。**
    ///    连锁后果（一个根因炸掉一串功能，之前一直没抓到真因）：
    ///      · 页面 pushedState = null ⇒ apiBase() = '' ⇒ fetch('/pet/diary') 打到
    ///        页面自己的 origin 上，404 ⇒ 右键「她的日记」只弹一句"日记本打不开"
    ///      · 聊天框也靠 apiBase() 找后端 ⇒ 对话根本没连上会话
    ///      · sprite_dir / persona 等凡是走 stateRead() 的都拿不到
    ///    ✅ 正确方向：宿主 → 页面 必须用 **ExecuteScriptAsync 直接调用页面里的函数**
    ///       （PushActivity 一直是对的，所以日志里 activity 正常 —— 这个对比就是破案线索）。
    /// </remarks>
    static void PushState()
    {
        try
        {
            if (Wv == null || Wv.CoreWebView2 == null) return;
            if (!File.Exists(StateFile)) return;
            string txt = ReadSharedText(StateFile).TrimStart('\uFEFF');
            /* 🔴 2026-11-15 局域/全屏来回翻根治：状态文件可能被热重载泄漏的旧实例
               写入旧 cfg（实测 danmakuMode 每 2 秒 local/full 交替，而 /state 与
               config.json 稳定 local）。⇒ 推给页面前，把「设置类」字段用
               config.json（/state 同源权威）覆盖一遍 —— 旧实例怎么写都毒不到页面。 */
            try
            {
                var ser = new JavaScriptSerializer();
                var j = ser.Deserialize<Dictionary<string, object>>(txt);
                if (j != null)
                {
                    OverrideStateField(j, "danmakuMode", DanmakuModeFromState());
                    OverrideStateField(j, "danmakuForm", DanmakuFormFromState());
                    bool? po = PresetDanmakuOffFromState();
                    if (po.HasValue) j["danmakuPresetOff"] = po.Value;
                    OverrideStateField(j, "subtitleMode", SubtitleModeFromState());
                    string dens = Convert.ToString(CfgValue("petDanmakuDensity") ?? "");
                    if (dens == "low" || dens == "normal" || dens == "high" || dens == "shield") j["danmakuDensity"] = dens;
                    txt = ser.Serialize(j);
                }
            }
            catch { }
            // 交给页面自己去解析：window.__petOnState(jsonText)。
            // 用 JsString 转义成 JS 字符串字面量，页面 JSON.parse —— 跟 PushActivity 同一套路。
            Wv.CoreWebView2.ExecuteScriptAsync("window.__petOnState && window.__petOnState(" + JsString(txt) + ");");
        }
        catch { }
    }

    /// <summary>权威值非空才覆盖（读不到就保留状态文件原值）。</summary>
    static void OverrideStateField(Dictionary<string, object> j, string key, string val)
    {
        if (!string.IsNullOrEmpty(val)) j[key] = val;
    }

    /// <summary>只把 activity 推给页面（便宜、够快，500ms 一次也不心疼）。</summary>
    static void PushActivity()
    {
        try
        {
            if (Wv == null || Wv.CoreWebView2 == null) return;
            if (!File.Exists(StateFile)) return;
            string txt = ReadSharedText(StateFile).TrimStart('\uFEFF');
            var ser = new JavaScriptSerializer();
            var j = ser.Deserialize<Dictionary<string, object>>(txt);
            if (j == null) return;
            string act = j.ContainsKey("activity") && j["activity"] is string ? (string)j["activity"] : "";
            double at = j.ContainsKey("activityAt") && j["activityAt"] != null ? Convert.ToDouble(j["activityAt"]) : 0;
            string src = j.ContainsKey("activitySrc") && j["activitySrc"] is string ? (string)j["activitySrc"] : "";
            if (act == LastActivity && at == LastActivityAt && src == LastActivitySrc) return;   // 没变就不推
            LastActivity = act; LastActivityAt = at; LastActivitySrc = src;
            string js = "window.__petOnActivity && window.__petOnActivity(" + JsString(act) + "," + at.ToString("F0") + "," + JsString(src) + ");";
            Wv.CoreWebView2.ExecuteScriptAsync(js);
            if (act.Length > 0) Log("activity -> " + act);
        }
        catch { }
    }
    static string LastActivity = null;
    static double LastActivityAt = -1;
    static string LastActivitySrc = null;

    static string JsString(string s)
    {
        var sb = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '"') sb.Append("\\\"");
            else if (c == '\\') sb.Append("\\\\");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.Append("\"").ToString();
    }

    // ── 排障通道的安全阀 ──────────────────────────────────────────────────
    // 🔴🔴 2026-10-25 真实事故（这次是我自己造成的）：
    //    pet-test.txt 里留了一段测试 JS，内容是
    //      fetch('/pet/chat', {text:'接手验证：桌宠对话链路'})
    //    PollOnce 每 500ms 跑一次、读到文件就执行。原来的删除方式是
    //      File.ReadAllText → File.Delete
    //    两个**独立**步骤。只要 Delete 失败一次（antivirus 短暂锁、另一进程也在读、
    //    或者上一次执行的 JS 自己又写了回来），下一拍就会再读到同一个文件、再执行一遍。
    //    实测后果：**每 2 秒往会话里塞一条**，堆了 149 条同一句话在 next-turn，
    //    每轮上下文被刷满。
    //
    //    正确做法（本段）：**先原子重命名再读**。
    //      File.Move(src → src.running) 是原子操作，成功就意味着"我拿到了这个文件"，
    //      别人（包括下一拍的我）再也读不到它。失败就跳过这一拍，绝不清读。
    //    再加两道保险：① 一分钟最多执行 3 条排障脚本 ② 同一条内容连续出现直接丢弃。
    static string LastTestCmd = null;
    /// <summary>写 pet-cmd.json 失败过一次（对 PetHost 是死路）⇒ 之后别再刷日志。</summary>
    static bool WriteCmdFailed = false;
    /// <summary>排障文件读不走时记下它（只报一次，别刷日志）。</summary>
    static string StuckTestFileLogged = null;
    static int LastTestMinute = -1;
    static int TestRunsThisMinute = 0;
    static long LastClaimFailLogTicks = 0;
    const int TEST_MAX_PER_MINUTE = 3;

    static int TestMinuteOf(DateTime t) { return t.Hour * 60 + t.Minute; }

    static void RefreshSpriteDirFromState()
    {
        try
        {
            if (!File.Exists(StateFile)) return;
            string txt = ReadSharedText(StateFile).TrimStart('\uFEFF');
            Dictionary<string, object> j;
            try { j = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(txt); }
            catch { return; }
            if (j == null || !j.ContainsKey("sprite_dir") || !(j["sprite_dir"] is string)) return;
            string sd = (string)j["sprite_dir"];
            /* 换形象后必须跟着换目录：否则宿主还去旧皮肤目录找 sfx-pop.wav，点击静音。 */
            if (!String.IsNullOrEmpty(sd) && !String.Equals(SpriteDir, sd, StringComparison.OrdinalIgnoreCase))
            {
                SpriteDir = sd;
                Log("sprite_dir=" + sd);
            }
        }
        catch { }
    }

    static void PollOnce()
    {
        RefreshSpriteDirFromState();
        PushState();
        PushActivity();   // 她的"所思所想"：500ms 粒度紧跟，不等 2 秒那一拍
        try { EnsureWindowSize(); PinTopmost("poll"); KeepAboveTaskbar(); } catch { }
        /* ⭐ 2026-11-07：出现方式变了立刻推给全屏页（2 秒内生效，不等 5 秒轮询）。 */
        PushDanmakuFormIfChanged();
        /* ⭐ 2026-11-23：屏幕适配 —— 工作区/DPI 变了也每 2 秒自愈一次。 */
        PushDanmakuScreen();
        /* ⭐ 2026-11-12：启动弹幕计划变了立刻推给全屏页。 */
        PushDanmakuLaunchIfChanged();
        // 🔴 排障通道（2026-10-25）：往家目录写 pet-test.txt，宿主读到就把内容当 JS 执行一次并删掉。
        //    为什么需要：这台机器上 SetCursorPos 模拟鼠标不可靠（读回坐标能跑到屏幕外），
        //    所以要验证「点菜单 → 动作 → 效果」只能从宿主侧驱动。只在本地，不外发任何东西。
        //    ⭐ 2026-10-25 追加：如果文件内容是 `act:<动作名>`，就当成"点了那一项右键菜单"，
        //      走和真人点菜单**完全相同**的 SendAct() 路径 —— 这样「她的日记」这种
        //      **宿主侧原生动作**（不开页面窗、宿主自己开日记本）也能被实测，
        //      而不是只能靠手点。理由：日记窗一直没人验证过它到底能不能开。
        //    ⚠️ 安全阀见上面 TEST_MAX_PER_MINUTE 那段注释（曾经每 2 秒重发、堆了 149 条）。
        try
        {
            string testFile = Path.Combine(Home, "pet-test.txt");
            if (File.Exists(testFile))
            {
                // 🔴 2026-10-26：上次读不走（改名/删除都被拒）⇒ 这次先比内容。
                //   内容没变就**直接跳过**（不读、不刷日志）；变了才当新指令。
                //   这条把"每 500ms 刷一条防重放"彻底消掉。
                if (StuckTestFileLogged != null)
                {
                    string peek = "";
                    try
                    {
                        using (var pfs = new FileStream(testFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                        using (var psr = new StreamReader(pfs, Encoding.UTF8, true))
                            peek = psr.ReadToEnd().Trim();
                    }
                    catch { }
                    if (peek == LastTestCmd) return;   // 同一个内容 ⇒ 已经处理过，静默跳过
                }
                // ① 认领：用 **独占文件句柄**，不用 File.Move。
                //
                // 🔴🔴 2026-10-25 实测结论（这条比事故本身更值得记）：
                //    File.Move 在这个环境里**恒定失败**：
                //      claim failed (UnauthorizedAccessException hr=0x80070005) 对路径的访问被拒绝
                //    但同一个文件：
                //      · 宿主能看见（File.Exists=true，长度读得到）
                //      · PowerShell / Node 里 renameSync 都成功
                //      · ACL 跟宿主能正常读写的 pet-window-state.json 完全一样
                //      · 只有一个 PetHost 实例、没有 .running 残留
                //    ⇒ rename 需要的是**目录的删除/改名权限**，而宿主从 DSH 那儿继承的令牌
                //      在这一项上被拒（同一用户、同一会话，但令牌权限集不同）。
                //    结论：**不要用 rename 做认领**，它在这里根本走不通。
                //
                // ✅ 现在的做法：FileShare.None 独占打开 → 读内容 → 立刻删除。
                //    · 独占打开是**文件级**操作，只要对文件本身有读权限就行（宿主有）
                //    · FileShare.None 天然互斥：第二个打开者会直接 IOException，
                //      所以同一个文件不可能被两拍同时读（这正是当初 149 条重复的根因）
                //    · 删不掉也不重读：内容已经在手里，这一拍一定只执行一次
                string js = null;
                bool claimed = false;
                try
                {
                    using (var fs2 = new FileStream(testFile, FileMode.Open, FileAccess.Read, FileShare.None))
                    using (var sr2 = new StreamReader(fs2, Encoding.UTF8, true))
                    {
                        js = sr2.ReadToEnd().Trim();
                    }
                    claimed = true;   // 拿到了独占句柄并读完 ⇒ 这一条归我
                }
                catch (Exception exm)
                {
                    // 别人正拿着它 ⇒ 下一拍再试。这是正常竞争，不是错误。
                    if (DateTime.UtcNow.Ticks - LastClaimFailLogTicks > TimeSpan.TicksPerSecond * 30)
                    {
                        LastClaimFailLogTicks = DateTime.UtcNow.Ticks;
                        int hr = 0;
                        try { hr = System.Runtime.InteropServices.Marshal.GetHRForException(exm); } catch { }
                        Log("test channel: 独占打开失败（" + exm.GetType().Name + " hr=0x" + hr.ToString("X8") + "): " + exm.Message + " ⇒ 下一拍再试");
                    }
                }
                if (!claimed) return;
                /* 🔴🔴 2026-10-26：原来这里"删掉它" —— 但 **PetHost 对家目录没有删除权限**
                 *   ⇒ 文件永远删不掉 ⇒ 每一拍（500ms）都读到同一个文件、又因为
                 *   「防重放」丢弃 ⇒ trace 里刷了 1451 条「与上一条完全相同 ⇒ 丢弃」。
                 *   ⇒ 现在改成**改名**认领（pet-test.txt ⇒ pet-test.txt.done）。
                 *   ⚠️ 改名也可能被拒（家目录权限）⇒ 那就**记住这个文件**，
                 *      下一拍直接跳过（不再读、不再刷日志），只等主人改内容。
                 *      否则 trace 会被这些噪音淹掉，真正的报错反而看不见。 */
                try { File.Move(testFile, testFile + ".done"); }
                catch (Exception exm2)
                {
                    // 拿不到删除/改名权 ⇒ 记下来，只报一次
                    if (StuckTestFileLogged != testFile)
                    {
                        StuckTestFileLogged = testFile;
                        Log("test channel: 排障文件拿不走（" + exm2.GetType().Name
                            + " hr=0x" + exm2.HResult.ToString("X8") + "）⇒ 以后只等它变内容，不再每拍重读");
                    }
                    // ⚠️ 注意：这里**不 return** —— 下一段还会读它、比对内容，
                    //    内容变了照样能执行（只是不再�?拿不�?的日志）�?
                }

                if (js.Length > 0)
                {
                    // ② 限流：一分钟最多 3 条，防"某个脚本自己又写回来"变成死循环
                    int minute = TestMinuteOf(DateTime.Now);
                    if (minute != LastTestMinute) { LastTestMinute = minute; TestRunsThisMinute = 0; }
                    if (TestRunsThisMinute >= TEST_MAX_PER_MINUTE)
                    {
                        Log("test channel: 本分钟已执行 " + TestRunsThisMinute + " 条，超出上限 " + TEST_MAX_PER_MINUTE + " ⇒ 丢弃这条（防死循环）");
                        return;
                    }
                    // ③ 同一条内容连续出现 ⇒ 丢弃（真正的排障脚本不会重复灌同一句）
                    if (js == LastTestCmd)
                    {
                        Log("test channel: 与上一条完全相同 ⇒ 丢弃（防重放）");
                        return;
                    }
                    LastTestCmd = js;
                    StuckTestFileLogged = null;   // 拿到新内容了 ⇒ 恢复正常
                    TestRunsThisMinute++;

                    if (js.StartsWith("act:", StringComparison.Ordinal))
                    {
                        string act = js.Substring(4).Trim();
                        Log("test act: " + act);
                        try { SendAct(act); Log("test act dispatched: " + act); }
                        catch (Exception ea) { Log("test act EXC: " + ea.Message); }
                    }
                    else if (js.StartsWith("js:", StringComparison.Ordinal))
                    {
                        // 在**主窗口**里跑一段 JS 并回读结果（排障用）。
                        // 为什么单独加这个前缀：原来的默认分支也执行 JS，但它会把
                        // **整段脚本**（可能好几千字）塞进日志，而且和 `pixels:` 那些
                        // 自报通道混在一起。`js:` 是给自动探针用的显式口子：
                        // 只记前 100 字，结果单独一行 "js result:"，好抓。
                        string code = js.Substring("js:".Length);
                        if (Wv != null && Wv.CoreWebView2 != null)
                        {
                            Log("js: " + (code.Length > 100 ? code.Substring(0, 100) + "…" : code));
                            Wv.CoreWebView2.ExecuteScriptAsync(code).ContinueWith(tj =>
                            {
                                try { Log("js result: " + (tj.IsFaulted ? "FAULT " + tj.Exception.GetBaseException().Message : tj.Result)); } catch { }
                            });
                        }
                        else Log("js: 主窗口还没好（Wv=null）");
                    }
                    else if (js.StartsWith("reload:", StringComparison.Ordinal) || js == "reload")
                    {
                        // ⭐ 2026-10-25：写 `reload` 就让页面重新加载。
                        //   为什么需要：改页面（pet.js/pet.css/index.html）之后，
                        //   要验证就必须让 WebView2 重新取一遍 —— 否则内存里跑的还是旧脚本。
                        //   以前只能"杀掉宿主 → 等 keeper 拉起"，那一圈要 10 秒还容易撞
                        //   singleton 锁；现在一条指令 2 秒就换新。
                        Log("reload: 页面重载（测试通道）");
                        try
                        {
                            if (Wv != null && Wv.CoreWebView2 != null)
                            {
                                Wv.CoreWebView2.Reload();
                                Log("reload dispatched");
                            }
                            else Log("reload: 主窗口还没好（Wv=null）");
                            // ⚠️ 2026-10-26：全屏弹幕窗也要一起重载！
                            //   以前只重载主窗口 ⇒ 改了 danmaku.html 后，
                            //   全屏弹幕页跑的**还是旧代码** ⇒ 验证的是假象
                            //   （我为此白查了一�?修复没生�?）�?
                            try
                            {
                                if (DanmakuWv != null && DanmakuWv.CoreWebView2 != null)
                                {
                                    DanmakuWv.CoreWebView2.Reload();
                                    Log("reload dispatched (danmaku)");
                                }
                            }
                            catch { }
                        }
                        catch (Exception er) { Log("reload EXC: " + er.Message); }
                    }
                    else if (js.StartsWith("dmjs:", StringComparison.Ordinal))
                    {
                        // 在**全屏弹幕页**里跑一段 JS 并回读结果（排障用）。
                        // 为什么需要：全屏弹幕窗是另一个 WebView，主窗口的排障通道够不着它；
                        // "字飘出来了"不等于"用的是主人选的那种形态"，得能读回来才算数。
                        string code = js.Substring("dmjs:".Length);
                        if (DanmakuWv != null && DanmakuWv.CoreWebView2 != null)
                        {
                            Log("danmaku test js: " + (code.Length > 100 ? code.Substring(0, 100) + "…" : code));
                            DanmakuWv.CoreWebView2.ExecuteScriptAsync(code).ContinueWith(td =>
                            {
                                try { Log("danmaku test result: " + (td.IsFaulted ? "FAULT " + td.Exception.GetBaseException().Message : td.Result)); } catch { }
                            });
                        }
                        else Log("danmaku test js: 全屏弹幕窗没开（DanmakuWv=null）");
                    }
                    else if (js.StartsWith("diaryjs:", StringComparison.Ordinal))
                    {
                        // 在**日记窗**里跑一段 JS 并回读结果（排障用）。
                        // 为什么需要：日记窗是宿主自己开的，主窗口的排障通道够不着它；
                        // "窗开了 + 页面加载了"还不等于"主人真的看见字了"，
                        // 得能把日记页的 DOM 读回来才算数。
                        string code = js.Substring("diaryjs:".Length);
                        if (DiaryWv != null && DiaryWv.CoreWebView2 != null)
                        {
                            Log("diary test js: " + (code.Length > 100 ? code.Substring(0, 100) + "…" : code));
                            DiaryWv.CoreWebView2.ExecuteScriptAsync(code).ContinueWith(td =>
                            {
                                try { Log("diary test result: " + (td.IsFaulted ? "FAULT " + td.Exception.GetBaseException().Message : td.Result)); } catch { }
                            });
                        }
                        else Log("diary test js: 日记窗没开（DiaryWv=null）");
                    }
                    else if (Wv != null && Wv.CoreWebView2 != null)
                    {
                        Log("test exec: " + (js.Length > 120 ? js.Substring(0, 120) + "…" : js));
                        Wv.CoreWebView2.ExecuteScriptAsync(js).ContinueWith(tt =>
                        {
                            try { Log("test result: " + (tt.IsFaulted ? "FAULT " + tt.Exception.GetBaseException().Message : tt.Result)); } catch { }
                        });
                    }
                }
            }
        }
        catch (Exception ext) { Log("test channel EXC: " + ext.Message); }
        try
        {
            DiagN++;
            if (DiagEnabled && DiagN % 5 == 0 && Wv != null && Wv.CoreWebView2 != null)
            {
                // 一次拿全「比例/坐标/可见性」证据：主人抓的问题都靠它判
                var dt = Wv.CoreWebView2.ExecuteScriptAsync(
                    "(function(){function R(id){var e=document.getElementById(id);if(!e)return null;" +
                    "var r=e.getBoundingClientRect();var s=getComputedStyle(e);" +
                    "return {x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),disp:s.display,op:s.opacity};}" +
                    "var cv=document.getElementById('gl');" +
                    "return JSON.stringify({vw:innerWidth,vh:innerHeight,cv:cv?(cv.width+'x'+cv.height):null," +
                    "bg:getComputedStyle(document.body).backgroundColor,gl:R('gl'),pet:R('pet'),tb:R('toolbar')," +
                    // ⭐ 气泡几何（主人 2026-10-25 抓的「文本框显示不完全」）：
                    //    clipped=true 就说明气泡超出了窗口上边 —— 一眼能看出有没有再被裁
                    "bubble:(function(){var e=document.getElementById('pet-bubble');if(!e)return null;" +
                    "var r=e.getBoundingClientRect();var s=getComputedStyle(e);" +
                    "return {x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)," +
                    "disp:s.display,clipped:(r.top<0),bottomEdge:Math.round(r.bottom)};})()," +
                    // ⭐ 嘴型/字幕同步（主人 2026-10-26：「嘴型对不上」）——
                    //    把"字幕打到第几个字"和"嘴张多大"一起报出来。
                    //    判据：chars 在涨时 mouth 应该在变；打完后 mouth 应回落到 0。
                    //    ⚠️ 只报其中一个什么都说明不了，必须成对。
                    "mouth:(window.__petMouthProbe?window.__petMouthProbe():null)," +
                    "last:window.__lastMouse||null});})()");
                dt.ContinueWith(t2 => { Log("diag: " + (t2.IsFaulted ? "FAULT" : t2.Result)); });
                // 顺带让页面刷新一次命中矩形（页面把"她"的 alpha 包围盒 + UI 矩形报回来）
                Wv.CoreWebView2.ExecuteScriptAsync("window.__petReportRects && window.__petReportRects();");
                // 🔴 2026-10-25 加：读 canvas **真实像素**，确认引擎真的画了东西。
                //    ⚠️ 不能在任意时刻 readPixels —— WebGL 默认 preserveDrawingBuffer=false，
                //    帧提交后缓冲就清空，事后读必然全是 0（我因此误判过一次"她没画出来"）。
                //    页面里的 window.__petPixels() 排进 rAF，紧跟 render() 之后读，才是真的。
                Wv.CoreWebView2.ExecuteScriptAsync(
                    "(window.__petPixels?window.__petPixels().then(function(v){window.chrome.webview.postMessage('pixels:'+JSON.stringify(v))}):0)")
                    .ContinueWith(t4 => { try { if (t4.IsFaulted) Log("pixels 脚本失败"); } catch { } });
            }
        }
        catch { }
        // 状态文件过期不再自杀——宿主/面板重启期间状态会断供
        if (!File.Exists(StateFile)) return;
        var fi = new FileInfo(StateFile);
        if ((DateTime.UtcNow - fi.LastWriteTimeUtc).TotalSeconds > 600)
        {
            if (!StaleLogged) { StaleLogged = true; Log("state stale (>10min) -> 留守，不退出"); }
            return;
        }
        StaleLogged = false;
        string txt = ReadSharedText(StateFile).TrimStart('\uFEFF');
        Dictionary<string, object> j;
        try { j = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(txt); }
        catch { return; }
        if (j == null) return;
        bool on = true;
        if (j.ContainsKey("on") && j["on"] is bool) on = (bool)j["on"];
        if (!on) { Log("state on=false -> exit"); Win.Close(); return; }
    }
}

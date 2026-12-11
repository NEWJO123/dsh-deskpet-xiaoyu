// tools/pet-host/PetPerformer.cs —— 小小鱼的「真演奏模式」
// ============================================================================
// 用途：agent-desktop 的 press 一次只能按一个键，弹不了和弦。
// 这里用 SendInput/keybd_event 直接按 keydown/keyup，支持同时按下多个键，
// 误差 ~1-5ms（timeBeginPeriod(1)）。只由主人主动点「弹钢琴」时启动。
// 谱面 JSON：
//   { "bpm": 100, "notes": [ { "keys": ["a","s"], "beat": 0, "beats": 1 } ] }
// 也接受 at/dur（秒）直接给时间。
// ============================================================================
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;

public static class PetPerformer
{
    [DllImport("user32.dll")]
    static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("winmm.dll")]
    static extern uint timeBeginPeriod(uint uPeriod);
    [DllImport("winmm.dll")]
    static extern uint timeEndPeriod(uint uPeriod);
    [DllImport("user32.dll")]
    static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    [StructLayout(LayoutKind.Sequential)]
    struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

    const uint KEYUP = 0x0002;
    /// <summary>和弦内每个键之间错开的毫秒数（实测 0ms 会丢键，5–8ms 听感仍是和弦）。</summary>
    const int StaggerMs = 6;

    sealed class Note
    {
        public double AtMs;
        public double DurMs;
        public List<byte> Keys = new List<byte>();
        public int Velocity;
    }

    static readonly object Gate = new object();
    static Thread Worker = null;
    static volatile bool Stopping = false;
    static string LastError = "";
    static int LastNoteCount = 0;

    public static int IdleMs()
    {
        try
        {
            var li = new LASTINPUTINFO();
            li.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
            if (GetLastInputInfo(ref li))
                return unchecked(Environment.TickCount - (int)li.dwTime);
        }
        catch { }
        return 999999;
    }

    public static string Start(string json)
    {
        try
        {
            List<Note> notes = Parse(json);
            if (notes.Count == 0) return "{\"ok\":false,\"error\":\"谱面没有音符\"}";
            Stop();
            lock (Gate) { Stopping = false; LastError = ""; LastNoteCount = notes.Count; }
            Worker = new Thread(() => Play(notes));
            Worker.IsBackground = true;
            Worker.Start();
            return "{\"ok\":true,\"notes\":" + notes.Count + "}";
        }
        catch (Exception ex)
        {
            LastError = ex.Message;
            return "{\"ok\":false,\"error\":" + JsonStr(ex.Message) + "}";
        }
    }

    public static string StopAndReport()
    {
        Stop();
        return "{\"ok\":true,\"stopped\":true}";
    }

    public static string Status()
    {
        bool running = Worker != null && Worker.IsAlive;
        return "{\"ok\":true,\"running\":" + (running ? "true" : "false")
            + ",\"notes\":" + LastNoteCount + ",\"error\":" + JsonStr(LastError) + "}";
    }

    static void Stop()
    {
        try
        {
            lock (Gate) { Stopping = true; }
            Thread t = Worker;
            if (t != null && t.IsAlive) t.Join(1500);
        }
        catch { }
    }

    static void Play(List<Note> notes)
    {
        var held = new HashSet<byte>();
        timeBeginPeriod(1);
        try
        {
            Trace("play start notes=" + notes.Count);
            notes.Sort((a, b) => a.AtMs.CompareTo(b.AtMs));
            var sw = Stopwatch.StartNew();
            double last = 0;
            foreach (Note n in notes)
            {
                if (Stopping) break;
                double wait = n.AtMs - sw.Elapsed.TotalMilliseconds;
                if (wait > 0) SleepUntil(sw, n.AtMs);
                foreach (byte vk in n.Keys)
                {
                    keybd_event(vk, 0, 0, UIntPtr.Zero);
                    held.Add(vk);
                    /* 🔴 2026-11-09 真机：三个键在同一微秒里连续 down，记事本只收到两个
                     *   （"as" 而不是 "asd"）。按键之间错开几毫秒就全到了，
                     *   而 5–8ms 的错开在钢琴上仍然听成一个和弦。 */
                    if (n.Keys.Count > 1) Thread.Sleep(StaggerMs);
                }
                Trace("down at " + sw.Elapsed.TotalMilliseconds.ToString("F1") + " keys=" + n.Keys.Count);
                double end = n.AtMs + Math.Max(20, n.DurMs);
                SleepUntil(sw, end);
                for (int k = n.Keys.Count - 1; k >= 0; k--)
                {
                    byte vk = n.Keys[k];
                    keybd_event(vk, 0, KEYUP, UIntPtr.Zero);
                    held.Remove(vk);
                    if (n.Keys.Count > 1) Thread.Sleep(StaggerMs);
                }
                Trace("up at " + sw.Elapsed.TotalMilliseconds.ToString("F1"));
                last = end;
            }
            if (last > 0) Thread.Sleep(10);
        }
        catch (Exception ex) { LastError = ex.Message; Trace("EXC " + ex.Message); }
        finally
        {
            foreach (byte vk in held) { try { keybd_event(vk, 0, KEYUP, UIntPtr.Zero); } catch { } }
            timeEndPeriod(1);
            Trace("play end");
        }
    }

    /// <summary>诊断：写到 exe 同目录 performer.log（只在排障时看，正常为空）。</summary>
    static void Trace(string msg)
    {
        try
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory;
            string p = System.IO.Path.Combine(dir, "performer.log");
            System.IO.File.AppendAllText(p, "[" + DateTime.Now.ToString("HH:mm:ss.fff") + "] " + msg + "\r\n");
        }
        catch { }
    }

    static void SleepUntil(Stopwatch sw, double ms)
    {
        for (;;)
        {
            if (Stopping) return;
            double left = ms - sw.Elapsed.TotalMilliseconds;
            if (left <= 0) return;
            if (left > 4) Thread.Sleep(1); else Thread.SpinWait(100);
        }
    }

    static List<Note> Parse(string json)
    {
        var ser = new JavaScriptSerializer();
        var root = ser.Deserialize<Dictionary<string, object>>(json ?? "{}");
        double bpm = 100;
        object b;
        if (root.TryGetValue("bpm", out b) && b != null) bpm = Convert.ToDouble(b);
        if (bpm < 20) bpm = 20; if (bpm > 300) bpm = 300;
        var notes = new List<Note>();
        object arrObj;
        if (!root.TryGetValue("notes", out arrObj) || arrObj == null) return notes;
        var arr = arrObj as System.Collections.IEnumerable;
        if (arr == null) return notes;
        foreach (object item in arr)
        {
            var d = item as Dictionary<string, object>;
            if (d == null) continue;
            var n = new Note();
            double beat = 0, beats = 0.5;
            object v;
            if (d.TryGetValue("beat", out v) && v != null) beat = Convert.ToDouble(v);
            if (d.TryGetValue("beats", out v) && v != null) beats = Convert.ToDouble(v);
            else if (d.TryGetValue("dur", out v) && v != null) beats = Convert.ToDouble(v) * bpm / 60.0;
            if (d.TryGetValue("at", out v) && v != null) n.AtMs = Convert.ToDouble(v) * 1000.0;
            else n.AtMs = beat * (60.0 / bpm) * 1000.0;
            n.DurMs = beats * (60.0 / bpm) * 1000.0;
            if (d.TryGetValue("velocity", out v) && v != null) n.Velocity = (int)(Convert.ToDouble(v) * 127);
            object keysObj;
            var keysEnum = d.TryGetValue("keys", out keysObj) ? keysObj as System.Collections.IEnumerable : null;
            if (keysEnum != null && !(keysObj is string))
            {
                foreach (object k in keysEnum) AddKey(n, Convert.ToString(k));
            }
            else if (d.TryGetValue("key", out keysObj) && keysObj != null) AddKey(n, Convert.ToString(keysObj));
            if (n.Keys.Count > 0) notes.Add(n);
        }
        return notes;
    }

    static void AddKey(Note n, string name)
    {
        byte vk = VkOf(name);
        if (vk != 0) n.Keys.Add(vk);
    }

    static byte VkOf(string name)
    {
        string s = (name ?? "").Trim().ToLowerInvariant();
        if (s.Length == 1)
        {
            char c = s[0];
            if (c >= 'a' && c <= 'z') return (byte)(0x41 + (c - 'a'));
            if (c >= '0' && c <= '9') return (byte)(0x30 + (c - '0'));
            if (c == ' ') return 0x20;
        }
        switch (s)
        {
            case "space": return 0x20;
            case "return": case "enter": return 0x0D;
            case "shift": return 0x10;
            case "ctrl": case "control": return 0x11;
            case "alt": return 0x12;
            case "tab": return 0x09;
            case "escape": case "esc": return 0x1B;
        }
        return 0;
    }

    static string JsonStr(string s)
    {
        if (s == null) s = "";
        return "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n") + "\"";
    }
}

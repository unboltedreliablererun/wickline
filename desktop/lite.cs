// Wickline Lite: the same app in a small Windows program. Instead of packing a whole browser like the
// full app (Electron), it shows the page in WebView2, the browser engine that is part of Windows.
// One .exe: on its first start it unpacks Node (for the built-in server) and the app into the
// "Wickline-Lite-data" folder next to itself, where its charts and settings are kept too.
//
// Built by .github/workflows/portable.yml with the C# compiler that comes with Windows, so this file
// keeps to C# 5. Test run: Wickline-Lite.exe --smoke result.txt picture.png

using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Wickline Lite")]
[assembly: AssemblyProduct("Wickline Lite")]
[assembly: AssemblyCopyright("Wickline contributors, MIT License")]

static class Program
{
    public const string Name = "Wickline Lite";
    public static string[] Smoke; // { result file, picture file } on a test run

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int process);

    [STAThread]
    static int Main(string[] args)
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } // sharp text on every monitor
        if (args.Length == 3 && args[0] == "--smoke") Smoke = new[] { args[1], args[2] };
        Files.Init();
        AppDomain.CurrentDomain.AssemblyResolve += Files.Resolve;
        // One copy per data folder: a second one would get another address, and with it empty settings.
        bool first;
        var name = "Local\\WicklineLite-" + Files.Data.ToLowerInvariant().Aggregate(17L, (h, c) => h * 31 + c).ToString("x");
        using (new Mutex(true, name, out first))
        using (var call = new EventWaitHandle(false, EventResetMode.AutoReset, name + "-show")) // "show yourself": also reaches a copy in the tray, which has no window to find
        {
            if (!first) { try { AllowSetForegroundWindow(-1); } catch { } call.Set(); ShowOther(); return 0; }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var window = new MainWindow();
            var listen = ThreadPool.RegisterWaitForSingleObject(call, (s, late) => { try { window.BeginInvoke((Action)(() => Alert.Front(window))); } catch { } }, null, -1, false);
            Application.Run(window);
            listen.Unregister(null);
        }
        return Environment.ExitCode;
    }

    static void ShowOther()
    {
        var me = Process.GetCurrentProcess();
        foreach (var p in Process.GetProcessesByName(me.ProcessName))
        {
            if (p.Id == me.Id || p.MainWindowHandle == IntPtr.Zero) continue;
            ShowWindow(p.MainWindowHandle, 9); // restore
            SetForegroundWindow(p.MainWindowHandle);
            return;
        }
    }
}

/// <summary>The data folder, and the app's files unpacked into it.</summary>
static class Files
{
    public static string Data, App;

    public static void Init()
    {
        var beside = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Wickline-Lite-data");
        Data = CanWrite(beside) ? beside : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Wickline-Lite");
        Directory.CreateDirectory(Data);
        App = Path.Combine(Data, "app", Version());
    }

    static bool CanWrite(string dir)
    {
        try
        {
            Directory.CreateDirectory(dir);
            var probe = Path.Combine(dir, ".write-test");
            File.WriteAllText(probe, "");
            File.Delete(probe);
            return true;
        }
        catch { return false; }
    }

    /// <summary>The version and the payload's size: a rebuilt .exe never runs an older one's files.</summary>
    static string Version()
    {
        var a = (AssemblyInformationalVersionAttribute)Attribute.GetCustomAttribute(Assembly.GetExecutingAssembly(), typeof(AssemblyInformationalVersionAttribute));
        using (var s = Payload()) return (a == null ? "dev" : a.InformationalVersion) + "-" + s.Length;
    }

    static Stream Payload() { return Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"); }

    /// <summary>Unpacks the app unless this version already is. Only a finished copy gets the final name.</summary>
    public static void Unpack()
    {
        var root = Path.GetDirectoryName(App);
        if (!Directory.Exists(App))
        {
            var partial = App + ".partial";
            if (Directory.Exists(partial)) Directory.Delete(partial, true);
            Directory.CreateDirectory(partial);
            using (var s = Payload())
            using (var zip = new ZipArchive(s, ZipArchiveMode.Read)) zip.ExtractToDirectory(partial);
            for (var k = 0; ; k++) // a virus scanner may hold a new file for a moment
            {
                try { Directory.Move(partial, App); break; }
                catch (IOException) { if (k == 20) throw; Thread.Sleep(250); }
                catch (UnauthorizedAccessException) { if (k == 20) throw; Thread.Sleep(250); }
            }
        }
        foreach (var old in Directory.GetDirectories(root))
        {
            if (string.Equals(old, App, StringComparison.OrdinalIgnoreCase)) continue;
            try { Directory.Delete(old, true); } catch { } // the next start tries again
        }
    }

    /// <summary>The WebView2 libraries are among the unpacked files.</summary>
    public static Assembly Resolve(object sender, ResolveEventArgs e)
    {
        var name = new AssemblyName(e.Name).Name;
        if (!name.StartsWith("Microsoft.Web.WebView2.", StringComparison.Ordinal)) return null;
        var file = Path.Combine(App, name + ".dll");
        return File.Exists(file) ? Assembly.LoadFrom(file) : null;
    }
}

/// <summary>
/// The key that encrypts the saved Binance key (desktop/lite.mjs). Windows encrypts it in turn (DPAPI),
/// so only this Windows account on this computer can read it: a copied data folder is of no use elsewhere.
/// </summary>
static class Lock
{
    public static bool Ready;

    public static byte[] Get()
    {
        try
        {
            string who;
            using (var sha = SHA256.Create()) who = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Environment.MachineName + "\\" + Environment.UserDomainName + "\\" + Environment.UserName)), 0, 6).Replace("-", "").ToLowerInvariant();
            var file = Path.Combine(Files.Data, "binance-lock-" + who + ".bin");
            var key = Read(file);
            if (key == null)
            {
                key = new byte[32];
                using (var random = RandomNumberGenerator.Create()) random.GetBytes(key);
                File.WriteAllBytes(file, ProtectedData.Protect(key, null, DataProtectionScope.CurrentUser));
                var again = Read(file);
                if (again == null || !again.SequenceEqual(key)) return new byte[0];
            }
            Ready = true;
            return key;
        }
        catch { return new byte[0]; } // the key is then kept only until the app closes, and the settings say so
    }

    static byte[] Read(string file)
    {
        try
        {
            var key = ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.CurrentUser);
            return key.Length == 32 ? key : null;
        }
        catch { return null; }
    }
}

/// <summary>The built-in server: desktop/lite.mjs, run by the Node that came along.</summary>
sealed class Server : IDisposable
{
    readonly Process process = new Process();
    readonly StringBuilder errors = new StringBuilder();
    readonly ConcurrentDictionary<int, Action<string>> waiting = new ConcurrentDictionary<int, Action<string>>();
    int asked;
    bool stopping;
    public event Action Died;
    public string Origin;

    public async Task Start()
    {
        var node = Path.Combine(Files.App, "node.exe");
        process.StartInfo = new ProcessStartInfo
        {
            FileName = node,
            Arguments = "\"" + Path.Combine(Files.App, "app", "desktop", "lite.mjs") + "\" \"" + Path.Combine(Files.Data, "history") + "\"",
            WorkingDirectory = Path.Combine(Files.App, "app"),
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
        };
        process.StartInfo.EnvironmentVariables.Remove("NODE_OPTIONS");
        process.EnableRaisingEvents = true;
        var ready = new TaskCompletionSource<int>();
        process.OutputDataReceived += (s, e) =>
        {
            int port;
            if (e.Data != null && e.Data.StartsWith("BINANCE ", StringComparison.Ordinal)) Answered(e.Data.Substring(8));
            else if (e.Data != null && e.Data.StartsWith("WICKLINE ", StringComparison.Ordinal) && int.TryParse(e.Data.Substring(9), out port)) ready.TrySetResult(port);
        };
        process.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (errors) if (errors.Length < 4000) errors.AppendLine(e.Data); };
        process.Exited += (s, e) =>
        {
            string text;
            lock (errors) text = errors.ToString();
            if (!ready.TrySetException(new Exception("The app's data server stopped.\n\n" + text)) && !stopping && Died != null) Died();
        };
        process.Start();
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        try { Send("LOCK " + Convert.ToBase64String(Lock.Get())); } catch { } // it already stopped: the reason comes from Exited
        if (await Task.WhenAny(ready.Task, Task.Delay(60000)) != ready.Task) throw new Exception("The app's data server didn't start.");
        Origin = "http://127.0.0.1:" + await ready.Task;
    }

    /// <summary>Passes a question of the page (JSON) on. The answer comes on another thread.</summary>
    public void Ask(string json, Action<string> answer)
    {
        var number = Interlocked.Increment(ref asked);
        waiting[number] = answer;
        try { Send(number + " " + json); } catch { waiting.TryRemove(number, out answer); } // the server is gone: Died says so
    }

    void Answered(string line)
    {
        int number;
        Action<string> answer;
        var space = line.IndexOf(' ');
        if (space > 0 && int.TryParse(line.Substring(0, space), out number) && waiting.TryRemove(number, out answer)) answer(line.Substring(space + 1));
    }

    void Send(string line)
    {
        var bytes = Encoding.UTF8.GetBytes(line.Replace('\r', ' ').Replace('\n', ' ') + "\n");
        lock (process)
        {
            process.StandardInput.BaseStream.Write(bytes, 0, bytes.Length);
            process.StandardInput.BaseStream.Flush();
        }
    }

    public void Dispose()
    {
        stopping = true;
        try
        {
            if (process.HasExited) return;
            process.StandardInput.Close(); // it stops by itself, also when this program ends unexpectedly
            if (!process.WaitForExit(2000)) process.Kill();
        }
        catch { }
    }
}

sealed class MainWindow : Form
{
    readonly Server server = new Server();
    readonly Label note = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.FromArgb(141, 137, 139), Text = "Starting Wickline…" };

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    static string BoundsFile { get { return Path.Combine(Files.Data, "window.txt"); } }

    public MainWindow()
    {
        Style(this);
        MinimumSize = new Size(820, 560);
        note.Font = new Font("Segoe UI", 11);
        Controls.Add(note);
        RestoreBounds_();
        Shown += async (s, e) => await Open();
        FormClosing += (s, e) =>
        {
            if (Visible || opened) SaveBounds();
            if (e.CloseReason == CloseReason.UserClosing && Program.Smoke == null && Tray.Keep(this)) { e.Cancel = true; return; } // a bot runs: it goes on in the tray
            Tray.Quitting = true;
            if (e.CloseReason == CloseReason.UserClosing && opened && Program.Smoke == null && LastSync()) { e.Cancel = true; Hide(); }
        };
        FormClosed += (s, e) => server.Dispose();
        server.Died += () => { try { BeginInvoke((Action)(() => Fail(new Exception("The app's data server stopped. Close Wickline Lite and open it again.")))); } catch { } };
    }

    public static void Style(Form f)
    {
        f.Text = Program.Name;
        f.BackColor = Color.FromArgb(15, 15, 17);
        f.Size = new Size(1440, 900);
        f.StartPosition = FormStartPosition.CenterScreen;
        try { f.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        f.HandleCreated += (s, e) => { try { var on = 1; DwmSetWindowAttribute(f.Handle, 20, ref on, 4); } catch { } }; // dark title bar
    }

    async Task Open()
    {
        try
        {
            await Task.Run((Action)Files.Unpack);
            await server.Start();
            await ShowPage();
            opened = true;
            Controls.Remove(note);
            if (Program.Smoke == null) Tray.Start(this);
        }
        catch (Exception e) { Fail(e); }
    }

    // A method of its own: the WebView2 libraries can load only after Unpack().
    [MethodImpl(MethodImplOptions.NoInlining)]
    Task ShowPage() { return Page.Open(this, server); }
    [MethodImpl(MethodImplOptions.NoInlining)]
    bool LastSync() { return Page.Finish(this); }
    bool opened;

    void Fail(Exception e)
    {
        if (e is AggregateException && e.InnerException != null) e = e.InnerException;
        Tray.Quitting = true;
        if (!Visible && opened) Alert.Front(this);
        if (Program.Smoke != null)
        {
            File.WriteAllText(Program.Smoke[0], "FAILED " + e);
            Environment.ExitCode = 1;
            Close();
            return;
        }
        if (e.GetType().Name == "WebView2RuntimeNotFoundException")
        {
            var ask = MessageBox.Show(this, "Wickline Lite needs Microsoft Edge WebView2, a free part of Windows that is missing on this PC.\n\nOpen Microsoft's download page?", Program.Name, MessageBoxButtons.YesNo, MessageBoxIcon.Information);
            if (ask == DialogResult.Yes) Process.Start(new ProcessStartInfo("https://developer.microsoft.com/microsoft-edge/webview2/") { UseShellExecute = true });
        }
        else MessageBox.Show(this, e.Message, Program.Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
        Close();
    }

    void RestoreBounds_()
    {
        try
        {
            var v = File.ReadAllText(BoundsFile).Split(' ').Select(int.Parse).ToArray();
            var r = new Rectangle(v[0], v[1], v[2], v[3]);
            if (!Screen.AllScreens.Any(x => x.WorkingArea.IntersectsWith(r))) return; // that monitor is gone
            StartPosition = FormStartPosition.Manual;
            Bounds = r;
            if (v[4] == 1) WindowState = FormWindowState.Maximized;
        }
        catch { } // the first start
    }

    void SaveBounds()
    {
        try
        {
            var r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            File.WriteAllText(BoundsFile, string.Join(" ", r.X, r.Y, r.Width, r.Height, WindowState == FormWindowState.Maximized ? 1 : 0));
        }
        catch { }
    }
}

/// <summary>
/// The icon next to the clock. Minimising puts the window there instead of in the taskbar, and the page goes on. While a
/// bot runs (the page says so: "bot on"), the window's × does the same, and Windows doesn't put the PC to sleep by itself.
/// </summary>
static class Tray
{
    public static NotifyIcon Icon;
    public static bool Quitting;
    static bool busy, minimise = true, awake = true, told;

    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);

    static string ChoicesFile { get { return Path.Combine(Files.Data, "tray.txt"); } }

    public static void Start(Form window)
    {
        try { var v = File.ReadAllText(ChoicesFile).Split(' '); minimise = v[0] != "0"; awake = v[1] != "0"; } catch { } // the first start
        Make(window);
        var menu = new ContextMenuStrip();
        var open = menu.Items.Add("Open Wickline", null, (s, e) => Alert.Front(window));
        open.Font = new Font(open.Font, FontStyle.Bold);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(Choice("Minimise to the tray", minimise, on => minimise = on));
        menu.Items.Add(Choice("Keep the PC awake while a bot runs", awake, on => awake = on));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit", null, (s, e) => { Quitting = true; window.Close(); });
        Icon.ContextMenuStrip = menu;
        window.Resize += (s, e) => { if (window.WindowState == FormWindowState.Minimized && minimise && window.Visible && !Quitting) window.BeginInvoke((Action)(() => { if (window.WindowState == FormWindowState.Minimized) window.Hide(); })); }; // looked at again: it may be coming back
    }

    public static void Make(Form window)
    {
        if (Icon != null) return;
        Icon = new NotifyIcon { Icon = window.Icon, Text = Program.Name, Visible = true };
        Icon.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) Alert.Front(window); };
        Icon.BalloonTipClicked += (s, e) => Alert.Front(window);
        window.FormClosed += (s, e) => { Icon.Visible = false; Icon.Dispose(); };
    }

    static ToolStripMenuItem Choice(string text, bool on, Action<bool> set)
    {
        var item = new ToolStripMenuItem(text) { CheckOnClick = true, Checked = on };
        item.CheckedChanged += (s, e) =>
        {
            set(item.Checked);
            Awake();
            try { File.WriteAllText(ChoicesFile, (minimise ? "1" : "0") + " " + (awake ? "1" : "0")); } catch { }
        };
        return item;
    }

    /// <summary>The page says whether a bot runs.</summary>
    public static void Busy(bool on)
    {
        busy = on;
        if (Icon != null) Icon.Text = Program.Name + (on ? ": bot running" : "");
        Awake();
    }

    static void Awake() { try { SetThreadExecutionState(0x80000000 | (busy && awake ? 1u : 0u)); } catch { } } // the screen may still go dark

    /// <summary>The × was clicked. True: a bot runs, so the window only goes to the tray.</summary>
    public static bool Keep(Form window)
    {
        if (!busy || Quitting || Icon == null) return false;
        window.Hide();
        if (!told) try { Icon.ShowBalloonTip(10000, "The bot is still running", "Wickline is here, next to the clock. To stop it, right-click the icon and choose Quit.", ToolTipIcon.None); } catch { }
        told = true;
        return true;
    }
}

/// <summary>
/// An alert as an ordinary Windows notification, by way of an icon in the notification area: that works without
/// a Start menu shortcut. A click brings the app to the front. Where Windows shows none, Toast does.
/// </summary>
static class Alert
{
    static bool ready;
    static Action<bool> waiting; // the page's answer for the last notification, also when it's clicked late
    static bool shown;

    [DllImport("user32.dll")] static extern bool FlashWindowEx(ref FlashInfo info);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [StructLayout(LayoutKind.Sequential)] struct FlashInfo { public int Size; public IntPtr Window; public int Flags, Count, Timeout; }

    static string Clip(string text, int most) { return text.Length > most ? text.Substring(0, most - 1) + "…" : text; }

    static void End(bool clicked)
    {
        var done = waiting;
        waiting = null;
        if (done != null) done(clicked);
    }

    public static void Front(Form window)
    {
        try
        {
            if (!window.Visible) window.Show(); // from the tray
            if (window.WindowState == FormWindowState.Minimized) ShowWindow(window.Handle, 9); // as it was, also maximised
            window.TopMost = true; // above the others even where Windows doesn't let a program take the front
            window.TopMost = false;
            window.Activate();
            SetForegroundWindow(window.Handle);
        }
        catch { }
    }

    public static void Show(Form window, string title, string body, Action<bool> done)
    {
        if (!ready)
        {
            ready = true;
            Tray.Make(window);
            Tray.Icon.BalloonTipShown += (s, e) => shown = true;
            Tray.Icon.BalloonTipClicked += (s, e) => { shown = true; End(true); };
        }
        End(false); // the one before
        waiting = done;
        shown = false;
        try { Tray.Icon.ShowBalloonTip(20000, Clip(title, 63), body.Trim().Length > 0 ? Clip(body, 250) : " ", ToolTipIcon.None); } catch { }
        var check = new System.Windows.Forms.Timer { Interval = 3000 };
        check.Tick += (s, e) =>
        {
            check.Dispose();
            if (shown || waiting != done) return;
            waiting = null;
            Toast.Show(window, title, body, clicked => { if (clicked) Front(window); done(clicked); });
        };
        check.Start();
        try
        {
            var f = new FlashInfo { Window = window.Handle, Flags = 2 | 12, Count = int.MaxValue }; // the taskbar button, until the window is in front
            f.Size = Marshal.SizeOf(f);
            if (Form.ActiveForm != window) FlashWindowEx(ref f);
        }
        catch { }
    }
}

/// <summary>
/// The app's own pop-up in the corner of the screen, for when Windows shows no notification (Alert). It never takes the keyboard.
/// </summary>
sealed class Toast : Form
{
    static readonly System.Collections.Generic.List<Toast> open = new System.Collections.Generic.List<Toast>(); // the oldest first
    readonly Action<bool> done;
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 20000 };
    bool clicked;

    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams
    {
        get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80 | 0x8; return p; } // no focus, not in the taskbar, on top
    }

    Toast(Form owner, string title, string body, Action<bool> done)
    {
        this.done = done;
        float k;
        using (var g = owner.CreateGraphics()) k = g.DpiX / 96f;
        Func<int, int> px = v => (int)Math.Round(v * k);
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(29, 30, 34);
        Text = "Wickline alert";
        var width = px(372);
        var y = px(9);
        Action<string, Font, Color, bool> add = (text, font, color, wrap) =>
        {
            var room = new Size(width - px(18) - px(42), 0);
            var flags = TextFormatFlags.NoPrefix | (wrap ? TextFormatFlags.WordBreak : TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine);
            var h = TextRenderer.MeasureText(text, font, room, flags).Height;
            var label = new Label { Text = text, Font = font, ForeColor = color, UseMnemonic = false, AutoEllipsis = !wrap, Bounds = new Rectangle(px(16), y, room.Width, h + 1), Cursor = Cursors.Hand };
            label.Click += (s, e) => Pick();
            Controls.Add(label);
            y += h + px(1);
        };
        add("Wickline", new Font("Segoe UI", 8.25f), Color.FromArgb(156, 152, 154), false);
        add(title, new Font("Segoe UI Semibold", 10.5f), Color.White, true);
        foreach (var text in body.Split('\n').Where(x => x.Trim().Length > 0).Take(6)) add(text, new Font("Segoe UI", 9.5f), Color.FromArgb(217, 213, 205), false);
        var close = new Label { Text = "×", Font = new Font("Segoe UI", 13f), ForeColor = Color.FromArgb(156, 152, 154), TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(width - px(36), px(6), px(30), px(30)), Cursor = Cursors.Hand };
        close.Click += (s, e) => Close();
        Controls.Add(close);
        Controls.Add(new Panel { BackColor = Color.FromArgb(255, 152, 0), Bounds = new Rectangle(0, 0, px(4), y + px(11)) });
        ClientSize = new Size(width, y + px(11));
        Click += (s, e) => Pick();
        timer.Tick += (s, e) => Close();
        timer.Start();
    }

    void Pick() { clicked = true; Close(); }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        base.OnFormClosed(e);
        timer.Dispose();
        open.Remove(this);
        Place();
        done(clicked);
    }

    static void Place()
    {
        var area = Screen.PrimaryScreen.WorkingArea;
        var y = area.Bottom - 12;
        for (var i = open.Count - 1; i >= 0; i--) { y -= open[i].Height; open[i].Location = new Point(area.Right - open[i].Width - 12, y); y -= 10; }
    }

    public static void Show(Form window, string title, string body, Action<bool> done)
    {
        var toast = new Toast(window, title.Length > 120 ? title.Substring(0, 120) : title, body.Length > 600 ? body.Substring(0, 600) : body, done);
        open.Add(toast);
        if (open.Count > 3) open[0].Close();
        Place();
        toast.Show();
    }
}

/// <summary>A window's page. Everything that needs the WebView2 libraries is in here.</summary>
static class Page
{
    static CoreWebView2Environment environment;
    static string origin;
    static Server server;

    // What the page finds as window.wicklineLite (public/js/binance-account.js, wallet-ibkr.js): the user's accounts.
    const string Bridge = @"(() => {
  if (window !== window.top || location.origin !== 'ORIGIN' || !window.chrome || !chrome.webview) return;
  const waiting = new Map();
  let last = 0;
  chrome.webview.addEventListener('message', (e) => {
    const done = waiting.get(e.data && e.data.id);
    if (done) { waiting.delete(e.data.id); done(e.data.answer); }
  });
  const line = (s) => String(s).replace(/[\r\n]+/g, ' ');
  const ask = (name, arg) => new Promise((done) => { waiting.set(++last, done); chrome.webview.postMessage({ id: last, name, arg }); });
  Object.defineProperty(window, 'wicklineLite', { value: Object.freeze({ binance: Object.freeze({
    status: () => ask('status'),
    connect: (keys) => ask('connect', { key: String(keys && keys.key || ''), secret: String(keys && keys.secret || '') }),
    disconnect: () => ask('disconnect'),
    overview: () => ask('overview'),
    trades: (symbol) => ask('trades', String(symbol)),
    wallet: () => ask('wallet'),
    performance: () => ask('performance'),
    spot: () => ask('spot'),
  }), ibkr: Object.freeze({
    status: () => ask('ibkr:status'),
    connect: (keys) => ask('ibkr:connect', { token: String(keys && keys.token || ''), query: String(keys && keys.query || '') }),
    disconnect: () => ask('ibkr:disconnect'),
    report: (again) => ask('ibkr:report', again === true),
  }),
  running: (on) => chrome.webview.postMessage(on ? 'bot on' : 'bot off'),
  demo: Object.freeze({ ask: (name, arg) => ask('demo:' + String(name), arg) }),
  live: Object.freeze({ ask: (name, arg) => ask('live:' + String(name), arg) }),
  keys: Object.freeze({
    export: (password) => ask('keys:export', { password: String(password) }),
    import: (file) => ask('keys:import', { text: String(file.text), password: String(file.password) }),
  }),
  sync: Object.freeze({
    status: () => ask('sync:status'),
    connect: (keys) => ask('sync:connect', { repo: String(keys && keys.repo || ''), token: String(keys && keys.token || '') }),
    disconnect: () => ask('sync:disconnect'),
    read: () => ask('sync:read'),
    write: (file) => ask('sync:write', { text: String(file.text), sha: file.sha ? String(file.sha) : null, message: String(file.message || ''), backup: file.backup === true }),
    watch: (on) => chrome.webview.postMessage(on ? 'sync on' : 'sync off'),
    closed: () => chrome.webview.postMessage('sync closed'),
  }),
    notify: (title, body) => new Promise((done) => { waiting.set(++last, done); chrome.webview.postMessage('notify\n' + last + '\n' + line(title) + '\n' + String(body)); }),
  }) });
})()";

    public static async Task Open(Form window, Server started)
    {
        server = started;
        origin = started.Origin;
        CoreWebView2Environment.SetLoaderDllFolderPath(Files.App);
        environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Files.Data, "webview"),
            new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding"));
        var core = main = await Add(window);
        if (Program.Smoke != null) core.NavigationCompleted += async (s, e) => await RunSmoke(window, core, e.IsSuccess);
        core.Navigate(origin + "/");
    }

    static CoreWebView2 main;
    static bool syncing, finishing; // syncing: the page syncs the user's setups (public/js/sync.js)

    /// <summary>The window is being closed: lets the page save its last changes to GitHub first, 6 seconds at most. False: close it now.</summary>
    public static bool Finish(Form window)
    {
        if (!syncing || finishing || main == null) return false;
        finishing = true;
        try { main.ExecuteScriptAsync("window.wicklineClosing ? void wicklineClosing() : chrome.webview.postMessage('sync closed')"); } catch { return false; }
        var timer = new System.Windows.Forms.Timer { Interval = 6000 };
        timer.Tick += (s, e) => { timer.Dispose(); window.Close(); };
        timer.Start();
        return true;
    }

    static async Task<CoreWebView2> Add(Form window)
    {
        var view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = window.BackColor };
        window.Controls.Add(view);
        view.BringToFront();
        await view.EnsureCoreWebView2Async(environment);
        var core = view.CoreWebView2;
        var settings = core.Settings;
        settings.IsStatusBarEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
        // The page shows a desktop app's settings (such as the update notice) when it sees this name.
        settings.UserAgent += " WicklineLite (like Electron)";
        await core.AddScriptToExecuteOnDocumentCreatedAsync(Bridge.Replace("ORIGIN", origin));
        core.WebMessageReceived += (s, e) =>
        {
            if (!IsApp(e.Source) || e.Source.StartsWith("blob:", StringComparison.Ordinal)) return; // only the app's own page may ask
            if (e.WebMessageAsJson.StartsWith("\"", StringComparison.Ordinal)) // an alert: "notify", its number, title and text, a line each
            {
                var text = e.TryGetWebMessageAsString();
                if (core == main && text == "sync on") syncing = true;
                else if (core == main && text == "sync off") syncing = false;
                else if (core == main && (text == "bot on" || text == "bot off")) Tray.Busy(text == "bot on");
                else if (core == main && text == "sync closed" && finishing) window.BeginInvoke((Action)window.Close);
                var part = text.Split(new[] { '\n' }, 4);
                int number;
                if (part.Length < 4 || part[0] != "notify" || !int.TryParse(part[1], out number)) return;
                Alert.Show(window, part[2], part[3], clicked => { try { core.PostWebMessageAsJson("{\"id\":" + number + ",\"answer\":{\"clicked\":" + (clicked ? "true" : "false") + "}}"); } catch { } });
                return;
            }
            server.Ask(e.WebMessageAsJson, answer =>
            {
                try { window.BeginInvoke((Action)(() => { try { core.PostWebMessageAsJson(answer); } catch { } })); } catch { } // the window is closed
            });
        };
        core.DocumentTitleChanged += (s, e) => window.Text = string.IsNullOrEmpty(core.DocumentTitle) ? Program.Name : core.DocumentTitle;
        core.WindowCloseRequested += (s, e) => window.Close();
        core.PermissionRequested += (s, e) =>
        {
            // Alert notifications, on the app's own page. Camera, microphone, location and the rest: no.
            e.State = IsApp(e.Uri) && e.PermissionKind == CoreWebView2PermissionKind.Notifications ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
        };
        core.NavigationStarting += (s, e) => { if (!IsApp(e.Uri) && !e.Uri.StartsWith("about:blank", StringComparison.Ordinal)) { e.Cancel = true; OpenOutside(e.Uri); } };
        core.NewWindowRequested += async (s, e) =>
        {
            e.Handled = true;
            if (!IsApp(e.Uri)) { OpenOutside(e.Uri); return; }
            var wait = e.GetDeferral(); // a chart in a window of its own
            try
            {
                var popup = new Form();
                MainWindow.Style(popup);
                popup.Size = new Size(1100, 720);
                popup.Show();
                e.NewWindow = await Add(popup);
            }
            finally { wait.Complete(); }
        };
        core.ProcessFailed += (s, e) => { if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) core.Reload(); };
        return core;
    }

    static bool IsApp(string url)
    {
        Uri u;
        if (url.StartsWith("blob:" + origin + "/", StringComparison.Ordinal)) return true; // files the page saves (setups, pictures)
        return Uri.TryCreate(url, UriKind.Absolute, out u) && u.GetLeftPart(UriPartial.Authority) == origin;
    }

    /// <summary>Links go to the user's own browser, and only web addresses do.</summary>
    static void OpenOutside(string url)
    {
        Uri u;
        if (!Uri.TryCreate(url, UriKind.Absolute, out u) || (u.Scheme != "http" && u.Scheme != "https")) return;
        try { Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true }); } catch { }
    }

    static bool smokeRan;
    static async Task RunSmoke(Form window, CoreWebView2 core, bool loaded)
    {
        if (smokeRan) return;
        smokeRan = true;
        var result = "FAILED";
        try
        {
            await Task.Delay(10000);
            // Through the whole way to the account and back, without a key.
            await core.ExecuteScriptAsync("window.wicklineLite && wicklineLite.binance.status().then((r) => { document.body.dataset.account = r.ok && r.ok.connected === false ? 'answers' : 'fails'; })");
            await Task.Delay(2000);
            var info = await core.ExecuteScriptAsync("JSON.stringify({ title: document.title, mode: document.body.dataset.mode, chart: !!document.querySelector('.cell canvas'), pine: !!document.querySelector('#ed-lang'), details: !!document.querySelector('.sd'), account: document.body.dataset.account || 'none', binance: !!document.querySelector('#set-binance') })");
            info += " lock: " + Lock.Ready;
            using (var f = File.Create(Program.Smoke[1])) await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, f);
            var good = loaded && !info.Contains("\\\"title\\\":\\\"\\\"") && info.Contains("\\\"mode\\\":\\\"server\\\"") && info.Contains("\\\"chart\\\":true") && info.Contains("\\\"pine\\\":true") && info.Contains("\\\"details\\\":true")
                && info.Contains("\\\"account\\\":\\\"answers\\\"") && info.Contains("\\\"binance\\\":true") && Lock.Ready;
            result = (good ? "OK " : "FAILED ") + info;
            if (good) Environment.ExitCode = 0; else Environment.ExitCode = 1;
        }
        catch (Exception e) { result = "FAILED " + e; Environment.ExitCode = 1; }
        File.WriteAllText(Program.Smoke[0], result);
        window.Close();
    }
}

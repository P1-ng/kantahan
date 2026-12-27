// Kantahan.exe: runs the karaoke server with the bundled Node.js and sits in the system tray.
// Also the uninstaller for the installed version (Kantahan.exe --uninstall).
// Built by build-windows.ps1 with the C# compiler that ships with Windows (C# 5).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

static class Program
{
#if TESTBUILD // a test build never touches the real installed Kantahan, its songs or its shortcuts
    const string AppName = "Kantahan Test";
#else
    const string AppName = "Kantahan";
#endif
    public const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + AppName;
#if TESTBUILD // tests point this at a pretend release on this PC
    static readonly string Releases = Environment.GetEnvironmentVariable("KANTAHAN_UPDATES") ?? "https://github.com/P1-ng/kantahan/releases/";
#else
    const string Releases = "https://github.com/P1-ng/kantahan/releases/";
#endif

    static readonly string Dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    static bool Portable { get { return File.Exists(Path.Combine(Dir, "portable.txt")); } }
    // portable: everything stays in this folder. installed: songs and settings survive updates and uninstalls
    static string UserDir { get { return Portable ? Dir : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), AppName); } }
    static string Version { get { Version v = Assembly.GetExecutingAssembly().GetName().Version; return v.Major + "." + v.Minor; } }

    static Process node;
    static int port;
    static NotifyIcon tray;
    static bool quitting;
    static readonly StringBuilder lastOutput = new StringBuilder();
    static SynchronizationContext ui;

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        bool tvOnly = Array.IndexOf(args, "--tv") >= 0; // straight to the TV screen
        bool updated = Array.IndexOf(args, "--updated") >= 0; // started again by the updater
        bool noBrowser = updated || Array.IndexOf(args, "--no-browser") >= 0;
        if (Array.IndexOf(args, "--uninstall") >= 0) return Uninstall(Array.IndexOf(args, "--quiet") >= 0);

        bool first;
        // one per folder, so a portable copy and the installed one don't block each other
        using (Mutex m = new Mutex(true, @"Local\Kantahan-" + Dir.ToLowerInvariant().Replace('\\', '/'), out first))
        {
            string portFile = Path.Combine(UserDir, "data", "port.txt");
            if (!first)
            {
                int running;
                if (File.Exists(portFile) && int.TryParse(File.ReadAllText(portFile).Trim(), out running)) { port = running; if (tvOnly) OpenTv(); else Open(Page("/")); }
                return 0;
            }
            try
            {
                Directory.CreateDirectory(Path.Combine(UserDir, "data"));
                Directory.CreateDirectory(Path.Combine(UserDir, "media"));
                port = FreePort();
                File.WriteAllText(portFile, port.ToString());
                StartServer();
                if (!WaitForServer()) throw new Exception("The server didn't start.\n\n" + Tail());
            }
            catch (Exception e)
            {
                StopServer();
                MessageBox.Show("Hindi masimulan ang Kantahan.\n\n" + e.Message, "Kantahan", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }

            Application.Idle += CaptureUi;
            BuildTray(updated);
            if (tvOnly) OpenTv(); else if (!noBrowser) Open(Page("/"));
            System.Threading.Timer daily = new System.Threading.Timer(delegate { CheckForUpdate(false); }, null, 3000, 24 * 3600 * 1000); // on opening, then once a day
            CleanOldDownloads();
            Application.Run();
            daily.Dispose();
            StopServer();
            tray.Visible = false;
            try { File.Delete(portFile); } catch { }
        }
        return 0;
    }

    static void CaptureUi(object s, EventArgs e) { ui = SynchronizationContext.Current; Application.Idle -= CaptureUi; }

    // ---------------------------------------------------------------- server
    static int FreePort()
    {
        // look at what's in use rather than trying to listen: listening would make Windows Firewall ask about this program too
        HashSet<int> used = new HashSet<int>();
        foreach (IPEndPoint e in IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners()) used.Add(e.Port);
        for (int p = 8080; p <= 8090; p++) if (!used.Contains(p)) return p;
        throw new Exception("Ports 8080-8090 are all in use.");
    }

    static void StartServer()
    {
        ProcessStartInfo si = new ProcessStartInfo(Path.Combine(Dir, @"node\node.exe"), "server.js");
        si.WorkingDirectory = Path.Combine(Dir, "app");
        si.UseShellExecute = false;
        si.CreateNoWindow = true;
        si.RedirectStandardOutput = true;
        si.RedirectStandardError = true;
        si.EnvironmentVariables["KANTAHAN_VERSION"] = Version;
        si.EnvironmentVariables["KANTAHAN_CAN_UPDATE"] = CanInstall ? "1" : "0";
        si.EnvironmentVariables["KANTAHAN_WINDOW"] = "1"; // the TV page may ask for our own window (see OnOutput)
        si.EnvironmentVariables["PORT"] = port.ToString();
        si.EnvironmentVariables["DATA_DIR"] = Path.Combine(UserDir, "data");
        si.EnvironmentVariables["MEDIA_DIR"] = Path.Combine(UserDir, "media");
        node = new Process();
        node.StartInfo = si;
        node.EnableRaisingEvents = true;
        node.OutputDataReceived += OnOutput;
        node.ErrorDataReceived += OnOutput;
        node.Exited += delegate
        {
            if (quitting || tray == null) return;
            MessageBox.Show("Huminto ang Kantahan server.\n\n" + Tail(), "Kantahan", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            if (ui != null) ui.Post(delegate { Application.Exit(); }, null); else Environment.Exit(1);
        };
        node.Start();
        Job.KillWithUs(node); // if this launcher is ended from Task Manager, the server ends too
        node.BeginOutputReadLine();
        node.BeginErrorReadLine();
    }

    static void OnOutput(object s, DataReceivedEventArgs e)
    {
        if (e.Data == null) return;
        if (e.Data == "::open-tv") { OpenTv(); return; }
        if (e.Data == "::update") { ThreadPool.QueueUserWorkItem(delegate { CheckForUpdate(true, true); }); return; }
        lock (lastOutput) { lastOutput.AppendLine(e.Data); if (lastOutput.Length > 8000) lastOutput.Remove(0, lastOutput.Length - 4000); }
    }
    static string Tail() { lock (lastOutput) { string s = lastOutput.ToString(); return s.Length > 1200 ? s.Substring(s.Length - 1200) : s; } }

    static bool WaitForServer()
    {
        for (int i = 0; i < 100 && !node.HasExited; i++)
        {
            try { if (Get(Local("/api/info"), 2000).Contains("\"songs\"")) return true; } catch (WebException) { }
            Thread.Sleep(150);
        }
        return false;
    }

    static void StopServer()
    {
        quitting = true;
        try { if (node != null && !node.HasExited) { node.Kill(); node.WaitForExit(3000); } } catch { }
    }

    // ---------------------------------------------------------------- tray
    static string Local(string p) { return "http://127.0.0.1:" + port + p; } // for this program (localhost stalls it for 2 s)
    static string Page(string p) { return "http://localhost:" + port + p; }  // for browsers: YouTube refuses most music on 127.0.0.1

    // The TV screen in Kantahan's own window: Edge (or Chrome) without tabs, full screen, allowed to start songs by itself.
    // It has its own small profile, because that permission only counts for a browser started fresh with it.
    static void OpenTv()
    {
        foreach (string exe in Browsers())
        {
            try
            {
                ProcessStartInfo si = new ProcessStartInfo(exe, "--app=" + Page("/tv") + " --start-fullscreen --autoplay-policy=no-user-gesture-required --no-first-run --no-default-browser-check --disable-features=Translate --user-data-dir=\"" + Path.Combine(UserDir, "tv-window") + "\"");
                si.UseShellExecute = false;
                Process.Start(si);
                return;
            }
            catch (Exception) { }
        }
        Open(Page("/tv")); // neither one here: the normal browser
    }

    static List<string> Browsers()
    {
        List<string> found = new List<string>();
        foreach (string name in new[] { "msedge.exe", "chrome.exe" })
            foreach (RegistryKey root in new[] { Registry.CurrentUser, Registry.LocalMachine })
                using (RegistryKey k = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\" + name))
                {
                    string p = k == null ? null : k.GetValue(null) as string;
                    if (p != null && File.Exists(p.Trim('"')) && !found.Contains(p.Trim('"'))) found.Add(p.Trim('"'));
                }
        return found;
    }

    static string PhoneAddress()
    {
        try { Match m = Regex.Match(Get(Local("/api/info"), 2000), "\"urls\":\\[\"([^\"]+)\""); if (m.Success) return m.Groups[1].Value; } catch { }
        return Local("");
    }

    static void BuildTray(bool updated)
    {
        tray = new NotifyIcon();
        tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        string addr = PhoneAddress();
        tray.Text = "Kantahan " + Version + " - " + addr.Replace("http://", "");
        ContextMenuStrip menu = new ContextMenuStrip();
        ToolStripItem head = menu.Items.Add("Kantahan " + Version); head.Enabled = false;
        menu.Items.Add("Pumili ng kanta", null, delegate { Open(Page("/")); }).Font = new Font(menu.Font, FontStyle.Bold);
        menu.Items.Add("Buksan ang TV screen", null, delegate { OpenTv(); });
        menu.Items.Add("TV screen sa browser", null, delegate { Open(Page("/tv")); });
        menu.Items.Add("Sumali sa phone: " + addr, null, delegate
        {
            string now = PhoneAddress();
            try { Clipboard.SetText(now); } catch { }
            MessageBox.Show("Sa phone (parehong Wi-Fi), buksan ang:\n\n" + now + "\n\nNakopya na ang address. May QR code din sa TV screen.", "Kantahan");
        });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Sariling karaoke files...", null, delegate { Open(Path.Combine(UserDir, "media")); });
        menu.Items.Add("Check for updates", null, delegate { ThreadPool.QueueUserWorkItem(delegate { CheckForUpdate(true); }); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Isara ang Kantahan", null, delegate { Application.Exit(); });
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate { Open(Page("/")); };
        tray.Visible = true;
        tray.ShowBalloonTip(5000, updated ? "Na-update na ang Kantahan: v" + Version : "Bukas na ang Kantahan", "Sa phone: " + addr, ToolTipIcon.None);
    }

    static void Open(string target)
    {
        try { Process.Start(target); } catch (Exception e) { MessageBox.Show(target + "\n\n" + e.Message, "Kantahan"); }
    }

    static string Get(string url, int timeoutMs)
    {
        HttpWebRequest r = (HttpWebRequest)WebRequest.Create(url);
        r.Timeout = r.ReadWriteTimeout = timeoutMs;
        r.UserAgent = "Kantahan-Windows";
        if (url.StartsWith("http://127.0.0.1")) r.Proxy = null;
        using (WebResponse w = r.GetResponse()) using (StreamReader sr = new StreamReader(w.GetResponseStream(), Encoding.UTF8)) return sr.ReadToEnd();
    }

    // ---------------------------------------------------------------- updates
    // The installed version can update itself; a portable copy is told where to download.
    static bool CanInstall
    {
        get
        {
            if (Portable) return false;
            using (RegistryKey k = Registry.CurrentUser.OpenSubKey(UninstallKey))
            {
                string at = k == null ? null : k.GetValue("InstallLocation") as string;
                return at != null && string.Equals(at.TrimEnd('\\'), Dir, StringComparison.OrdinalIgnoreCase);
            }
        }
    }

    // a song is on and a screen is showing it
    static bool Singing()
    {
        try
        {
            string s = Get(Local("/api/state"), 3000);
            Match tvs = Regex.Match(s, "\"tvs\":(\\d+),\"leader\":(null|\")");
            return !s.StartsWith("{\"nowPlaying\":null") && tvs.Success && tvs.Groups[2].Value != "null";
        }
        catch (Exception) { return false; }
    }

    static volatile bool startNow;
    static int asking; // one update window at a time
    static void CheckForUpdate(bool asked) { CheckForUpdate(asked, false); }
    static void CheckForUpdate(bool asked, bool now)
    {
        if (now) startNow = true; // a window already open (or waiting for the song) starts too
        if (Interlocked.Exchange(ref asking, 1) == 1) return;
        try
        {
            string latest = null;
            try
            {
                ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072; // TLS 1.2
                Match m = Regex.Match(Get(Releases + "latest/download/Kantahan.apk.json", 15000), "\"versionName\"\\s*:\\s*\"(\\d{1,4}\\.\\d{1,4})\"");
                if (m.Success) latest = m.Groups[1].Value;
            }
            catch (Exception) { }
            if (latest == null) { if (asked) MessageBox.Show("Hindi ma-check ngayon. Subukan ulit mamaya.", "Kantahan"); return; }
            if (new Version(latest) <= new Version(Version)) { if (asked) MessageBox.Show("Pinakabago na: v" + Version, "Kantahan"); return; }
            for (int i = 0; !asked && !startNow && !quitting && (i % 20 != 0 || Singing()); i++) Thread.Sleep(1000); // no window over the lyrics
            if (quitting) return;
            Thread t = new Thread(delegate() { using (UpdateForm f = new UpdateForm(latest)) f.ShowDialog(); });
            t.SetApartmentState(ApartmentState.STA); t.IsBackground = true; t.Start(); t.Join();
        }
        finally { startNow = false; asking = 0; }
    }

    static readonly string DownloadPrefix = "kantahan-update-";
    static void CleanOldDownloads()
    {
        try { foreach (string d in Directory.GetDirectories(Path.GetTempPath(), DownloadPrefix + "*")) try { Directory.Delete(d, true); } catch { } } catch { }
    }

    static byte[] Download(string url, long most, Stream to, Action<int> progress, Func<bool> stop)
    {
        HttpWebRequest r = (HttpWebRequest)WebRequest.Create(url);
        r.Timeout = r.ReadWriteTimeout = 60000; r.UserAgent = "Kantahan-Windows";
        using (WebResponse w = r.GetResponse()) using (Stream s = w.GetResponseStream()) using (System.Security.Cryptography.SHA256 sha = System.Security.Cryptography.SHA256.Create())
        {
            byte[] buf = new byte[81920]; long got = 0; int n;
            while ((n = s.Read(buf, 0, buf.Length)) > 0)
            {
                if (stop()) throw new OperationCanceledException();
                got += n; if (got > most) throw new Exception("Mas malaki sa inaasahan ang download.");
                to.Write(buf, 0, n); sha.TransformBlock(buf, 0, n, null, 0);
                if (w.ContentLength > 0) progress((int)(got * 100 / w.ContentLength));
            }
            sha.TransformFinalBlock(new byte[0], 0, 0);
            if (w.ContentLength > 0 && got != w.ContentLength) throw new Exception("Naputol ang download.");
            return sha.Hash;
        }
    }

    // Gets the installer from the official release, checks it against the release's own checksum list, waits for the song to end,
    // then runs it. The file stays locked from the check until it runs, so nothing can swap it in between.
    static void RunUpdate(string version, Action<string, int> say, Func<bool> stop)
    {
        string from = Releases + "download/v" + version + "/", dir = Path.Combine(Path.GetTempPath(), DownloadPrefix + Guid.NewGuid().ToString("N")), file = Path.Combine(dir, "Kantahan-Setup.exe");
        Match want = Regex.Match(Get(from + "SHA256SUMS.txt", 20000), @"(?im)^([0-9a-f]{64}) [ *]Kantahan-Setup\.exe\s*$");
        if (!want.Success) throw new Exception("Walang checksum ang release na ito.");
        Directory.CreateDirectory(dir);
        byte[] hash;
        using (FileStream w = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            hash = Download(from + "Kantahan-Setup.exe", 300L * 1024 * 1024, w, delegate(int p) { say("Dina-download ang v" + version + "… " + p + "%", p); }, stop);
        using (FileStream hold = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            using (System.Security.Cryptography.SHA256 sha = System.Security.Cryptography.SHA256.Create()) hash = sha.ComputeHash(hold);
            if (!string.Equals(BitConverter.ToString(hash).Replace("-", ""), want.Groups[1].Value, StringComparison.OrdinalIgnoreCase))
                throw new Exception("Hindi tugma ang checksum ng download, kaya hindi ito in-install.");
            FileVersionInfo fi = FileVersionInfo.GetVersionInfo(file);
            if (fi.FileMajorPart + "." + fi.FileMinorPart != version) throw new Exception("Ibang version ang na-download.");
            while (Singing()) { say("Handa na. Mag-a-update pagkatapos ng kanta.", 100); for (int i = 0; i < 20; i++) { if (stop()) throw new OperationCanceledException(); Thread.Sleep(250); } }
            say("Ini-install…", 100);
            ProcessStartInfo si = new ProcessStartInfo(file, "/update"); si.UseShellExecute = false; si.WorkingDirectory = Path.GetTempPath();
            Process p = Process.Start(si); // it closes this program, replaces it and starts it again
            if (p.WaitForExit(120000)) throw new Exception("Hindi natapos ang pag-install.");
        }
    }

    class UpdateForm : Form
    {
        volatile bool stop, busy;

        public UpdateForm(string version)
        {
            Text = "Kantahan"; Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); Font = new Font("Segoe UI", 10f);
            float dpi; using (Graphics g = CreateGraphics()) dpi = g.DpiX / 96f;
            Func<int, int> px = delegate(int v) { return (int)Math.Round(v * dpi); };
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; StartPosition = FormStartPosition.CenterScreen; TopMost = true;
            AutoSize = true; AutoSizeMode = AutoSizeMode.GrowAndShrink; BackColor = Color.FromArgb(20, 11, 38); ForeColor = Color.White;
            TableLayoutPanel rows = new TableLayoutPanel(); rows.ColumnCount = 1; rows.AutoSize = true; rows.AutoSizeMode = AutoSizeMode.GrowAndShrink; rows.Padding = new Padding(px(24));
            rows.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, px(460)));
            Label title = new Label(); title.AutoSize = true; title.Font = new Font("Segoe UI", 15f, FontStyle.Bold); title.ForeColor = Color.FromArgb(255, 207, 51); title.Text = "May bagong Kantahan: v" + version; title.Margin = new Padding(0, 0, 0, px(8));
            Label text = new Label(); text.AutoSize = true; text.MaximumSize = new Size(px(460), 0); text.Margin = new Padding(0, 0, 0, px(12));
            text.Text = "Sa iyo ngayon: v" + Program.Version + ". " + (CanInstall ? "Hindi magagalaw ang mga kanta at favorites mo, at hindi puputulin ang tumutugtog." : "Portable ito, kaya i-download ang bagong zip at palitan ang folder.");
            ProgressBar bar = new ProgressBar(); bar.Dock = DockStyle.Fill; bar.Height = px(18); bar.Visible = false;
            FlowLayoutPanel acts = new FlowLayoutPanel(); acts.FlowDirection = FlowDirection.RightToLeft; acts.AutoSize = true; acts.WrapContents = false; acts.Dock = DockStyle.Fill; acts.Margin = new Padding(0, px(14), 0, 0);
            Button later = new Button(), page = new Button(), go = new Button();
            later.Text = "Mamaya"; page.Text = "Ano'ng bago?"; go.Text = CanInstall ? "I-update ngayon" : "Buksan ang download page";
            acts.Controls.AddRange(new Control[] { later, page, go });
            foreach (Button b in new[] { later, page, go }) { b.AutoSize = true; b.FlatStyle = FlatStyle.Flat; b.BackColor = Color.FromArgb(45, 30, 75); b.MinimumSize = new Size(px(100), px(36)); b.Margin = new Padding(px(10), 0, 0, 0); }
            go.BackColor = Color.FromArgb(255, 207, 51); go.ForeColor = Color.Black; page.Visible = CanInstall;
            rows.Controls.AddRange(new Control[] { title, text, bar, acts }); Controls.Add(rows); AcceptButton = go; CancelButton = later;
            later.Click += delegate { Close(); };
            page.Click += delegate { Program.Open(Releases + "tag/v" + version); };
            FormClosing += delegate { stop = true; };
            EventHandler start = delegate
            {
                if (!CanInstall) { Program.Open(Releases + "latest"); Close(); return; }
                if (busy) return;
                busy = true; stop = false; go.Visible = page.Visible = false; later.Text = "Cancel"; bar.Visible = true;
                ThreadPool.QueueUserWorkItem(delegate
                {
                    try { RunUpdate(version, delegate(string s, int p) { try { BeginInvoke((Action)delegate { text.Text = s; bar.Value = Math.Max(0, Math.Min(100, p)); }); } catch (InvalidOperationException) { } }, delegate { return stop; }); }
                    catch (OperationCanceledException) { }
                    catch (Exception e)
                    {
                        try { BeginInvoke((Action)delegate { busy = false; bar.Visible = false; go.Visible = page.Visible = true; go.Text = "Subukan ulit"; later.Text = "Mamaya"; text.Text = "Hindi na-update: " + e.Message; }); } catch (InvalidOperationException) { }
                    }
                });
            };
            go.Click += start;
            System.Windows.Forms.Timer asked = new System.Windows.Forms.Timer(); asked.Interval = 300; // "I-update ngayon" in the options popup
            asked.Tick += delegate { if (startNow) { startNow = false; start(null, null); } };
            asked.Start(); FormClosed += delegate { asked.Dispose(); };
        }
    }

    // ---------------------------------------------------------------- uninstall (installed version only)
    static int Uninstall(bool quiet)
    {
        string installed = null;
        using (RegistryKey k = Registry.CurrentUser.OpenSubKey(UninstallKey)) if (k != null) installed = k.GetValue("InstallLocation") as string;
        if (Portable || installed == null || !string.Equals(installed.TrimEnd('\\'), Dir, StringComparison.OrdinalIgnoreCase))
        {
            if (!quiet) MessageBox.Show("This copy wasn't installed, so there is nothing to uninstall. Just delete its folder.", "Kantahan");
            return 1;
        }
        if (!quiet && MessageBox.Show("I-uninstall ang Kantahan?\n\nHindi mabubura ang mga na-save mong kanta, favorites at karaoke files:\n" + UserDir, "Kantahan", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return 1;

        int me = Process.GetCurrentProcess().Id;
        foreach (Process p in Process.GetProcessesByName("Kantahan"))
            try { if (p.Id != me && string.Equals(p.MainModule.FileName, Application.ExecutablePath, StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(5000); } } catch { }
        Thread.Sleep(500);
        foreach (Environment.SpecialFolder f in new[] { Environment.SpecialFolder.Programs, Environment.SpecialFolder.DesktopDirectory })
            try { File.Delete(Path.Combine(Environment.GetFolderPath(f), AppName + ".lnk")); } catch { }
        // only what the installer put here; anything else in the folder is left alone
        foreach (string d in new[] { "app", "node" }) try { Directory.Delete(Path.Combine(Dir, d), true); } catch { }
        foreach (string f in new[] { "LICENSE.md", "THIRD-PARTY-NOTICES.md", "README.txt" }) try { File.Delete(Path.Combine(Dir, f)); } catch { }
        try { Directory.Delete(Path.Combine(UserDir, "tv-window"), true); } catch { } // the TV window's browser cache, not user data
        Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
        // a running program can't delete itself: a hidden command does it a moment after we exit
        ProcessStartInfo si = new ProcessStartInfo("cmd.exe", "/c ping -n 3 127.0.0.1 >nul & del /q \"" + Application.ExecutablePath + "\" & rmdir \"" + Dir + "\"");
        si.CreateNoWindow = true; si.UseShellExecute = false; si.WorkingDirectory = Path.GetTempPath();
        Process.Start(si);
        if (!quiet) MessageBox.Show("Na-uninstall na ang Kantahan.", "Kantahan");
        return 0;
    }
}

// a Windows "job": when this process ends for any reason, Windows ends the server too
static class Job
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, IntPtr info, uint len);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [StructLayout(LayoutKind.Sequential)] struct Basic { public long A, B; public uint Flags; public UIntPtr C, D; public uint E; public UIntPtr F; public uint G, H; }
    [StructLayout(LayoutKind.Sequential)] struct Io { public ulong A, B, C, D, E, F; }
    [StructLayout(LayoutKind.Sequential)] struct Extended { public Basic B; public Io I; public UIntPtr C, D, E, F; }
    static IntPtr job; // kept open on purpose until we exit

    public static void KillWithUs(Process p)
    {
        job = CreateJobObject(IntPtr.Zero, null);
        Extended x = new Extended(); x.B.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        int len = Marshal.SizeOf(typeof(Extended));
        IntPtr mem = Marshal.AllocHGlobal(len);
        try { Marshal.StructureToPtr(x, mem, false); SetInformationJobObject(job, 9, mem, (uint)len); AssignProcessToJobObject(job, p.Handle); }
        finally { Marshal.FreeHGlobal(mem); }
    }
}

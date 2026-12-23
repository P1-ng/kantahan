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
    public const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Kantahan";
    const string LatestInfo = "https://github.com/P1-ng/kantahan/releases/latest/download/Kantahan.apk.json";
    const string LatestPage = "https://github.com/P1-ng/kantahan/releases/latest";

    static readonly string Dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    static bool Portable { get { return File.Exists(Path.Combine(Dir, "portable.txt")); } }
    // portable: everything stays in this folder. installed: songs and settings survive updates and uninstalls
    static string UserDir { get { return Portable ? Dir : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Kantahan"); } }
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
        bool noBrowser = Array.IndexOf(args, "--no-browser") >= 0;
        if (Array.IndexOf(args, "--uninstall") >= 0) return Uninstall(Array.IndexOf(args, "--quiet") >= 0);

        bool first;
        // one per folder, so a portable copy and the installed one don't block each other
        using (Mutex m = new Mutex(true, @"Local\Kantahan-" + Dir.ToLowerInvariant().Replace('\\', '/'), out first))
        {
            string portFile = Path.Combine(UserDir, "data", "port.txt");
            if (!first)
            {
                int running;
                if (File.Exists(portFile) && int.TryParse(File.ReadAllText(portFile).Trim(), out running)) Open("http://127.0.0.1:" + running + "/");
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
            BuildTray();
            if (!noBrowser) Open(Local("/"));
            ThreadPool.QueueUserWorkItem(delegate { Thread.Sleep(3000); CheckForUpdate(false); });
            Application.Run();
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
    static string Local(string p) { return "http://127.0.0.1:" + port + p; }

    static string PhoneAddress()
    {
        try { Match m = Regex.Match(Get(Local("/api/info"), 2000), "\"urls\":\\[\"([^\"]+)\""); if (m.Success) return m.Groups[1].Value; } catch { }
        return Local("");
    }

    static void BuildTray()
    {
        tray = new NotifyIcon();
        tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        string addr = PhoneAddress();
        tray.Text = "Kantahan " + Version + " - " + addr.Replace("http://", "");
        ContextMenuStrip menu = new ContextMenuStrip();
        ToolStripItem head = menu.Items.Add("Kantahan " + Version); head.Enabled = false;
        menu.Items.Add("Pumili ng kanta", null, delegate { Open(Local("/")); }).Font = new Font(menu.Font, FontStyle.Bold);
        menu.Items.Add("Buksan ang TV screen", null, delegate { Open(Local("/tv")); });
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
        tray.DoubleClick += delegate { Open(Local("/")); };
        tray.Visible = true;
        tray.ShowBalloonTip(5000, "Bukas na ang Kantahan", "Sa phone: " + addr, ToolTipIcon.None);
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

    // ---------------------------------------------------------------- updates: tells you, and opens the download page
    static void CheckForUpdate(bool asked)
    {
        string latest = null;
        try
        {
            ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072; // TLS 1.2
            Match m = Regex.Match(Get(LatestInfo, 10000), "\"versionName\"\\s*:\\s*\"(\\d+\\.\\d+)\"");
            if (m.Success) latest = m.Groups[1].Value;
        }
        catch (Exception) { }
        if (latest == null) { if (asked) MessageBox.Show("Hindi ma-check ngayon. Subukan ulit mamaya.", "Kantahan"); return; }
        if (new Version(latest) <= new Version(Version)) { if (asked) MessageBox.Show("Pinakabago na: v" + Version, "Kantahan"); return; }
        if (MessageBox.Show("May bagong Kantahan v" + latest + " (sa iyo: v" + Version + ").\n\nBuksan ang download page?", "Kantahan", MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes) Open(LatestPage);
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
            try { File.Delete(Path.Combine(Environment.GetFolderPath(f), "Kantahan.lnk")); } catch { }
        // only what the installer put here; anything else in the folder is left alone
        foreach (string d in new[] { "app", "node" }) try { Directory.Delete(Path.Combine(Dir, d), true); } catch { }
        foreach (string f in new[] { "LICENSE.md", "THIRD-PARTY-NOTICES.md", "README.txt" }) try { File.Delete(Path.Combine(Dir, f)); } catch { }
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

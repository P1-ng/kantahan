// Kantahan-Setup.exe: installs Kantahan for the current Windows user (no admin rights needed).
// The app itself is embedded as payload.zip. Silent install: Kantahan-Setup.exe /S [/D=C:\folder]
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

static class Setup
{
#if TESTBUILD // a test build never touches the real installed Kantahan or its shortcuts
    const string AppName = "Kantahan Test";
#else
    const string AppName = "Kantahan";
#endif
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + AppName;
    static readonly string Usual = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\" + AppName);

    // where it's installed now (updates go to the same folder), or the usual place
    static string Installed()
    {
        using (RegistryKey k = Registry.CurrentUser.OpenSubKey(UninstallKey))
        {
            string at = k == null ? null : k.GetValue("InstallLocation") as string;
            return at != null && File.Exists(Path.Combine(at, "Kantahan.exe")) ? at.TrimEnd('\\') : null;
        }
    }

    // the folder typed or picked -> the folder used. Kantahan always gets a folder of its own, because an update replaces what's inside
    static string Resolve(string picked)
    {
        string p = (picked ?? "").Trim().Trim('"');
        if (p.Length < 3 || p[1] != ':' || p[2] != '\\') throw new Exception("Pumili ng folder sa PC na ito, halimbawa D:\\Kantahan.");
        p = Path.GetFullPath(p);
        if (p.Length > 3) p = p.TrimEnd('\\');
        if (File.Exists(Path.Combine(p, "Kantahan.exe"))) return p;
        if (p.Length <= 3 || !Path.GetFileName(p).StartsWith("Kantahan", StringComparison.OrdinalIgnoreCase)) p = Path.Combine(p, "Kantahan");
        if (Directory.Exists(p) && !File.Exists(Path.Combine(p, "Kantahan.exe")) && Directory.GetFileSystemEntries(p).Length > 0)
            throw new Exception("May ibang laman ang folder na ito:\n" + p + "\n\nPumili ng iba.");
        return p;
    }

    static bool CanWrite(string dir)
    {
        try
        {
            Directory.CreateDirectory(dir);
            string t = Path.Combine(dir, "write-test.tmp");
            File.WriteAllText(t, ""); File.Delete(t);
            return true;
        }
        catch (UnauthorizedAccessException) { return false; }
    }

    // Folders like C:\Program Files need an administrator once: a second copy of this program asks for it, makes the folder
    // and lets this user write in it. Everything else still happens as the normal user.
    static void PrepareAsAdmin(string dir)
    {
        ProcessStartInfo si = new ProcessStartInfo(Application.ExecutablePath, "/prepare \"" + dir + "\" " + WindowsIdentity.GetCurrent().User.Value);
        si.UseShellExecute = true; si.Verb = "runas";
        try { using (Process p = Process.Start(si)) { p.WaitForExit(); if (p.ExitCode == 0 && CanWrite(dir)) return; } }
        catch (System.ComponentModel.Win32Exception) { }
        throw new Exception("Kailangan ng pahintot ng administrator para sa folder na ito:\n" + dir + "\n\nPayagan ito, o pumili ng ibang folder.");
    }

    static int Prepare(string dir, string sid)
    {
        try
        {
            if (Resolve(dir) != dir) return 1;
            DirectoryInfo d = Directory.CreateDirectory(dir);
            DirectorySecurity ac = d.GetAccessControl();
            ac.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid), FileSystemRights.Modify, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            d.SetAccessControl(ac);
            return 0;
        }
        catch (Exception) { return 1; }
    }
    static string Version { get { Version v = Assembly.GetExecutingAssembly().GetName().Version; return v.Major + "." + v.Minor; } }

    [STAThread]
    static int Main(string[] args)
    {
        bool silent = Array.Exists(args, delegate(string a) { return a.Equals("/S", StringComparison.OrdinalIgnoreCase); });
        if (args.Length == 3 && args[0] == "/prepare") return Prepare(args[1], args[2]);
        string dir = Installed() ?? Usual;
        foreach (string a in args) if (a.StartsWith("/D=", StringComparison.OrdinalIgnoreCase)) dir = a.Substring(3);
        if (Array.IndexOf(args, "/update") >= 0) // started by Kantahan's own updater: same folder, then open it again
        {
            string at = Installed(), problem = null;
            if (at == null) return 1;
            try { Install(at, false, false, delegate { }); } catch (Exception e) { problem = e.Message; }
            try { Process.Start(Path.Combine(at, "Kantahan.exe"), "--updated"); } catch (Exception e) { problem = problem ?? e.Message; }
            if (problem != null) MessageBox.Show("Hindi natapos ang update:\n\n" + problem + "\n\nI-download at patakbuhin ang Kantahan-Setup.exe:\nhttps://github.com/P1-ng/kantahan/releases/latest", "Kantahan", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return problem == null ? 0 : 1;
        }
        if (silent) { try { Install(Resolve(dir), false, false, delegate { }); return 0; } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; } }
        Application.EnableVisualStyles();
        Application.Run(new SetupForm(dir));
        return 0;
    }

    static void StopRunning(string exe)
    {
        foreach (Process p in Process.GetProcessesByName("Kantahan"))
            try { if (string.Equals(p.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(5000); } } catch { }
    }

    public static void Install(string target, bool desktop, bool mayAskAdmin, Action<int> progress)
    {
        string exe = Path.Combine(target, "Kantahan.exe"), before = Installed();
        if (!CanWrite(target))
        {
            if (!mayAskAdmin) throw new Exception("No permission to write in " + target);
            PrepareAsAdmin(target);
        }
        StopRunning(exe);
        if (before != null) StopRunning(Path.Combine(before, "Kantahan.exe"));
        Thread.Sleep(700); // the server it was running ends with it
        // replace the program files; songs and settings live in %LOCALAPPDATA%\Kantahan and are never touched
        foreach (string d in new[] { "app", "node" }) { string f = Path.Combine(target, d); if (Directory.Exists(f)) Directory.Delete(f, true); }
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (ZipArchive z = new ZipArchive(s, ZipArchiveMode.Read))
        {
            int n = 0;
            foreach (ZipArchiveEntry e in z.Entries)
            {
                string to = Path.GetFullPath(Path.Combine(target, e.FullName.Replace('/', '\\')));
                if (!to.StartsWith(target + "\\", StringComparison.OrdinalIgnoreCase)) throw new Exception("Bad path in package: " + e.FullName);
                if (e.FullName.EndsWith("/") || e.FullName.EndsWith("\\")) { Directory.CreateDirectory(to); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(to));
                e.ExtractToFile(to, true);
                progress(++n * 100 / z.Entries.Count);
            }
        }
        Shortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppName + ".lnk"), exe);
        if (desktop) Shortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), AppName + ".lnk"), exe);
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            k.SetValue("DisplayName", AppName); k.SetValue("DisplayVersion", Version); k.SetValue("Publisher", "Ping");
            k.SetValue("DisplayIcon", exe); k.SetValue("InstallLocation", target);
            k.SetValue("UninstallString", "\"" + exe + "\" --uninstall"); k.SetValue("QuietUninstallString", "\"" + exe + "\" --uninstall --quiet");
            k.SetValue("URLInfoAbout", "https://github.com/P1-ng/kantahan"); k.SetValue("NoModify", 1); k.SetValue("NoRepair", 1); k.SetValue("EstimatedSize", 100000);
        }
        // moved to another folder: take the old program files away (only what the installer put there; songs and settings live elsewhere)
        if (before != null && !string.Equals(before, target, StringComparison.OrdinalIgnoreCase))
        {
            foreach (string d in new[] { "app", "node" }) try { Directory.Delete(Path.Combine(before, d), true); } catch { }
            foreach (string f in new[] { "Kantahan.exe", "LICENSE.md", "THIRD-PARTY-NOTICES.md", "README.txt" }) try { File.Delete(Path.Combine(before, f)); } catch { }
            try { Directory.Delete(before); } catch { } // only if empty
        }
    }

    static void Shortcut(string lnk, string exe)
    {
        Type t = Type.GetTypeFromProgID("WScript.Shell");
        object shell = Activator.CreateInstance(t);
        object s = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
        Type st = s.GetType();
        st.InvokeMember("TargetPath", BindingFlags.SetProperty, null, s, new object[] { exe });
        st.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, s, new object[] { Path.GetDirectoryName(exe) });
        st.InvokeMember("Description", BindingFlags.SetProperty, null, s, new object[] { "Home karaoke" });
        st.InvokeMember("Save", BindingFlags.InvokeMethod, null, s, null);
    }

    class SetupForm : Form
    {
        readonly Button go = new Button(), close = new Button(), browse = new Button();
        readonly CheckBox desk = new CheckBox();
        readonly TextBox folder = new TextBox();
        readonly ProgressBar bar = new ProgressBar();
        readonly Label text = new Label(), folderLabel = new Label(), note = new Label();
        readonly TableLayoutPanel pick = new TableLayoutPanel();
        string target;
        bool done;

        // every row is as tall as its text, and the window as tall as its rows, so nothing is cut off at any display scaling
        public SetupForm(string dir)
        {
            Text = "Kantahan " + Setup.Version + " Setup";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Font = new Font("Segoe UI", 10f);
            float dpi; using (Graphics g = CreateGraphics()) dpi = g.DpiX / 96f;
            Func<int, int> px = delegate(int v) { return (int)Math.Round(v * dpi); };
            int wide = px(520);
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen;
            AutoSize = true; AutoSizeMode = AutoSizeMode.GrowAndShrink;
            BackColor = Color.FromArgb(20, 11, 38); ForeColor = Color.White;

            TableLayoutPanel rows = new TableLayoutPanel();
            rows.ColumnCount = 1; rows.AutoSize = true; rows.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            rows.Padding = new Padding(px(28), px(22), px(28), px(24));
            rows.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, wide));

            Label title = new Label(); title.Text = "Kantahan"; title.Font = new Font("Segoe UI", 26f, FontStyle.Bold); title.ForeColor = Color.FromArgb(255, 207, 51);
            title.AutoSize = true; title.Margin = new Padding(0, 0, 0, px(6));
            foreach (Label l in new[] { text, folderLabel, note }) { l.AutoSize = true; l.MaximumSize = new Size(wide, 0); }
            text.Text = "Home karaoke: ang TV ang stage, ang mga phone ang remote."; text.Margin = new Padding(0, 0, 0, px(22));
            folderLabel.Text = "Saan i-install:"; folderLabel.Margin = new Padding(0, 0, 0, px(6));

            pick.ColumnCount = 2; pick.AutoSize = true; pick.AutoSizeMode = AutoSizeMode.GrowAndShrink; pick.Dock = DockStyle.Fill; pick.Margin = new Padding(0, 0, 0, px(8));
            pick.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100)); pick.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            folder.Text = dir; folder.Anchor = AnchorStyles.Left | AnchorStyles.Right; folder.Margin = new Padding(0, 0, px(10), 0);
            browse.Text = "Browse..."; pick.Controls.Add(folder, 0, 0); pick.Controls.Add(browse, 1, 0);

            note.Text = "Para sa user na ito lang. Hihingi lang ng admin kung kailangan ng folder. Hindi magagalaw ang mga kanta at settings mo.";
            note.ForeColor = Color.FromArgb(180, 170, 205); note.Margin = new Padding(0, 0, 0, px(18));
            desk.Text = "Maglagay ng shortcut sa Desktop"; desk.Checked = true; desk.AutoSize = true; desk.Margin = new Padding(px(2), 0, 0, px(4));
            bar.Dock = DockStyle.Fill; bar.Height = px(20); bar.Margin = new Padding(0, px(4), 0, px(4)); bar.Visible = false;

            FlowLayoutPanel acts = new FlowLayoutPanel(); acts.FlowDirection = FlowDirection.RightToLeft; acts.AutoSize = true; acts.WrapContents = false; acts.Dock = DockStyle.Fill; acts.Margin = new Padding(0, px(22), 0, 0);
            go.Text = "Install"; close.Text = "Cancel";
            acts.Controls.Add(close); acts.Controls.Add(go);
            foreach (Button b in new[] { go, close, browse })
            {
                b.FlatStyle = FlatStyle.Flat; b.BackColor = Color.FromArgb(45, 30, 75); b.AutoSize = true; b.MinimumSize = new Size(px(b == browse ? 90 : 110), px(b == browse ? 30 : 38));
                b.Margin = new Padding(b == browse ? 0 : px(10), 0, 0, 0);
            }
            go.BackColor = Color.FromArgb(255, 207, 51); go.ForeColor = Color.Black;

            rows.Controls.AddRange(new Control[] { title, text, folderLabel, pick, note, desk, bar, acts });
            Controls.Add(rows);
            AcceptButton = go; ActiveControl = go;
            close.Click += delegate { Close(); };
            go.Click += OnGo;
            browse.Click += delegate
            {
                using (FolderBrowserDialog d = new FolderBrowserDialog())
                {
                    d.Description = "Saan i-install ang Kantahan?";
                    string at = folder.Text; while (!string.IsNullOrEmpty(at) && !Directory.Exists(at)) at = Path.GetDirectoryName(at);
                    if (!string.IsNullOrEmpty(at)) d.SelectedPath = at;
                    if (d.ShowDialog(this) != DialogResult.OK) return;
                    try { folder.Text = Resolve(d.SelectedPath); } catch (Exception x) { MessageBox.Show(this, x.Message, "Kantahan"); }
                }
            };
        }

        void Picking(bool on) { foreach (Control c in new Control[] { folderLabel, pick, note, desk }) c.Visible = on; bar.Visible = !on; }

        void OnGo(object s, EventArgs e)
        {
            if (done) { Process.Start(Path.Combine(target, "Kantahan.exe")); Close(); return; }
            try { target = Resolve(folder.Text); } catch (Exception x) { MessageBox.Show(this, x.Message, "Kantahan"); return; }
            folder.Text = target;
            go.Enabled = close.Enabled = false; Picking(false); ControlBox = false;
            text.Text = "Ini-install sa:\n" + target;
            bool wantDesk = desk.Checked;
            Thread t = new Thread(delegate()
            {
                Exception bad = null;
                try { Install(target, wantDesk, true, delegate(int p) { BeginInvoke((Action)delegate { bar.Value = Math.Min(100, p); }); }); } catch (Exception x) { bad = x; }
                BeginInvoke((Action)delegate
                {
                    ControlBox = true; close.Enabled = go.Enabled = true; close.Text = "Isara";
                    if (bad != null) { Picking(true); go.Text = "Subukan ulit"; text.Text = "Hindi natapos ang pag-install:\n" + bad.Message; return; }
                    done = true; bar.Visible = false; go.Text = "Buksan";
                    text.Text = "Tapos na!\n\nSa unang bukas, itatanong ng Windows kung puwedeng gumamit ng network ang Node.js. Piliin ang Private networks para makasali ang mga phone.";
                });
            });
            t.SetApartmentState(ApartmentState.STA); t.Start();
        }
    }
}

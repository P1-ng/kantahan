// Kantahan-Setup.exe: installs Kantahan for the current Windows user (no admin rights needed).
// The app itself is embedded as payload.zip. Silent install: Kantahan-Setup.exe /S
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

static class Setup
{
    static readonly string Target = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Kantahan");
    static string Version { get { Version v = Assembly.GetExecutingAssembly().GetName().Version; return v.Major + "." + v.Minor; } }

    [STAThread]
    static int Main(string[] args)
    {
        bool silent = Array.Exists(args, delegate(string a) { return a.Equals("/S", StringComparison.OrdinalIgnoreCase); });
        if (silent) { try { Install(false, delegate { }); return 0; } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; } }
        Application.EnableVisualStyles();
        Application.Run(new SetupForm());
        return 0;
    }

    public static void Install(bool desktop, Action<int> progress)
    {
        string exe = Path.Combine(Target, "Kantahan.exe");
        foreach (Process p in Process.GetProcessesByName("Kantahan"))
            try { if (string.Equals(p.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(5000); } } catch { }
        Thread.Sleep(700); // the server it was running ends with it
        Directory.CreateDirectory(Target);
        // replace the program files; songs and settings live in %LOCALAPPDATA%\Kantahan and are never touched
        foreach (string d in new[] { "app", "node" }) { string f = Path.Combine(Target, d); if (Directory.Exists(f)) Directory.Delete(f, true); }
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (ZipArchive z = new ZipArchive(s, ZipArchiveMode.Read))
        {
            int n = 0;
            foreach (ZipArchiveEntry e in z.Entries)
            {
                string to = Path.GetFullPath(Path.Combine(Target, e.FullName.Replace('/', '\\')));
                if (!to.StartsWith(Target + "\\", StringComparison.OrdinalIgnoreCase)) throw new Exception("Bad path in package: " + e.FullName);
                if (e.FullName.EndsWith("/") || e.FullName.EndsWith("\\")) { Directory.CreateDirectory(to); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(to));
                e.ExtractToFile(to, true);
                progress(++n * 100 / z.Entries.Count);
            }
        }
        Shortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Kantahan.lnk"), exe);
        if (desktop) Shortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Kantahan.lnk"), exe);
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\Kantahan"))
        {
            k.SetValue("DisplayName", "Kantahan"); k.SetValue("DisplayVersion", Version); k.SetValue("Publisher", "Ping");
            k.SetValue("DisplayIcon", exe); k.SetValue("InstallLocation", Target);
            k.SetValue("UninstallString", "\"" + exe + "\" --uninstall"); k.SetValue("QuietUninstallString", "\"" + exe + "\" --uninstall --quiet");
            k.SetValue("URLInfoAbout", "https://github.com/P1-ng/kantahan"); k.SetValue("NoModify", 1); k.SetValue("NoRepair", 1); k.SetValue("EstimatedSize", 100000);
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
        readonly Button go = new Button(), close = new Button();
        readonly CheckBox desk = new CheckBox();
        readonly ProgressBar bar = new ProgressBar();
        readonly Label text = new Label();
        bool done;

        public SetupForm()
        {
            Text = "Kantahan " + Setup.Version + " Setup";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Font = new Font("Segoe UI", 10f);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(460, 250);
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(20, 11, 38); ForeColor = Color.White;
            Label title = new Label(); title.Text = "Kantahan"; title.Font = new Font("Segoe UI", 24f, FontStyle.Bold); title.ForeColor = Color.FromArgb(255, 207, 51); title.SetBounds(20, 12, 420, 48);
            text.Text = "Home karaoke: ang TV ang stage, ang mga phone ang remote.\n\nI-install sa: " + Target + "\n(para sa user na ito lang; hindi kailangan ng admin)"; text.SetBounds(24, 64, 412, 82);
            desk.Text = "Maglagay ng shortcut sa Desktop"; desk.Checked = true; desk.SetBounds(26, 150, 400, 26);
            bar.SetBounds(26, 152, 408, 20); bar.Visible = false;
            go.Text = "Install"; go.SetBounds(236, 200, 100, 34); close.Text = "Cancel"; close.SetBounds(344, 200, 90, 34);
            foreach (Button b in new[] { go, close }) { b.FlatStyle = FlatStyle.Flat; b.BackColor = Color.FromArgb(45, 30, 75); }
            go.BackColor = Color.FromArgb(255, 207, 51); go.ForeColor = Color.Black;
            Controls.AddRange(new Control[] { title, text, desk, bar, go, close });
            AcceptButton = go;
            close.Click += delegate { Close(); };
            go.Click += OnGo;
        }

        void OnGo(object s, EventArgs e)
        {
            if (done) { Process.Start(Path.Combine(Target, "Kantahan.exe")); Close(); return; }
            go.Enabled = close.Enabled = false; desk.Visible = false; bar.Visible = true; ControlBox = false;
            bool wantDesk = desk.Checked;
            Thread t = new Thread(delegate()
            {
                Exception bad = null;
                try { Install(wantDesk, delegate(int p) { BeginInvoke((Action)delegate { bar.Value = Math.Min(100, p); }); }); } catch (Exception x) { bad = x; }
                BeginInvoke((Action)delegate
                {
                    ControlBox = true; close.Enabled = go.Enabled = true; close.Text = "Isara";
                    if (bad != null) { bar.Visible = false; desk.Visible = true; go.Text = "Subukan ulit"; text.Text = "Hindi natapos ang pag-install:\n" + bad.Message; return; }
                    done = true; go.Text = "Buksan";
                    text.Text = "Tapos na!\n\nSa unang bukas, itatanong ng Windows kung puwedeng gumamit ng network ang Node.js. Piliin ang Private networks para makasali ang mga phone.";
                });
            });
            t.SetApartmentState(ApartmentState.STA); t.Start();
        }
    }
}

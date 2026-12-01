using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Branchline.Workspace;

internal sealed class WorkspaceForm : Form
{
    private readonly WebView2 browser = new() { Dock = DockStyle.Fill };
    private readonly ToolStripButton back = new("Back");
    private readonly ToolStripButton forward = new("Forward");
    private readonly ToolStripButton reload = new("Reload");
    private readonly ToolStripButton home = new("Home");
    private readonly ToolStripButton external = new("R6 local bundle") { Enabled = false };

    public WorkspaceForm()
    {
        Text = "Branchline Workspace R6 — Test Only";
        Width = 1280;
        Height = 820;
        MinimumSize = new System.Drawing.Size(380, 500);
        StartPosition = FormStartPosition.CenterScreen;

        var tools = new ToolStrip
        {
            Dock = DockStyle.Top,
            GripStyle = ToolStripGripStyle.Hidden
        };
        tools.Items.AddRange(new ToolStripItem[]
        {
            back, forward, reload, new ToolStripSeparator(), home,
            new ToolStripSeparator(), external
        });
        Controls.Add(browser);
        Controls.Add(tools);

        back.Click += (_, _) => { if (browser.CanGoBack) browser.GoBack(); };
        forward.Click += (_, _) => { if (browser.CanGoForward) browser.GoForward(); };
        reload.Click += (_, _) => browser.CoreWebView2?.Reload();
        home.Click += (_, _) => browser.CoreWebView2?.Navigate(WorkspaceNavigationPolicy.HomeUrl);
        Shown += async (_, _) => await StartBrowserAsync();
        RefreshButtons();
    }

    private async Task StartBrowserAsync()
    {
        try
        {
            // Use the dedicated R6 LAB profile,
            // while remaining isolated from the original production installation.
            // Never migrate or clear a user's existing
            // production WebView2/browser profile during this release candidate.
            var profile = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Branchline", "WorkspaceR6Lab", "WebView2");
            Directory.CreateDirectory(profile);
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: profile);
            await browser.EnsureCoreWebView2Async(environment);
            // This is the dedicated R6 profile only. Remove obsolete HTTP cache
            // and service-worker registrations; preserve IndexedDB, local storage,
            // cookies and user-created local projects.
            await browser.CoreWebView2.Profile.ClearBrowsingDataAsync(
                CoreWebView2BrowsingDataKinds.ServiceWorkers |
                CoreWebView2BrowsingDataKinds.DiskCache |
                CoreWebView2BrowsingDataKinds.CacheStorage);
            await browser.CoreWebView2.CallDevToolsProtocolMethodAsync("Network.enable", "{}");
            await browser.CoreWebView2.CallDevToolsProtocolMethodAsync("Network.setBypassServiceWorker", "{\"bypass\":true}");
            // Prevent the bundled web/PWA scripts from registering new workers.
            // Dedicated workers (e.g. PDF processing) remain available.
            await browser.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                "try { if (navigator.serviceWorker) Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.reject(new Error('R6 bundled mode: service workers disabled')) }); } catch (_) {}");


            // The bundled application snapshot, not the live staging website, supplies all application documents.
            var bundle = Path.Combine(AppContext.BaseDirectory, "r6-web");
            if (!File.Exists(Path.Combine(bundle, "branchline", "apps", "persistent", "index.html")))
                throw new InvalidOperationException("R6 application bundle is missing.");
            browser.CoreWebView2.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            browser.CoreWebView2.WebResourceRequested += (_, args) => R6LocalBundle.Handle(environment, args, bundle);
            browser.CoreWebView2.Settings.AreDevToolsEnabled = false;
            browser.CoreWebView2.NavigationStarting += (_, args) =>
            {
                // Reject non-lab navigation; never launch production from the lab.
                if (!WorkspaceNavigationPolicy.IsInternalAppUrl(args.Uri))
                {
                    args.Cancel = true;
                    // Never launch production or unapproved app routes from the lab.
                    System.Diagnostics.Debug.WriteLine("Blocked non-lab navigation.");
                }
            };
            browser.CoreWebView2.NewWindowRequested += (_, args) =>
            {
                // Only real app routes remain in the unified window. Unrelated
                // popups (including provider consent) retain WebView2 behavior.
                if (!WorkspaceNavigationPolicy.IsInternalAppUrl(args.Uri)) { args.Handled = true; return; }
                args.Handled = true;
                browser.CoreWebView2.Navigate(args.Uri);
            };
            browser.NavigationCompleted += (_, _) => RefreshButtons();
            browser.CoreWebView2.HistoryChanged += (_, _) => RefreshButtons();
            browser.CoreWebView2.DocumentTitleChanged += (_, _) =>
            {
                var title = browser.CoreWebView2.DocumentTitle;
                Text = string.IsNullOrWhiteSpace(title)
                    ? "Branchline Workspace R6 — Test Only"
                    : title + " — Branchline Workspace R6 — Test Only";
            };
            browser.CoreWebView2.Navigate(WorkspaceNavigationPolicy.HomeUrl);
            RefreshButtons();
        }
        catch (Exception ex)
        {
            var choice = MessageBox.Show(
                this,
                "Branchline Workspace R6 — Test Only could not start its embedded browser.\n\n" +
                "Install or repair Microsoft Edge WebView2 Runtime, then reopen this preview.\n\n" +
                "Technical detail: " + ex.GetType().Name + ": " + ex.Message + "\n\nOpen Microsoft's WebView2 page?",
                "Workspace browser unavailable",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning);
            if (choice == DialogResult.Yes)
                OpenExternal("https://developer.microsoft.com/microsoft-edge/webview2/");
        }
    }

    private void RefreshButtons()
    {
        back.Enabled = browser.CanGoBack;
        forward.Enabled = browser.CanGoForward;
        reload.Enabled = browser.CoreWebView2 != null;
        home.Enabled = browser.CoreWebView2 != null;
    }

    private static void OpenExternal(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var destination) ||
            (destination.Scheme != Uri.UriSchemeHttps &&
             destination.Scheme != Uri.UriSchemeHttp))
            return;
        try
        {
            Process.Start(new ProcessStartInfo(destination.AbsoluteUri)
            {
                UseShellExecute = true
            });
        }
        catch (Exception)
        {
            MessageBox.Show("Could not open the system browser.", "Branchline Workspace",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }
}

using System;
using System.IO;
using System.Text;
using Microsoft.Web.WebView2.Core;

namespace Branchline.Workspace;

internal static class R6LocalBundle
{
    private const string Host = "branchline-staging.github.io";
    private const string Backend = "rlfdvmiqkbitetatxkju.supabase.co";
    private const string Isolation = "Content-Security-Policy: connect-src 'self' https://rlfdvmiqkbitetatxkju.supabase.co; object-src 'none'; base-uri 'self'\r\n";
    public static void Handle(CoreWebView2Environment environment, CoreWebView2WebResourceRequestedEventArgs args, string root)
    {
        void Reject(int code, string reason) => args.Response = environment.CreateWebResourceResponse(
            new MemoryStream(Encoding.UTF8.GetBytes(reason)), code, reason, "Content-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\n");
        if (!Uri.TryCreate(args.Request.Uri, UriKind.Absolute, out var uri))
        {
            Reject(403, "Blocked");
            return;
        }
        if (uri.Scheme == "data" || uri.Scheme == "blob" || uri.Scheme == "about") return;
        if (uri.Scheme != "https" || uri.Port != 443 || uri.UserInfo.Length != 0)
        {
            Reject(403, "Blocked");
            return;
        }
        // The lab can only call the isolated Supabase API. No external website,
        // OAuth provider or production database requests are permitted.
        if (uri.Host.Equals(Backend, StringComparison.OrdinalIgnoreCase)) return;
        if (!uri.Host.Equals(Host, StringComparison.OrdinalIgnoreCase) ||
            args.Request.Method != "GET" && args.Request.Method != "HEAD")
        {
            Reject(403, "Blocked");
            return;
        }
        try
        {
            var relative = Uri.UnescapeDataString(uri.AbsolutePath).TrimStart('/');
            if (relative.Contains('\\') || relative.Contains(':') ||
                Array.Exists(relative.Split('/'), p => p == ".." || p == "."))
            {
                Reject(403, "Blocked"); return;
            }
            var basePath = Path.GetFullPath(root) + Path.DirectorySeparatorChar;
            var path = Path.GetFullPath(Path.Combine(basePath, relative));
            if (!path.StartsWith(basePath, StringComparison.OrdinalIgnoreCase)) { Reject(403, "Blocked"); return; }
            if (Directory.Exists(path)) path = Path.Combine(path, "index.html");
            if (!File.Exists(path)) { Reject(404, "Not Found"); return; }
            string mime = Path.GetExtension(path).ToLowerInvariant() switch
            {
                ".html" => "text/html; charset=utf-8", ".js" or ".mjs" => "text/javascript; charset=utf-8",
                ".css" => "text/css; charset=utf-8", ".json" or ".webmanifest" => "application/json; charset=utf-8",
                ".txt" => "text/plain; charset=utf-8", ".svg" => "image/svg+xml", ".png" => "image/png",
                ".jpg" or ".jpeg" => "image/jpeg", ".webp" => "image/webp", ".gif" => "image/gif",
                ".woff2" => "font/woff2", ".woff" => "font/woff", ".wasm" => "application/wasm",
                ".pdf" => "application/pdf", ".ico" => "image/x-icon", _ => "application/octet-stream"
            };
            args.Response = environment.CreateWebResourceResponse(
                args.Request.Method == "HEAD" ? new MemoryStream() : File.OpenRead(path), 200, "OK",
                "Content-Type: " + mime + "\r\nCache-Control: no-store\r\n" + Isolation);
        }
        catch (Exception) { Reject(404, "Not Found"); }
    }
}

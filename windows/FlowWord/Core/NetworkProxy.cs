using System.Collections.Concurrent;
using System.Net;
using System.Text.Json.Nodes;

namespace FlowWord.Core;

// NetworkProxy 替学习引擎发出模型请求：只放行用户授权过的域名，不跟随跳转，响应超过 2MB 拒收，可随时取消
internal sealed class NetworkProxy
{
    private readonly HttpClient client = new(new SocketsHttpHandler { AllowAutoRedirect = false, AutomaticDecompression = DecompressionMethods.All, PooledConnectionLifetime = TimeSpan.FromMinutes(5) }) { Timeout = TimeSpan.FromSeconds(100) };
    private readonly ConcurrentDictionary<string, CancellationTokenSource> flights = new();
    public const string BridgeOrigin = "http://127.0.0.1:17863";

    // Origin 把地址规范成 scheme://host[:port]，与网页 URL.origin 一致
    public static string Origin(Uri uri) => uri.GetLeftPart(UriPartial.Authority).TrimEnd('/');

    // Authorize 记住 value 中的服务域名，只接受 HTTPS 或本机 Codex 桥接
    public static async Task<bool> Authorize(JsonNode? value, SettingsStore settings)
    {
        if (value is not JsonArray list || list.Count > 5) throw new InvalidOperationException("授权地址无效");
        var origins = new List<string>();
        foreach (var item in list)
        {
            var text = item?.GetValue<string>() ?? "";
            var uri = new Uri(System.Text.RegularExpressions.Regex.Replace(text, "/\\*$", ""));
            var origin = Origin(uri);
            if (uri.Scheme != "https" && origin != BridgeOrigin) throw new InvalidOperationException("仅支持 HTTPS 或本机 CLI 桥接");
            origins.Add(origin);
        }
        var current = settings.Get("authorizedOrigins") as JsonArray ?? new JsonArray();
        var merged = new HashSet<string>(current.Select(node => node?.GetValue<string>() ?? "")) { };
        foreach (var origin in origins) merged.Add(origin);
        await settings.Set("authorizedOrigins", new JsonArray(merged.Where(item => item.Length > 0).Select(item => (JsonNode)JsonValue.Create(item)!).ToArray()));
        return true;
    }

    // Fetch 执行引擎请求，value 含 url、method、headers、body 与 id，owner 用来区分不同页面的同名请求
    public async Task<JsonObject> Fetch(JsonObject value, string owner, SettingsStore settings)
    {
        var uri = new Uri(value["url"]!.GetValue<string>());
        var origin = Origin(uri);
        var authorized = (settings.Get("authorizedOrigins") as JsonArray)?.Any(node => node?.GetValue<string>() == origin) == true;
        var method = value["method"]?.GetValue<string>() ?? "GET";
        var body = value["body"]?.GetValue<string>();
        if (!authorized || !string.IsNullOrEmpty(uri.UserInfo) || (method != "GET" && method != "POST") || (body?.Length ?? 0) > 100000) throw new InvalidOperationException("此接口尚未授权");
        var key = owner + ":" + value["id"]?.ToString();
        using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(100));
        flights[key] = cancel;
        try
        {
            using var request = new HttpRequestMessage(new HttpMethod(method), uri);
            if (body is not null) request.Content = new StringContent(body);
            if (value["headers"] is JsonObject headers)
                foreach (var (name, header) in headers)
                {
                    var text = header?.ToString() ?? "";
                    if (name.Equals("content-type", StringComparison.OrdinalIgnoreCase)) { if (request.Content is not null) request.Content.Headers.ContentType = System.Net.Http.Headers.MediaTypeHeaderValue.Parse(text); }
                    else if (!request.Headers.TryAddWithoutValidation(name, text)) request.Content?.Headers.TryAddWithoutValidation(name, text);
                }
            if (origin == BridgeOrigin) { request.Headers.Remove("Origin"); request.Headers.TryAddWithoutValidation("Origin", "flowword://desktop"); }
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel.Token);
            await using var stream = await response.Content.ReadAsStreamAsync(cancel.Token);
            using var buffer = new MemoryStream();
            var chunk = new byte[16384]; int read;
            while ((read = await stream.ReadAsync(chunk, cancel.Token)) > 0) { buffer.Write(chunk, 0, read); if (buffer.Length > 2_000_000) throw new InvalidOperationException("接口返回内容超过上限"); }
            var responseHeaders = new JsonObject();
            foreach (var header in response.Headers.Concat(response.Content.Headers)) responseHeaders[header.Key.ToLowerInvariant()] = string.Join(", ", header.Value);
            return new JsonObject { ["status"] = (int)response.StatusCode, ["body"] = System.Text.Encoding.UTF8.GetString(buffer.ToArray()), ["headers"] = responseHeaders };
        }
        catch (OperationCanceledException) { throw new InvalidOperationException("请求已取消或超时"); }
        catch (HttpRequestException error) { throw new InvalidOperationException($"无法连接到 {origin}，请检查接口地址和网络（{error.Message}）"); }
        finally { flights.TryRemove(key, out _); }
    }

    // Cancel 取消 owner 页面编号为 id 的请求
    public void Cancel(string owner, string id) { if (flights.TryGetValue(owner + ":" + id, out var source)) source.Cancel(); }
}

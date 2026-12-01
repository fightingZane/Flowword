using System.Collections.Concurrent;
using System.Net;
using System.Net.Security;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace FlowWord.Core;

// NetworkProxy 替学习引擎发出模型请求：只放行用户授权过的域名，不跟随跳转，响应超过 2MB 拒收，可随时取消
internal sealed class NetworkProxy
{
    private readonly HttpClient client = new(CreateHandler()) { Timeout = TimeSpan.FromSeconds(100) };
    private readonly ConcurrentDictionary<string, CancellationTokenSource> flights = new();
    private const int MaxResponseBytes = 2_000_000;
    public const string BridgeOrigin = "http://127.0.0.1:17863";

    // CreateHandler 只有隔离测试显式指定证书时，才接受回环夹具的固定测试证书
    private static HttpMessageHandler CreateHandler()
    {
        var pin = TestHooks.Enabled ? Environment.GetEnvironmentVariable("FLOWWORD_NATIVE_TEST_CERT_SHA256") : null;
        if (pin is { Length: 64 } && pin.All(Uri.IsHexDigit))
            return new HttpClientHandler
            {
                AllowAutoRedirect = false,
                AutomaticDecompression = DecompressionMethods.All,
                ServerCertificateCustomValidationCallback = (request, certificate, _, errors) =>
                    errors == SslPolicyErrors.None || request.RequestUri?.IsLoopback == true &&
                    certificate?.GetCertHashString(HashAlgorithmName.SHA256).Equals(pin, StringComparison.OrdinalIgnoreCase) == true,
            };
        return new SocketsHttpHandler { AllowAutoRedirect = false, AutomaticDecompression = DecompressionMethods.All, PooledConnectionLifetime = TimeSpan.FromMinutes(5) };
    }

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
    public async Task<JsonObject> Fetch(JsonObject value, string owner, SettingsStore settings, Action<JsonObject> send)
    {
        var uri = new Uri(value["url"]!.GetValue<string>());
        var origin = Origin(uri);
        var authorized = (settings.Get("authorizedOrigins") as JsonArray)?.Any(node => node?.GetValue<string>() == origin) == true;
        var method = value["method"]?.GetValue<string>() ?? "GET";
        var body = value["body"]?.GetValue<string>();
        if (!authorized || !string.IsNullOrEmpty(uri.UserInfo) || (method != "GET" && method != "POST") || (body?.Length ?? 0) > 100000) throw new InvalidOperationException("此接口尚未授权");
        var id = value["id"]?.ToString() ?? "";
        var key = owner + ":" + id;
        var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(100));
        if (!flights.TryAdd(key, cancel)) { cancel.Dispose(); throw new InvalidOperationException("请求编号重复"); }
        HttpResponseMessage? response = null;
        var streaming = false;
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
            response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel.Token);
            var responseHeaders = new JsonObject();
            foreach (var header in response.Headers.Concat(response.Content.Headers)) responseHeaders[header.Key.ToLowerInvariant()] = string.Join(", ", header.Value);
            var result = new JsonObject { ["status"] = (int)response.StatusCode, ["headers"] = responseHeaders };
            if (value["stream"]?.GetValue<bool>() == true && response.IsSuccessStatusCode && (int)response.StatusCode is not (204 or 205))
            {
                streaming = true;
                _ = Task.Run(() => Pump(response, key, id, cancel, send));
                result["stream"] = true;
                return result;
            }
            await using var stream = await response.Content.ReadAsStreamAsync(cancel.Token);
            using var buffer = new MemoryStream();
            var chunk = new byte[16384]; int read;
            while ((read = await stream.ReadAsync(chunk, cancel.Token)) > 0) { buffer.Write(chunk, 0, read); if (buffer.Length > MaxResponseBytes) throw new InvalidOperationException("接口返回内容超过上限"); }
            result["body"] = Encoding.UTF8.GetString(buffer.ToArray());
            return result;
        }
        catch (OperationCanceledException) { throw new InvalidOperationException("请求已取消或超时"); }
        catch (HttpRequestException error) { throw new InvalidOperationException($"无法连接到 {origin}，请检查接口地址和网络（{error.Message}）"); }
        finally { if (!streaming) { response?.Dispose(); flights.TryRemove(key, out _); cancel.Dispose(); } }
    }

    // Pump 读取已返回响应头的正文，保留跨分块的 UTF-8 字节，只向请求页面发送正文和结束事件
    private async Task Pump(HttpResponseMessage response, string key, string id, CancellationTokenSource cancel, Action<JsonObject> send)
    {
        var end = new JsonObject { ["id"] = id };
        try
        {
            await using var stream = await response.Content.ReadAsStreamAsync(cancel.Token);
            var bytes = new byte[16384];
            var chars = new char[Encoding.UTF8.GetMaxCharCount(bytes.Length) + 8];
            var decoder = Encoding.UTF8.GetDecoder();
            var total = 0;
            int read;
            do
            {
                read = await stream.ReadAsync(bytes, cancel.Token);
                total += read;
                if (total > MaxResponseBytes) throw new InvalidOperationException("接口返回内容超过上限");
                var length = decoder.GetChars(bytes, 0, read, chars, 0, flush: read == 0);
                if (length > 0) send(new JsonObject { ["netChunk"] = new JsonObject { ["id"] = id, ["text"] = new string(chars, 0, length) } });
            } while (read > 0);
        }
        catch (OperationCanceledException) { end["error"] = "请求已取消或超时"; }
        catch (InvalidOperationException error) { end["error"] = error.Message; }
        catch (Exception) { end["error"] = "接口响应中断，请重试"; }
        finally { response.Dispose(); flights.TryRemove(key, out _); cancel.Dispose(); }
        send(new JsonObject { ["netEnd"] = end });
    }

    // Cancel 取消 owner 页面编号为 id 的请求
    public void Cancel(string owner, string id)
    {
        if (!flights.TryGetValue(owner + ":" + id, out var source)) return;
        try { source.Cancel(); } catch (ObjectDisposedException) { }
    }
}

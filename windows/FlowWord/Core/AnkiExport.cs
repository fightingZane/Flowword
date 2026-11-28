using System.Net.Http.Json;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace FlowWord.Core;

// AnkiExport 保存收藏小图，并只在开启集成时通过固定本机接口联系 AnkiConnect
internal static class AnkiExport
{
    public const string ConfigKey = "native.anki";
    public static readonly string[] FieldNames = ["词语", "原句", "译文", "语境释义", "来源", "图片", "备注"];
    private const int ImageLimit = 60 * 1024;
    private static readonly HttpClient client = new(new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(6) };
    private static readonly HashSet<string> actions = ["version", "deckNames", "modelNames", "modelFieldNames", "createDeck", "createModel", "findNotes", "notesInfo", "storeMediaFile", "addNote", "updateNoteFields"];
    private static readonly SemaphoreSlim gate = new(1, 1);
    public static JsonObject Options => App.Settings.Get(ConfigKey) as JsonObject ?? new JsonObject();
    public static bool Enabled => Options["enabled"]?.GetValue<bool>() == true;
    private static string MediaDirectory => Path.Combine(AppPaths.DataDir, "media");
    private static string PicturePath(string id) => Path.Combine(MediaDirectory, Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(id))) + ".jpg");

    // Request 只允许 Anki 专用命令访问回环地址；禁用时即刻拒绝后续调用
    public static async Task<JsonNode?> Request(string action, JsonNode? parameters = null)
    {
        var options = Options;
        if (options["enabled"]?.GetValue<bool>() != true) throw new InvalidOperationException("请先在设置中开启 Anki 集成。");
        if (!actions.Contains(action) || (parameters?.ToJsonString().Length ?? 0) > 100_000) throw new InvalidOperationException("Anki 请求无效");
        if (action == "storeMediaFile" && (parameters is not JsonObject payload || payload.Count != 2 || payload["data"] is null || payload["filename"] is null)) throw new InvalidOperationException("Anki 图片请求无效");
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(7));
            var request = new JsonObject { ["action"] = action, ["version"] = 6, ["params"] = parameters?.DeepClone() ?? new JsonObject() };
            if (options["key"]?.ToString() is { Length: > 0 } key) request["key"] = key;
            using var content = JsonContent.Create(request);
            using var message = new HttpRequestMessage(HttpMethod.Post, "http://127.0.0.1:8765") { Content = content };
            using var response = await client.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            response.EnsureSuccessStatusCode();
            await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token);
            using var buffer = new MemoryStream();
            var chunk = new byte[8192];
            int size;
            while ((size = await stream.ReadAsync(chunk, timeout.Token)) > 0)
            {
                if (buffer.Length + size > 2_000_000) throw new InvalidOperationException("Anki 返回内容超过上限");
                buffer.Write(chunk, 0, size);
            }
            buffer.Position = 0;
            if (JsonNode.Parse(buffer) is not JsonObject body || !body.ContainsKey("result")) throw new InvalidOperationException("AnkiConnect 响应格式无效");
            if (body["error"] is JsonNode error) throw new InvalidOperationException(error.ToString());
            return body["result"]?.DeepClone();
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException)
        {
            throw new InvalidOperationException("无法连接本机 AnkiConnect。请启动 Anki 并确认插件已安装。", error);
        }
    }

    // EncodePicture 缩小收藏截图并限制到 60 KB，原始截图不写盘
    public static async Task<byte[]?> EncodePicture(byte[] pixels, int width, int height)
    {
        using var image = SoftwareBitmap.CreateCopyFromBuffer(pixels.AsBuffer(), BitmapPixelFormat.Bgra8, width, height, BitmapAlphaMode.Premultiplied);
        foreach (var max in new[] { 760, 540, 360, 240 })
        {
            var factor = Math.Min(1, (double)max / Math.Max(width, height));
            using var stream = new InMemoryRandomAccessStream();
            var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.JpegEncoderId, stream,
                new BitmapPropertySet { ["ImageQuality"] = new BitmapTypedValue(0.68f, Windows.Foundation.PropertyType.Single) });
            encoder.SetSoftwareBitmap(image);
            encoder.BitmapTransform.ScaledWidth = (uint)Math.Max(1, Math.Round(width * factor));
            encoder.BitmapTransform.ScaledHeight = (uint)Math.Max(1, Math.Round(height * factor));
            encoder.BitmapTransform.InterpolationMode = BitmapInterpolationMode.Fant;
            await encoder.FlushAsync();
            if (stream.Size > ImageLimit) continue;
            using var reader = new DataReader(stream.GetInputStreamAt(0));
            var bytes = new byte[stream.Size];
            await reader.LoadAsync((uint)bytes.Length); reader.ReadBytes(bytes);
            return bytes;
        }
        return null;
    }

    // AfterSave 只有开启集成才保存截图，开启自动同步时调用与词本一致的导出入口
    public static async Task AfterSave(JsonObject entry, Func<Task<byte[]?>>? picture = null)
    {
        if (!Enabled || entry["id"]?.ToString() is not { Length: > 0 } id) return;
        await gate.WaitAsync();
        try
        {
            if (!Enabled) return;
            if (picture is not null && await picture() is { Length: > 0 and <= ImageLimit } bytes && Enabled)
            {
                Directory.CreateDirectory(MediaDirectory);
                var path = PicturePath(id);
                await File.WriteAllBytesAsync(path + ".tmp", bytes);
                File.Move(path + ".tmp", path, true);
            }
            if (Options["auto"]?.GetValue<bool>() == true)
            {
                var result = await Send(new[] { entry });
                if (result["ok"]?.GetValue<bool>() != true || result["failed"] is JsonArray { Count: > 0 })
                    App.Host.Balloon("Anki 自动同步", result["error"]?.ToString() ?? result["failed"]?[0]?["error"]?.ToString() ?? "请在单词本重试导出。");
            }
        }
        catch (Exception error) { App.Log(error); App.Host.Balloon("Anki", "已收藏词条，图片或自动同步失败。"); }
        finally { gate.Release(); }
    }

    public static async Task<JsonObject> Export(IReadOnlyList<JsonObject> entries)
    {
        await gate.WaitAsync();
        try { return await Send(entries); }
        finally { gate.Release(); }
    }

    private static async Task<JsonObject> Send(IReadOnlyList<JsonObject> entries)
    {
        if (!Enabled) return new JsonObject { ["ok"] = false, ["error"] = "Anki 集成未开启。可以先导出 CSV，或在设置中开启。" };
        var options = Options;
        var config = new JsonObject { ["deck"] = options["deck"]?.DeepClone() ?? JsonValue.Create("FlowWord"), ["model"] = options["model"]?.DeepClone() ?? JsonValue.Create("FlowWord"), ["fields"] = options["fields"]?.DeepClone() };
        var total = new JsonObject { ["ok"] = true, ["added"] = 0, ["updated"] = 0, ["failed"] = new JsonArray() };
        foreach (var group in entries.Chunk(5))
        {
            var rows = new JsonArray();
            foreach (var entry in group)
            {
                var row = new JsonObject { ["entry"] = entry.DeepClone() };
                var path = PicturePath(entry["id"]?.ToString() ?? "");
                if (File.Exists(path) && new FileInfo(path).Length <= ImageLimit) row["picture"] = Convert.ToBase64String(await File.ReadAllBytesAsync(path));
                rows.Add(row);
            }
            var result = await App.Engine.Send(new JsonObject { ["type"] = "DESKTOP_ANKI_EXPORT", ["rows"] = rows, ["config"] = config.DeepClone() });
            if (result["ok"]?.GetValue<bool>() != true)
            {
                total["ok"] = false;
                total["error"] = result["error"]?.DeepClone();
                return total;
            }
            foreach (var key in new[] { "added", "updated" }) total[key] = total[key]!.GetValue<int>() + (result[key]?.GetValue<int>() ?? 0);
            if (result["failed"] is JsonArray failed) foreach (var entry in failed) ((JsonArray)total["failed"]!).Add(entry?.DeepClone());
        }
        return total;
    }
}

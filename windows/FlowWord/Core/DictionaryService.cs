using System.Text.Json.Nodes;

namespace FlowWord.Core;

// DictionaryService 读取随包 ECDICT 词典分片，按前两个字母分片，最多缓存 8 片；完全离线
internal sealed class DictionaryService
{
    private readonly LinkedList<(string Prefix, JsonObject Shard)> cache = new();

    // Lookup 查找 word 的离线释义，未收录返回 null
    public JsonNode? Lookup(string word)
    {
        var normalized = string.Join(' ', (word ?? "").Normalize(System.Text.NormalizationForm.FormKC).Trim().ToLowerInvariant().Split(' ', StringSplitOptions.RemoveEmptyEntries));
        if (!System.Text.RegularExpressions.Regex.IsMatch(normalized, "^[a-z][a-z '\\-]{0,79}$")) return null;
        var prefix = new string(normalized.Take(2).Select(c => c is >= 'a' and <= 'z' ? c : '_').ToArray());
        var node = cache.First;
        while (node is not null && node.Value.Prefix != prefix) node = node.Next;
        JsonObject shard;
        if (node is not null) { cache.Remove(node); shard = node.Value.Shard; }
        else
        {
            var file = Path.Combine(AppPaths.WebDir, "dictionary", prefix + ".json");
            if (!File.Exists(file)) return null;
            shard = JsonNode.Parse(File.ReadAllText(file)) as JsonObject ?? new JsonObject();
            if (cache.Count >= 8) cache.RemoveLast();
        }
        cache.AddFirst((prefix, shard));
        return shard[normalized]?.DeepClone();
    }
}

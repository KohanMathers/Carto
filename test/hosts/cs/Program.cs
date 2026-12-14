using System.Text.Json;
using Carto.Generated;

var dir = args[0];
var fx = JsonDocument.Parse(File.ReadAllText(Path.Combine(dir, "fixture.json"))).RootElement;
var counts = new SortedDictionary<string, int>(StringComparer.Ordinal);
foreach (var r in fx.GetProperty("records").EnumerateArray())
{
    var type = r.GetProperty("type").GetString()!;
    CartoHost.Decode(type, r.GetProperty("value"));
    counts[type] = counts.GetValueOrDefault(type) + 1;
}

var line = (Line)CartoHost.Decode("game.cast.Line", JsonDocument.Parse(
    """{"$type":"game.cast.Line","speaker":{"$ref":"game.cast.greta"},"text":{"$text":"t","args":{"n":1}},"mood":{"$enum":"game.cast.Mood","v":"happy"}}""").RootElement);
if (line.Speaker.RefId != "game.cast.greta" || line.Mood != Mood.Happy || line.Text.Id != "t") throw new Exception("Line decoded wrongly: " + line);
var roundTrip = JsonSerializer.Serialize(line, CartoHost.Options);
if (!roundTrip.Contains("\"$enum\":\"game.cast.Mood\"") || !roundTrip.Contains("\"$ref\":\"game.cast.greta\"")) throw new Exception("bad round trip: " + roundTrip);
try
{
    CartoHost.Decode("game.cast.Line", JsonDocument.Parse("""{"speaker":{"$ref":"x"},"text":"t","mood":"furious"}""").RootElement);
    throw new Exception("a bad enum variant must be rejected");
}
catch (JsonException) { }

var impl = new Impl();
var calls = fx.GetProperty("calls");
foreach (var c in calls.EnumerateArray())
{
    var result = CartoHost.Call(impl, c.GetProperty("name").GetString()!, c.GetProperty("args").EnumerateArray().ToList());
    if (c.GetProperty("kind").GetString() == "query" && result?.GetRawText() != c.GetProperty("result").GetRawText())
        throw new Exception($"{c.GetProperty("name")} returned {result?.GetRawText()}");
}

foreach (var (t, n) in counts) Console.WriteLine($"{t} {n}");
Console.WriteLine($"calls {calls.GetArrayLength()}");

sealed class Impl : IExterns
{
    public long PlayerLevel() => 7;
    public void PlaySfx(string id) { if (id.Length == 0) throw new Exception("empty sfx"); }
    public bool PathWritable(string path) => true;
    public long DiskFreeMb(string path) => 2000;
    public void WriteConfig(CartoRef<Config> cfg)
    {
        if (cfg.Value is not { Path: "/usr/local/acme" } c || c.Components[1] != "docs" || c.Shortcut) throw new Exception("bad config " + cfg);
    }
}

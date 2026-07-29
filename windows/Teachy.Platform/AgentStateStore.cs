using System.Text.Json;
using System.Text.Json.Nodes;

namespace Teachy.Platform;

/// <summary>
/// Durable OpenClaw-style agent state (Ask path, plan, conversation, memory log)
/// at %USERPROFILE%\.teachy\windows-agent-state.json — mirrors mac-agent-state.json.
/// </summary>
public sealed class AgentStateStore
{
    private static readonly string StoreFilePath =
        Path.Combine(TeachyDataPaths.TeachyHomeDirectory, "windows-agent-state.json");

    private JsonObject state;

    private AgentStateStore(JsonObject state)
    {
        this.state = state;
    }

    public static AgentStateStore Load()
    {
        try
        {
            if (File.Exists(StoreFilePath))
            {
                JsonNode? parsed = JsonNode.Parse(File.ReadAllText(StoreFilePath));
                if (parsed is JsonObject loaded)
                {
                    return new AgentStateStore(loaded);
                }
            }
        }
        catch
        {
            // Corrupt file — start fresh rather than crash the sidecar.
        }

        return new AgentStateStore(EmptyState());
    }

    public JsonObject GetState() => state;

    public void SetState(JsonObject nextState)
    {
        state = nextState;
        if (state["updatedAt"] is null)
        {
            state["updatedAt"] = DateTime.UtcNow.ToString("o");
        }
        Persist();
    }

    public JsonObject AppendMemory(string kind, string text, string? toolId)
    {
        var entry = new JsonObject
        {
            ["at"] = DateTime.UtcNow.ToString("o"),
            ["kind"] = kind,
            ["text"] = text.Length > 280 ? text[..280] : text,
            ["toolId"] = toolId,
        };

        JsonArray log = state["memoryLog"] as JsonArray ?? new JsonArray();
        log.Add(entry);
        while (log.Count > 80)
        {
            log.RemoveAt(0);
        }

        state["memoryLog"] = log;
        state["updatedAt"] = entry["at"]!.GetValue<string>();
        Persist();
        return entry;
    }

    private void Persist()
    {
        Directory.CreateDirectory(TeachyDataPaths.TeachyHomeDirectory);
        string temporaryPath = StoreFilePath + ".tmp";
        File.WriteAllText(temporaryPath, state.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
        File.Move(temporaryPath, StoreFilePath, overwrite: true);
    }

    private static JsonObject EmptyState() => new()
    {
        ["askPath"] = null,
        ["plan"] = null,
        ["conversation"] = new JsonArray(),
        ["memoryLog"] = new JsonArray(),
        ["updatedAt"] = DateTime.UnixEpoch.ToString("o"),
    };
}

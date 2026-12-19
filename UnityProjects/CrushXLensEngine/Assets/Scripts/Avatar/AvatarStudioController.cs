using System;
using System.Collections.Generic;
using UnityEngine;

namespace CrushX.Avatar
{
    /// <summary>
    /// Avatar Studio session state: bounded undo/redo history, named presets and
    /// JSON draft autosave under persistentDataPath. Pure state machine with an
    /// injectable storage root so EditMode tests can use a temp directory.
    /// </summary>
    public sealed class AvatarStudioController
    {
        public const int HistoryLimit = 50;
        public const int PresetLimit = 20;

        private readonly List<string> history = new List<string>();
        private int historyIndex = -1;
        private readonly string storageRoot;

        public AvatarDefinition Current { get; private set; }
        public event Action<AvatarDefinition> Changed;

        public AvatarStudioController(string storageRoot = null)
        {
            this.storageRoot = string.IsNullOrEmpty(storageRoot)
                ? Application.persistentDataPath
                : storageRoot;
            Current = new AvatarDefinition();
            PushHistory(Current);
        }

        private string DraftPath { get { return System.IO.Path.Combine(storageRoot, "crushx-avatar-draft.json"); } }
        private string PresetsPath { get { return System.IO.Path.Combine(storageRoot, "crushx-avatar-presets.json"); } }

        [Serializable]
        private struct PresetEntry
        {
            public string name;
            public string json;
        }

        [Serializable]
        private struct PresetFile
        {
            public List<PresetEntry> presets;
        }

        private void PushHistory(AvatarDefinition definition)
        {
            string json = JsonUtility.ToJson(definition);
            if (historyIndex >= 0 && historyIndex < history.Count && history[historyIndex] == json) return;
            if (historyIndex < history.Count - 1) history.RemoveRange(historyIndex + 1, history.Count - historyIndex - 1);
            history.Add(json);
            if (history.Count > HistoryLimit) history.RemoveAt(0);
            historyIndex = history.Count - 1;
        }

        /// <summary>Apply a new definition (sanitized + validated). Returns false when invalid.</summary>
        public bool Apply(AvatarDefinition definition)
        {
            if (definition == null) return false;
            AvatarDefinition clean = AvatarDefinition.Sanitize(definition);
            if (clean.Validate().Count > 0) return false;
            Current = clean;
            PushHistory(clean);
            SaveDraft();
            Changed?.Invoke(clean);
            return true;
        }

        /// <summary>Apply raw JSON from the bridge. Never throws; errors explain rejection.</summary>
        public bool ApplyJson(string json, out string error)
        {
            AvatarDefinition parsed = AvatarDefinition.FromJson(json, out List<string> errors);
            if (parsed == null)
            {
                error = errors.Count > 0 ? errors[0] : "invalid avatar JSON";
                return false;
            }
            error = null;
            return Apply(parsed);
        }

        public bool CanUndo { get { return historyIndex > 0; } }
        public bool CanRedo { get { return historyIndex >= 0 && historyIndex < history.Count - 1; } }

        public bool Undo()
        {
            if (!CanUndo) return false;
            historyIndex--;
            return RestoreHistory();
        }

        public bool Redo()
        {
            if (!CanRedo) return false;
            historyIndex++;
            return RestoreHistory();
        }

        private bool RestoreHistory()
        {
            Current = JsonUtility.FromJson<AvatarDefinition>(history[historyIndex]);
            SaveDraft();
            Changed?.Invoke(Current);
            return true;
        }

        public int HistoryCount { get { return history.Count; } }

        public void SaveDraft()
        {
            try
            {
                System.IO.Directory.CreateDirectory(storageRoot);
                System.IO.File.WriteAllText(DraftPath, JsonUtility.ToJson(Current));
            }
            catch (Exception e)
            {
                Debug.LogWarning("Avatar draft autosave failed: " + e.Message);
            }
        }

        /// <summary>Load the autosaved draft if present and valid. Returns whether a draft was restored.</summary>
        public bool TryRestoreDraft()
        {
            try
            {
                if (!System.IO.File.Exists(DraftPath)) return false;
                string json = System.IO.File.ReadAllText(DraftPath);
                AvatarDefinition parsed = AvatarDefinition.FromJson(json, out List<string> _);
                if (parsed == null) return false;
                Current = parsed;
                PushHistory(parsed);
                Changed?.Invoke(parsed);
                return true;
            }
            catch
            {
                return false;
            }
        }

        public void ClearDraft()
        {
            try { if (System.IO.File.Exists(DraftPath)) System.IO.File.Delete(DraftPath); }
            catch { /* best effort */ }
        }

        private List<PresetEntry> LoadPresets()
        {
            try
            {
                if (!System.IO.File.Exists(PresetsPath)) return new List<PresetEntry>();
                var file = JsonUtility.FromJson<PresetFile>(System.IO.File.ReadAllText(PresetsPath));
                return file.presets ?? new List<PresetEntry>();
            }
            catch
            {
                return new List<PresetEntry>();
            }
        }

        public IReadOnlyList<string> ListPresets()
        {
            var names = new List<string>();
            foreach (var entry in LoadPresets()) names.Add(entry.name);
            return names;
        }

        public bool SavePreset(string name, out string error)
        {
            error = null;
            if (string.IsNullOrEmpty(name) || name.Trim().Length < 1 || name.Trim().Length > 40)
            {
                error = "INVALID_PRESET_NAME";
                return false;
            }
            string trimmed = name.Trim();
            var presets = LoadPresets();
            presets.RemoveAll(p => p.name == trimmed);
            presets.Insert(0, new PresetEntry { name = trimmed, json = JsonUtility.ToJson(Current) });
            while (presets.Count > PresetLimit) presets.RemoveAt(presets.Count - 1);
            try
            {
                System.IO.Directory.CreateDirectory(storageRoot);
                System.IO.File.WriteAllText(PresetsPath, JsonUtility.ToJson(new PresetFile { presets = presets }));
                return true;
            }
            catch (Exception e)
            {
                error = "preset save failed: " + e.Message;
                return false;
            }
        }

        public bool LoadPreset(string name, out string error)
        {
            error = null;
            foreach (var entry in LoadPresets())
            {
                if (entry.name != name) continue;
                AvatarDefinition parsed = AvatarDefinition.FromJson(entry.json, out List<string> errors);
                if (parsed == null)
                {
                    error = errors.Count > 0 ? errors[0] : "preset is invalid";
                    return false;
                }
                return Apply(parsed);
            }
            error = "preset not found: " + name;
            return false;
        }

        public bool DeletePreset(string name)
        {
            var presets = LoadPresets();
            int removed = presets.RemoveAll(p => p.name == name);
            if (removed == 0) return false;
            try
            {
                System.IO.File.WriteAllText(PresetsPath, JsonUtility.ToJson(new PresetFile { presets = presets }));
                return true;
            }
            catch
            {
                return false;
            }
        }
    }

    /// <summary>
    /// Scene-side studio host: owns the controller, forwards bridge calls and
    /// re-applies the current definition to the avatar customizer on change.
    /// </summary>
    public sealed class AvatarStudioHost : MonoBehaviour
    {
        public AvatarCustomizer Customizer;
        private AvatarStudioController controller;

        public AvatarStudioController Controller
        {
            get
            {
                if (controller == null)
                {
                    controller = new AvatarStudioController();
                    controller.Changed += definition => { if (Customizer != null) Customizer.Apply(definition); };
                    controller.TryRestoreDraft();
                }
                return controller;
            }
        }

        public string ApplyBridgeJson(string json)
        {
            if (Controller.ApplyJson(json, out string error)) return "OK";
            return "REJECTED: " + error;
        }

        public string Undo() { return Controller.Undo() ? "OK" : "NOTHING_TO_UNDO"; }
        public string Redo() { return Controller.Redo() ? "OK" : "NOTHING_TO_REDO"; }

        public string SavePreset(string name)
        {
            return Controller.SavePreset(name, out string error) ? "OK" : "REJECTED: " + error;
        }

        private void OnApplicationPause(bool paused)
        {
            if (paused) Controller.SaveDraft();
        }

        private void OnApplicationQuit()
        {
            Controller.SaveDraft();
        }
    }
}

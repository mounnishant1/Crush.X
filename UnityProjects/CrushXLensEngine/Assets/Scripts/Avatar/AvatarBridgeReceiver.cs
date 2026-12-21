using UnityEngine;

namespace CrushX.Avatar
{
    /// <summary>
    /// UnitySendMessage entry points for avatar commands from the Android host.
    /// Mirrors the lens bridge conventions: explicit payload validation, no
    /// reflection, status strings only — never exceptions across the boundary.
    /// Commands: ApplyAvatarJson, Undo, Redo, SavePreset, SetExpression, GetStatus.
    /// </summary>
    public sealed class AvatarBridgeReceiver : MonoBehaviour
    {
        public const string GameObjectName = "CrushX_AvatarBridge";

        public AvatarStudioHost Studio;
        public AvatarExpressionPlayer ExpressionPlayer;
        public AvatarProceduralMotion Motion;

        private string lastStatus = "IDLE";

        public static AvatarBridgeReceiver EnsureCreated(AvatarStudioHost studio = null)
        {
            GameObject existing = GameObject.Find(GameObjectName);
            if (existing != null)
            {
                AvatarBridgeReceiver receiver = existing.GetComponent<AvatarBridgeReceiver>();
                if (receiver != null)
                {
                    if (studio != null) receiver.Studio = studio;
                    return receiver;
                }
            }
            var host = new GameObject(GameObjectName);
            var created = host.AddComponent<AvatarBridgeReceiver>();
            created.Studio = studio;
            return created;
        }

        private static string Safe(string value, int maxLength)
        {
            if (string.IsNullOrEmpty(value)) return string.Empty;
            return value.Length <= maxLength ? value : value.Substring(0, maxLength);
        }

        /// <summary>Apply a validated avatar JSON payload. Status: OK or REJECTED: reason.</summary>
        public void ApplyAvatarJson(string json)
        {
            if (Studio == null) { lastStatus = "REJECTED: studio unavailable"; return; }
            if (string.IsNullOrEmpty(json) || json.Length > AvatarDefinition.MaxJsonBytes + 1024)
            {
                lastStatus = "REJECTED: payload missing or too large";
                return;
            }
            lastStatus = Studio.ApplyBridgeJson(json);
        }

        public void UndoAvatar(string ignored)
        {
            lastStatus = Studio != null ? Studio.Undo() : "REJECTED: studio unavailable";
        }

        public void RedoAvatar(string ignored)
        {
            lastStatus = Studio != null ? Studio.Redo() : "REJECTED: studio unavailable";
        }

        /// <summary>Save the current avatar under a preset name (payload = name).</summary>
        public void SaveAvatarPreset(string name)
        {
            if (Studio == null) { lastStatus = "REJECTED: studio unavailable"; return; }
            lastStatus = Studio.SavePreset(Safe(name, 40));
        }

        /// <summary>Preview an expression preset by name (manual preview, not tracking).</summary>
        public void PreviewExpression(string preset)
        {
            string key = Safe(preset, 40);
            if (ExpressionPlayer == null) { lastStatus = "REJECTED: expression player unavailable"; return; }
            lastStatus = ExpressionPlayer.PreviewPreset(key) ? "OK" : "REJECTED: unknown expression preset";
        }

        /// <summary>Toggle procedural idle motion (breathing/blinking) on or off ("1"/"0").</summary>
        public void SetIdleMotion(string enabled)
        {
            if (Motion == null) { lastStatus = "REJECTED: motion unavailable"; return; }
            Motion.IdleEnabled = enabled == "1" || enabled == "true";
            lastStatus = "OK";
        }

        /// <summary>Status for the native side to poll via UnitySendMessage callback.</summary>
        public void GetAvatarStatus(string ignored)
        {
            lastStatus = Studio != null ? "READY:" + (Studio.Controller.CanUndo ? "undo" : "no-undo") : "STUDIO_UNAVAILABLE";
        }

        public string LastStatus { get { return lastStatus; } }

        /// <summary>Direct C# API for in-process callers and tests.</summary>
        public string Dispatch(string command, string payload)
        {
            switch (command)
            {
                case "apply": ApplyAvatarJson(payload); break;
                case "undo": UndoAvatar(null); break;
                case "redo": RedoAvatar(null); break;
                case "savePreset": SaveAvatarPreset(payload); break;
                case "preview": PreviewExpression(payload); break;
                case "idle": SetIdleMotion(payload); break;
                case "status": GetAvatarStatus(null); break;
                default: lastStatus = "REJECTED: unknown command"; break;
            }
            return lastStatus;
        }
    }

    /// <summary>
    /// Previews named expression presets by writing smoothed weights through the
    /// same AvatarExpressionDriver used for real tracking, so preview and tracking
    /// share one code path. Presets are manual: this component never claims to
    /// track a face.
    /// </summary>
    public sealed class AvatarExpressionPlayer : MonoBehaviour
    {
        public AvatarBlendshapeApplier Applier;
        public AvatarStudioHost Studio;

        private AvatarExpressionDriver driver;
        private DictionaryTarget target;
        private float remaining;

        private sealed class DictionaryTarget
        {
            public readonly Dictionary<string, float> Weights = new Dictionary<string, float>();
        }

        private void Awake()
        {
            driver = new AvatarExpressionDriver();
            target = new DictionaryTarget();
        }

        private static Dictionary<string, float> PresetWeights(string preset)
        {
            var weights = new Dictionary<string, float>();
            switch (preset)
            {
                case "neutral": break;
                case "smile": weights["smile"] = 1f; break;
                case "grin": weights["smile"] = 1f; weights["jawOpen"] = .35f; break;
                case "surprise": weights["browRaise"] = 1f; weights["jawOpen"] = .6f; weights["eyeWide"] = .8f; break;
                case "sadness": weights["browRaise"] = .45f; weights["frown"] = 1f; break;
                case "anger": weights["browFurrow"] = 1f; weights["frown"] = .6f; break;
                case "blink": weights["blink"] = 1f; break;
                case "thinking": weights["browFurrow"] = .5f; weights["squint"] = .4f; break;
                default: return null;
            }
            return weights;
        }

        /// <summary>Show a named preset (holds for a short duration, then decays).</summary>
        public bool PreviewPreset(string preset)
        {
            Dictionary<string, float> weights = PresetWeights(preset);
            if (weights == null) return false;
            driver.Reset();
            target.Weights.Clear();
            foreach (var pair in weights) target.Weights[pair.Key] = pair.Value;
            remaining = 2.5f;
            return true;
        }

        /// <summary>Blend toward a caller-supplied weight set (used by AURA-X mood hooks).</summary>
        public void PreviewWeights(IDictionary<string, float> weights, float durationSeconds)
        {
            if (weights == null) return;
            driver.Reset();
            target.Weights.Clear();
            foreach (var pair in weights) target.Weights[pair.Key] = Mathf.Clamp(pair.Value, -1f, 1.5f);
            remaining = Mathf.Max(.1f, durationSeconds);
        }

        private void Update()
        {
            if (target == null || target.Weights.Count == 0) return;
            remaining -= Time.deltaTime;
            var blended = new Dictionary<string, float>();
            if (remaining > 0f)
            {
                // Hold the preset; the driver keeps the smoothing path warm so a
                // switch back to camera input is continuous, never a snap.
                var sample = new CrushX.LensEngine.FaceSample { Valid = true, Confidence = 1f };
                driver.Step(sample, Time.realtimeSinceStartupAsDouble, Time.deltaTime);
                foreach (var pair in target.Weights) blended[pair.Key] = pair.Value;
            }
            else
            {
                target.Weights.Clear();
                driver.Reset();
            }
            if (Applier != null) Applier.Apply(blended);
        }
    }
}

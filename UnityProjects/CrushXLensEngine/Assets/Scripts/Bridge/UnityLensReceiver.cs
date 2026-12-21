using UnityEngine;

namespace CrushX.LensEngine
{
    // Native bridge uses UnityPlayer.UnitySendMessage("CrushXLensReceiver", METHOD, VALUE).
    // UnitySendMessage is not a request/response RPC and payloads should be short and validated.
    public sealed class UnityLensReceiver : MonoBehaviour
    {
        private LensEngineBootstrap engine;
        private void Awake()
        {
            gameObject.name = "CrushXLensReceiver";
            DontDestroyOnLoad(gameObject);
        }
        private LensEngineBootstrap GetEngine()
        {
            if (engine == null) engine = FindFirstObjectByType<LensEngineBootstrap>();
            return engine;
        }
        public void SetLens(string id)
        {
            LensEngineBootstrap e = GetEngine();
            if (e != null) e.SelectLens(id);
        }
        public void TakePhoto(string ignored)
        {
            LensEngineBootstrap e = GetEngine();
            if (e != null) CaptureManager.SavePhoto(e);
        }
        public void ExitCamera(string ignored) { NativeLensLifecycle.ExitToCrushX(); }

        /// <summary>Lens intensity as "0.7". Unparseable payloads are ignored.</summary>
        public void SetIntensity(string payload)
        {
            LensEngineBootstrap e = GetEngine();
            float value;
            if (e == null || !float.TryParse(payload, System.Globalization.NumberStyles.Float,
                    System.Globalization.CultureInfo.InvariantCulture, out value)) return;
            e.SetIntensity(value);
        }

        /// <summary>Thermal status from the Android host, e.g. "serious". Validated downstream.</summary>
        public void SetThermal(string status)
        {
            LensEngineBootstrap e = GetEngine();
            if (e != null) e.SetThermalStatus(status);
        }

        /// <summary>Battery from the Android host as "level,charging", e.g. "0.42,1".</summary>
        public void SetBattery(string payload)
        {
            LensEngineBootstrap e = GetEngine();
            if (e == null || string.IsNullOrEmpty(payload)) return;
            string[] parts = payload.Split(',');
            float level;
            if (parts.Length != 2 || !float.TryParse(parts[0], System.Globalization.NumberStyles.Float,
                    System.Globalization.CultureInfo.InvariantCulture, out level)) return;
            string charging = parts[1].Trim();
            e.SetBatteryStatus(level, charging == "1" || charging.Equals("true", System.StringComparison.OrdinalIgnoreCase));
        }
        public void ToggleFavorite(string ignored)
        {
            LensEngineBootstrap e = GetEngine();
            if (e != null) e.ToggleFavorite();
        }
    }
}

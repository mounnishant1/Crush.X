using UnityEngine;

namespace CrushX.LensEngine
{
    // Native bridge uses UnityPlayer.UnitySendMessage("CrushXLensReceiver", METHOD, VALUE).
    // UnitySendMessage is not a request/response RPC and payloads should be short and validated.
    // Exactly one receiver may answer those messages; duplicates from additive scene loads are
    // destroyed so the host cannot trigger a hidden second engine.
    public sealed class UnityLensReceiver : MonoBehaviour
    {
        private LensEngineBootstrap engine;

        private void Awake()
        {
            UnityLensReceiver[] all = FindObjectsByType<UnityLensReceiver>(FindObjectsInactive.Include, FindObjectsSortMode.None);
            for (int i = 0; i < all.Length; i++)
            {
                if (all[i] != null && all[i] != this)
                {
                    if (Application.isPlaying) Destroy(gameObject); else DestroyImmediate(gameObject);
                    return;
                }
            }
            gameObject.name = "CrushXLensReceiver";
            if (Application.isPlaying) DontDestroyOnLoad(gameObject);
        }

        private LensEngineBootstrap GetEngine()
        {
            if (engine == null || !engine.isActiveAndEnabled) engine = LensEngineBootstrap.Active;
            return engine;
        }

        public void SetLens(string id)
        {
            if (!LensPayloads.TryNormalizeLensId(id, out string lensId))
            {
                Debug.LogWarning("CrushX: rejected lens payload from native bridge.");
                return;
            }
            LensEngineBootstrap e = GetEngine();
            if (e != null) e.SelectLens(lensId);
        }

        public void TakePhoto(string ignored)
        {
            LensEngineBootstrap e = GetEngine();
            if (e != null) CaptureManager.SavePhoto(e);
        }

        public void ExitCamera(string ignored) { NativeLensLifecycle.ExitToCrushX(); }

        public void ToggleFavorite(string ignored)
        {
            LensEngineBootstrap e = GetEngine();
            if (e != null) e.ToggleFavorite();
        }
    }
}

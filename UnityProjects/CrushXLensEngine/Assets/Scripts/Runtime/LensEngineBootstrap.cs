using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using UnityEngine;
using UnityEngine.XR.ARFoundation;

namespace CrushX.LensEngine
{
    // Minimal demonstrator. Real native release should substitute a Canvas UI and configured XR scene.
    public sealed class LensEngineBootstrap : MonoBehaviour
    {
        private FaceTrackingManager tracking;
        private LensQualityGovernor quality;
        private LensEffectPool pool;
        private float intensity = .5f;
        private int appliedMaxLayers = -1;
        private LensEffect effect;
        private Transform effectRoot;
        private LensPersonalization personalization;
        private List<LensManifest> ranking;
        private string activeId;
        private float startAt;
        private bool usingMock;
        private string notice = "";
        private float noticeUntil;
        private GameObject demoFace;
        private Coroutine captureRoutine;

        /// <summary>True on the frames a screenshot is being taken.</summary>
        public bool Capturing { get; private set; }

        public string ActiveId { get { return activeId; } }
        public bool TrackingActive { get { return tracking != null && tracking.IsTracking; } }

        private void Awake()
        {
            personalization = new LensPersonalization();
            // Quality is decided once, here, and applied to the whole lens surface.
            quality = gameObject.AddComponent<LensQualityGovernor>();
            tracking = gameObject.AddComponent<FaceTrackingManager>();
            ARFoundationFaceProvider deviceProvider = null;
            ARFaceManager faceManager = FindFirstObjectByType<ARFaceManager>();
            if (faceManager != null)
            {
                deviceProvider = gameObject.AddComponent<ARFoundationFaceProvider>();
                deviceProvider.FaceManager = faceManager;
                ARCameraManager frontCamera = FindFirstObjectByType<ARCameraManager>();
                if (frontCamera != null)
                    frontCamera.requestedFacingDirection = UnityEngine.XR.ARFoundation.CameraFacingDirection.User;
                tracking.SetProvider(deviceProvider);
            }
#if UNITY_EDITOR || UNITY_STANDALONE
            else
            {
                var mock = gameObject.AddComponent<MockTrackingProvider>();
                tracking.SetProvider(mock);
                usingMock = true;
            }
#endif
            if (Camera.main == null)
            {
                var cam = new GameObject("CrushX Demo Camera");
                cam.tag = "MainCamera";
                var c = cam.AddComponent<Camera>();
                c.transform.position = new Vector3(0, 0, -2);
                c.transform.rotation = Quaternion.identity;
                c.clearFlags = CameraClearFlags.SolidColor;
                c.backgroundColor = new Color(.045f, .07f, .11f);
                c.fieldOfView = 56;
                cam.AddComponent<AudioListener>();
            }
            var light = new GameObject("CrushX Demo Light");
            light.transform.SetParent(transform, false);
            var lamp = light.AddComponent<Light>();
            lamp.type = LightType.Directional; lamp.intensity = 1.2f;
            lamp.transform.rotation = Quaternion.Euler(35, -20, 0);
            effectRoot = new GameObject("LensRoot").transform;
            effectRoot.SetParent(transform, false);
            // Built lenses are cached: stepping through the carousel should not
            // rebuild geometry every time.
            pool = new LensEffectPool(effectRoot, BuildLens, maxPooled: 4);
            if (usingMock) CreateDemoFace();
            ranking = personalization.Ranked();
            SelectLens(ranking[0].Id);
        }

        private void CreateDemoFace()
        {
            demoFace = new GameObject("MockFaceVisual - NOT REAL CAMERA");
            demoFace.transform.SetParent(effectRoot, false);
            LensGeometry.Add(demoFace.transform, "Face", PrimitiveType.Sphere, Vector3.zero,
                new Vector3(.54f, .69f, .43f), new Color(.68f, .43f, .35f));
            for (int side = -1; side <= 1; side += 2)
            {
                LensGeometry.Add(demoFace.transform, "Eye", PrimitiveType.Sphere,
                    new Vector3(side * .125f, .07f, -.208f), new Vector3(.07f, .055f, .024f), Color.white);
                LensGeometry.Add(demoFace.transform, "Pupil", PrimitiveType.Sphere,
                    new Vector3(side * .125f, .07f, -.237f), new Vector3(.031f, .034f, .013f), Color.black);
            }
        }

        private LensEffect BuildLens(string id, Transform parent)
        {
            var go = new GameObject("Lens-" + id);
            go.transform.SetParent(parent, false);
            var built = (LensEffect)go.AddComponent(LensCatalog.ResolveType(id));
            built.Intensity = intensity;
            // The budget is set before Build so parts registered during Build already
            // know whether they are affordable.
            built.SetLayerBudget(quality != null ? quality.MaxLayers : int.MaxValue);
            built.Build();
            go.SetActive(false); // the pool activates what it shows
            return built;
        }

        public bool SelectLens(string id)
        {
            if (!LensCatalog.Find(id).HasValue) { Say("Lens not found"); return false; }
            if (pool == null) { Say("Lens pool not ready"); return false; }
            effect = pool.Show(id);
            if (effect == null) { Say("Lens build failed"); return false; }
            effect.Intensity = intensity; // pooled lenses keep their own copy; reapply
            ApplyLayerBudget();
            activeId = id;
            startAt = Time.unscaledTime;
            personalization.RecordUsage(id);
            ranking = personalization.Ranked();
            return true;
        }

        public void Step(int amount)
        {
            // Use current ordering; recompute only after selection to avoid unexpected mid-step jumping.
            int index = ranking.FindIndex(l => l.Id == activeId);
            if (index < 0) index = 0;
            SelectLens(ranking[(index + amount + ranking.Count) % ranking.Count].Id);
        }
        public void ToggleFavorite()
        {
            personalization.ToggleFavorite(activeId);
            ranking = personalization.Ranked();
            Say(personalization.IsFavorite(activeId) ? "Saved to favorites" : "Removed from favorites");
        }
        public void ResetRanking()
        {
            personalization.Reset(); ranking = personalization.Ranked(); Say("Local ranking reset");
        }
        public void Say(string message) { notice = message; noticeUntil = Time.unscaledTime + 3; }

        /// <summary>
        /// Push the current tier's layer cap onto the active lens.
        ///
        /// Called after a switch and whenever the governor moves, so a thermal
        /// downgrade drops detail parts on the lens the user is already wearing
        /// instead of waiting for the next carousel step.
        /// </summary>
        public void ApplyLayerBudget()
        {
            if (effect == null || quality == null) return;
            appliedMaxLayers = quality.MaxLayers;
            effect.SetLayerBudget(appliedMaxLayers);
        }

        /// <summary>Layers the active lens is actually rendering, including the base effect.</summary>
        public int EnabledLayers { get { return effect == null ? 0 : effect.EnabledLayerCount; } }

        /// <summary>Current lens intensity, 0..1.</summary>
        public float Intensity { get { return intensity; } }

        /// <summary>Set intensity for the active lens and for everything built later.</summary>
        public void SetIntensity(float value)
        {
            intensity = float.IsNaN(value) ? .5f : Mathf.Clamp01(value);
            if (effect != null) effect.Intensity = intensity;
        }

        /// <summary>Relative adjustment from a swipe, clamped to 0..1.</summary>
        public void AdjustIntensity(float delta)
        {
            SetIntensity(intensity + delta);
        }

        /// <summary>Thermal/battery status pushed by the Android host; never invented here.</summary>
        public void SetThermalStatus(string status)
        {
            if (quality != null) quality.SetThermal(status);
        }

        public void SetBatteryStatus(float level01, bool charging)
        {
            if (quality != null) quality.SetBattery(level01, charging);
        }

        public LensQualityGovernor Quality { get { return quality; } }

        private void Update()
        {
            if (quality != null && effect != null && appliedMaxLayers != quality.MaxLayers)
                ApplyLayerBudget();

            bool showing = TrackingActive;
            if (effectRoot != null) effectRoot.gameObject.SetActive(showing);
            if (!showing) return;
            FaceSample face = tracking.Current;
            effectRoot.position = face.Position;
            effectRoot.rotation = face.Rotation;
            if (effect != null) effect.Animate(face, Time.unscaledTime - startAt);
        }

        /// <summary>
        /// Save the frame the user is looking at.
        ///
        /// <c>ScreenCapture</c> reads the rendered game view, and OnGUI is part of
        /// that view - so without this the saved photo contains the debug overlay.
        /// The overlay is therefore suppressed for exactly the captured frames, and
        /// the screenshot is taken between two end-of-frame waits so the suppression
        /// is guaranteed to cover the frame that is read.
        /// </summary>
        public string CapturePhoto()
        {
            // A disabled component cannot run a coroutine, and starting one anyway
            // would leave Capturing stuck true with the overlay hidden forever.
            if (!isActiveAndEnabled) { Say("Capture unavailable right now"); return null; }
            if (!TrackingActive) { Say("No tracked face; photo not captured"); return null; }
            if (captureRoutine != null) { Say("Capture already running"); return null; }
            string path = CaptureManager.NextPhotoPath();
            captureRoutine = StartCoroutine(CaptureRoutine(path));
            return path;
        }

        private IEnumerator CaptureRoutine(string path)
        {
            Capturing = true;
            yield return new WaitForEndOfFrame();
            ScreenCapture.CaptureScreenshot(path);
            yield return new WaitForEndOfFrame();
            Capturing = false;
            captureRoutine = null;
            Say("PNG saved: " + Path.GetFileName(path));
        }

        private void OnDisable()
        {
            // Disabling stops coroutines mid-flight; reset the overlay suppression
            // rather than trusting the coroutine's tail to run.
            if (captureRoutine != null)
            {
                StopCoroutine(captureRoutine);
                captureRoutine = null;
            }
            Capturing = false;
        }

        private void OnDestroy()
        {
            Capturing = false;
            // Pooled lenses own meshes; releasing them here keeps a scene reload from
            // leaving geometry behind.
            if (pool != null) pool.Clear();
        }

        private void OnGUI()
        {
            if (Capturing) return; // the captured frame must not contain the overlay
            if (!usingMock && FindFirstObjectByType<NativeLensUI>() != null) return;
            // Basic functional debug UI, not a production Snapchat-class screen.
            float uiScale = Mathf.Max(.85f, Mathf.Min(Screen.width / 780f, Screen.height / 1280f));
            Matrix4x4 matrix = GUI.matrix;
            GUI.matrix = Matrix4x4.Scale(Vector3.one * uiScale);
            float w = Screen.width / uiScale;
            float h = Screen.height / uiScale;
            GUI.color = Color.white;
            GUI.Box(new Rect(18, 20, w - 36, 84), "CrushX Lens Engine v0.2 | " + (usingMock ? "MOCK TRACKING" : tracking.ProviderName));
            GUI.Label(new Rect(35, 58, w - 55, 27), TrackingActive ? "Tracking: active" : "Tracking: unavailable (configure AR face provider)");
            LensManifest? selected = LensCatalog.Find(activeId);
            GUI.Box(new Rect(18, h - 140, w - 36, 123), selected.HasValue ? selected.Value.DisplayName : "No lens");
            float buttonY = h - 103;
            float buttonW = Mathf.Max(65, (w - 80) / 4);
            if (GUI.Button(new Rect(28, buttonY, buttonW, 55), "< Previous")) Step(-1);
            if (GUI.Button(new Rect(34 + buttonW, buttonY, buttonW, 55), "Next >")) Step(1);
            if (GUI.Button(new Rect(40 + buttonW * 2, buttonY, buttonW, 55), personalization.IsFavorite(activeId) ? "★ Saved" : "☆ Favorite")) ToggleFavorite();
            if (GUI.Button(new Rect(46 + buttonW * 3, buttonY, buttonW - 5, 55), "Photo")) CaptureManager.SavePhoto(this);
            if (Time.unscaledTime < noticeUntil) GUI.Box(new Rect(18, h - 185, w - 36, 40), notice);
            GUI.matrix = matrix;
        }
    }
}

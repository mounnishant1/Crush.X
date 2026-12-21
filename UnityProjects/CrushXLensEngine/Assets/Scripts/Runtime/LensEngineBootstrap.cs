using System;
using System.Collections.Generic;
using Unity.Profiling;
using UnityEngine;
using UnityEngine.XR.ARFoundation;

namespace CrushX.LensEngine
{
    // Minimal demonstrator. Real native release should substitute a Canvas UI and configured XR scene.
    public sealed class LensEngineBootstrap : MonoBehaviour
    {
        private static readonly ProfilerMarker AttachmentMarker = new ProfilerMarker("CrushX.Lens.AttachAndAnimate");
        // Procedural lenses were authored around a ~0.54-unit-wide demo face.
        // Real AR faces are about 0.15 m wide: keep prefab assets at their own authored scale.
        private const float ProceduralRealFaceScale = .28f;
        // Keep imported resource prototypes available without replacing animated procedural lenses by default.
        public bool PreferResourcePrefabs;
        private FaceTrackingManager tracking;
        private LensEffect effect;
        private Transform effectRoot;
        private LensPersonalization personalization;
        private LensCustomCollections collectionStore;
        public LensCustomCollections CollectionStore { get { return collectionStore; } }
        public int CollectionAccountEpoch { get; private set; }

        // Host must supply a stable authenticated user ID (not a display
        // name) at sign-in/account switch, and empty at sign-out.
        // This scopes custom folders without changing legacy v02 consent.
        public bool ConfigureLensCollectionAccountScope(string authenticatedId)
        {
            if (collectionStore == null || !collectionStore.ConfigureAccountScope(authenticatedId))
                return false;
            CollectionAccountEpoch++;
            return true;
        }
        private List<LensManifest> ranking;
        private string activeId;
        private float startAt;
        private bool usingMock;
        private string notice = "";
        private float noticeUntil;
        private GameObject demoFace;
        private GameObject demoCamera;
        private ARTrackingDiagnostics diagnostics;
        private ARFoundationFaceProvider deviceProvider;
        private ARCameraManager frontCamera;
        private float nextRigLookup;
        private bool selectionRestoreFailed;
        private readonly List<string> recentLensIds = new List<string>();
        public CameraSessionController CameraSession { get; private set; }
        public GpuBeautyPipeline VisualEffects { get; private set; }
        private VisualEffectSettings visualSettings;
        private CameraColorGrade selectedColorGrade;
        private float selectedBeautyIntensity, selectedGradeIntensity = 1;

        public event Action<string, LensRuntimeState> LensStateChanged;
        public LensRuntimeState State { get; private set; }
        public string LastLensError { get; private set; }
        public string TrackingStatus
        {
            get
            {
                if (selectionRestoreFailed) return LastLensError;
                if (CameraSession != null && CameraSession.UsingNativeFallback) return CameraSession.StatusMessage;
                if (!ActiveLensRequiresFace && diagnostics != null)
                {
                    if (diagnostics.CurrentOutcome == ARDiagnosticOutcome.LensRendererUnavailable || diagnostics.LastObservation.Permission == ARPermissionObservation.Denied)
                        return diagnostics.CurrentMessage;
                    return CameraReady ? "Camera ready" : "Starting camera";
                }
                return diagnostics != null ? diagnostics.CurrentMessage : TrackingActive ? "Face tracking active" : "Initializing face tracking";
            }
        }
        public bool ActiveLensRequiresFace
        {
            get
            {
                LensManifest? manifest = LensCatalog.Find(activeId);
                return !manifest.HasValue || (manifest.Value.RequiredCapabilities & (TrackingCapabilities.FacePose | TrackingCapabilities.FaceMesh | TrackingCapabilities.Expressions)) != 0;
            }
        }
        public bool CameraReady { get { return diagnostics != null && diagnostics.LastObservation.CameraRunning && diagnostics.LastObservation.Permission == ARPermissionObservation.Granted; } }
        public bool IsFavorite(string id) { return personalization != null && personalization.IsFavorite(id); }
        public bool PersonalizationEnabled { get { return personalization != null && personalization.UsageEnabled; } }
        public IReadOnlyList<string> RecentLensIds { get { return recentLensIds; } }
        public TrackingCapabilities ProviderCapabilities { get { return tracking != null && tracking.ProviderComponent is ITrackingCapabilitiesProvider capabilities ? capabilities.Capabilities : TrackingCapabilities.None; } }
        public bool ProviderCapabilitiesKnown { get { return tracking != null && tracking.ProviderComponent is ITrackingCapabilitiesProvider capabilities && capabilities.CapabilitiesKnown; } }

        public IReadOnlyList<LensManifest> RankedLenses { get { return ranking; } }
        public string Notice { get { return Time.unscaledTime < noticeUntil ? notice : string.Empty; } }
        public string ActiveId { get { return activeId; } }
        public bool TrackingActive { get { return tracking != null && tracking.IsTracking; } }
        public FaceSample CurrentFace { get { return tracking != null ? tracking.Current : default; } }
        public Transform ActiveLensTransform { get { return effect != null ? effect.transform : premiumLensInstance != null ? premiumLensInstance.transform : null; } }

        private void Awake()
        {
            diagnostics = GetComponent<ARTrackingDiagnostics>();
            if (diagnostics == null) diagnostics = gameObject.AddComponent<ARTrackingDiagnostics>();
            if (GetComponent<LensWorkflowBridge>() == null) gameObject.AddComponent<LensWorkflowBridge>();
            if (GetComponent<LensPerformanceMonitor>() == null) gameObject.AddComponent<LensPerformanceMonitor>();
            personalization = new LensPersonalization();
            collectionStore = new LensCustomCollections();
            recentLensIds.AddRange(personalization.RecentIds());
            tracking = gameObject.AddComponent<FaceTrackingManager>();
#if UNITY_ANDROID && !UNITY_EDITOR
            CameraSession = GetComponent<CameraSessionController>() ?? gameObject.AddComponent<CameraSessionController>();
#endif
            TryBindNativeRig();
#if UNITY_EDITOR || UNITY_STANDALONE
            if (deviceProvider == null)
            {
                var mock = gameObject.AddComponent<MockTrackingProvider>();
                tracking.SetProvider(mock);
                usingMock = true;
            }
#endif
            // A synthetic camera can cover the real AR feed if the host creates
            // its XR rig late. It belongs only in the Editor/Standalone demo.
#if UNITY_EDITOR || UNITY_STANDALONE
            if (Camera.main == null)
            {
                var cam = new GameObject("CrushX Demo Camera");
                demoCamera = cam;
                cam.tag = "MainCamera";
                var c = cam.AddComponent<Camera>();
                c.transform.position = new Vector3(0, 0, -2);
                c.transform.rotation = Quaternion.identity;
                c.clearFlags = CameraClearFlags.SolidColor;
                c.backgroundColor = new Color(.045f, .07f, .11f);
                c.fieldOfView = 56;
                cam.AddComponent<AudioListener>();
            }
#endif
            var light = new GameObject("CrushX Demo Light");
            light.transform.SetParent(transform, false);
            var lamp = light.AddComponent<Light>();
            lamp.type = LightType.Directional; lamp.intensity = 1.2f;
            lamp.transform.rotation = Quaternion.Euler(35, -20, 0);
            effectRoot = new GameObject("LensRoot").transform;
            effectRoot.SetParent(transform, false);
            if (usingMock) CreateDemoFace();
            ranking = personalization.Ranked();
            foreach (LensManifest lens in ranking)
                if (SelectLens(lens.Id)) break;
        }

        private void TryBindNativeRig()
        {
            // The launch scene or a host can create/activate its XR rig after Awake.
            // Never fall back to synthetic tracking in an ordinary Android player.
            ARFaceManager faceManager = FindFirstObjectByType<ARFaceManager>();
            if (faceManager == null) faceManager = FindFirstObjectByType<ARFaceManager>(FindObjectsInactive.Include);
            if (faceManager != null)
            {
                if (deviceProvider == null)
                    deviceProvider = GetComponent<ARFoundationFaceProvider>() ?? gameObject.AddComponent<ARFoundationFaceProvider>();
                deviceProvider.FaceManager = faceManager;
                if (tracking.ProviderComponent != deviceProvider) tracking.SetProvider(deviceProvider);
                if (usingMock)
                {
                    usingMock = false;
                    if (demoFace != null) { demoFace.SetActive(false); Destroy(demoFace); demoFace = null; }
                    if (demoCamera != null) { demoCamera.SetActive(false); Destroy(demoCamera); demoCamera = null; }
                }
            }
            if (frontCamera == null)
            {
                frontCamera = FindFirstObjectByType<ARCameraManager>();
                if (frontCamera == null)
                    frontCamera = FindFirstObjectByType<ARCameraManager>(FindObjectsInactive.Include);
            }
            if (CameraSession != null) CameraSession.Bind(frontCamera, deviceProvider != null ? deviceProvider.FaceManager : null);
            else if (frontCamera != null && frontCamera.requestedFacingDirection != CameraFacingDirection.User)
                frontCamera.requestedFacingDirection = CameraFacingDirection.User;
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

        private GameObject premiumLensInstance;

        public void SetPersonalizationEnabled(bool enabled)
        {
            personalization.SetUsageEnabled(enabled);
            recentLensIds.Clear();
            recentLensIds.AddRange(personalization.RecentIds());
            // Keep the current session's browse order stable; new ranking applies next session.
        }

        private void SetState(LensRuntimeState state)
        {
            if (State == state) return;
            State = state;
            LensStateChanged?.Invoke(activeId, State);
        }

        public LensCompatibilityResult Compatibility(LensManifest lens)
        {
            if (lens.Implementation == LensImplementation.ColorFilter && !ColorFilterLens.IsSupported(out string reason))
                return new LensCompatibilityResult(false, false, TrackingCapabilities.None, TrackingCapabilities.None, reason);
            return LensCompatibility.Evaluate(lens, ProviderCapabilitiesKnown, ProviderCapabilities);
        }

        public bool SelectLens(string id)
        {
            id = LensCompatibility.NormalizeId(id);
            LensManifest? manifest = LensCatalog.Find(id);
            if (!manifest.HasValue) { LastLensError = "Lens not found"; Say(LastLensError); return false; }
            if (activeId == id && !selectionRestoreFailed) return true;
            LensCompatibilityResult compatibility = Compatibility(manifest.Value);
            if (!compatibility.CanSelect)
            {
                LastLensError = compatibility.Message;
                ARTrackingDiagnostics.RecordLensSelection(id, false, LastLensError);
                Say(LastLensError);
                return false;
            }
            var sceneLenses = new List<ISceneLens>();
            bool sceneLensAvailable = false;
            foreach (MonoBehaviour component in FindObjectsByType<MonoBehaviour>(FindObjectsSortMode.None))
            {
                if (component is ISceneLens sceneLens)
                {
                    sceneLenses.Add(sceneLens);
                    if (sceneLens.LensId == id && sceneLens.IsAvailable) sceneLensAvailable = true;
                }
            }
            // Reject before destroying the active lens. Imported lenses never fall back to fake tracking.
            if (manifest.Value.SceneProvided && !sceneLensAvailable)
            {
                LastLensError = "This lens needs its configured AR scene and prefab";
                ARTrackingDiagnostics.RecordLensSelection(id, false, LastLensError);
                Say(LastLensError);
                return false;
            }
            LensEffect candidateEffect = null;
            GameObject candidate = null;
            LensRuntimeState previousState = State;
            bool previousDeselected = false;
            SetState(LensRuntimeState.Loading);
            try
            {
                GameObject prefab = PreferResourcePrefabs ? Resources.Load<GameObject>("CrushXLenses/" + id) : null;
                if (!manifest.Value.SceneProvided)
                {
                    candidate = prefab != null ? Instantiate(prefab, effectRoot, false) : new GameObject("Lens-" + id);
                    candidate.SetActive(false);
                    candidate.transform.SetParent(effectRoot, false);
                    if (prefab == null)
                    {
                        candidateEffect = (LensEffect)candidate.AddComponent(LensCatalog.ResolveType(id));
                        candidateEffect.Build();
                    }
                }
                if (effect != null) { previousDeselected = true; effect.OnDeselected(); }
                if (candidate != null) candidate.SetActive(true);
                if (candidateEffect != null) candidateEffect.OnSelected();
                foreach (ISceneLens sceneLens in sceneLenses) sceneLens.SelectLens(id);
                ARTrackingDiagnostics.RecordLensSelection(id, true, compatibility.Message);
            }
            catch (Exception error)
            {
                if (candidate != null)
                {
                    candidate.SetActive(false);
                    if (candidateEffect != null)
                    {
                        try { candidateEffect.OnDeselected(); candidateEffect.ReleaseResources(); }
                        catch (Exception cleanupError) { Debug.LogException(cleanupError); }
                    }
                    Destroy(candidate);
                }
                bool restored = true;
                if (previousDeselected && effect != null)
                {
                    try { effect.OnSelected(); }
                    catch (Exception restoreError) { restored = false; Debug.LogException(restoreError); }
                }
                foreach (ISceneLens sceneLens in sceneLenses)
                {
                    try { sceneLens.SelectLens(activeId ?? string.Empty); }
                    catch (Exception rollbackError) { restored = false; Debug.LogException(rollbackError); }
                }
                LastLensError = restored ? "Lens could not load; previous lens retained" : "Lens restore failed; choose a lens to retry";
                selectionRestoreFailed = !restored;
                ARTrackingDiagnostics.RecordLensSelection(activeId ?? string.Empty, true, "Selection rollback");
                ARTrackingDiagnostics.RecordLensSelection(id, false, error.GetType().Name);
                SetState(restored ? previousState : LensRuntimeState.Failed);
                Say(LastLensError);
                Debug.LogException(error);
                return false;
            }
            if (effect != null)
            {
                effect.gameObject.SetActive(false);
                try { effect.ReleaseResources(); }
                catch (Exception cleanupError) { Debug.LogException(cleanupError); }
                Destroy(effect.gameObject);
            }
            if (premiumLensInstance != null) { premiumLensInstance.SetActive(false); Destroy(premiumLensInstance); }
            effect = candidateEffect;
            premiumLensInstance = candidateEffect == null ? candidate : null;
            // Imported assets (including FoxMask_AR) already have meter-calibrated scales.
            // Only the oversized procedural demo geometry needs conversion on real AR.
            effectRoot.localScale = !usingMock && candidateEffect != null
                ? Vector3.one * ProceduralRealFaceScale : Vector3.one;
            activeId = id;
            selectionRestoreFailed = false;
            if (candidate != null) candidate.SetActive(true);
            effectRoot.localScale = effect != null ? Vector3.one * LensAttachmentPolicy.ProceduralScale(CurrentFace.FaceWidthMeters, usingMock) : Vector3.one;
            startAt = Time.unscaledTime;
            LastLensError = string.Empty;
            personalization.RecordUsage(id);
            recentLensIds.Clear();
            recentLensIds.AddRange(personalization.RecentIds());
            SetState((ActiveLensRequiresFace ? TrackingActive : CameraReady) ? LensRuntimeState.Active : LensRuntimeState.WaitingForTracking);
            // Apply usage-based ordering next session, not in the middle of a swipe sequence.
            return true;
        }

        public void Step(int amount)
        {
            // Share a stable browse order with the carousel; explicit favorite/reset actions can re-rank.
            int index = ranking.FindIndex(l => l.Id == activeId);
            if (index < 0) index = 0;
            if (ranking.Count == 0 || amount == 0) return;
            int direction = amount < 0 ? -1 : 1;
            int next = (int)((((long)index + amount) % ranking.Count + ranking.Count) % ranking.Count);
            for (int attempt = 0; attempt < ranking.Count; attempt++)
            {
                if (SelectLens(ranking[next].Id)) return;
                next = (next + direction + ranking.Count) % ranking.Count;
            }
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
            recentLensIds.Clear();
        }
        public void Say(string message) { notice = message; noticeUntil = Time.unscaledTime + 3; }

        private void LateUpdate()
        {
            using (AttachmentMarker.Auto()) UpdateLensAttachment();
        }

        private void UpdateLensAttachment()
        {
            if ((deviceProvider == null || deviceProvider.FaceManager == null || frontCamera == null) &&
                Time.unscaledTime >= nextRigLookup)
            {
                nextRigLookup = Time.unscaledTime + 1f;
                TryBindNativeRig();
            }
            BindVisualEffects();
            bool showing = !selectionRestoreFailed && (!ActiveLensRequiresFace || TrackingActive);
            if (effectRoot != null) effectRoot.gameObject.SetActive(showing);
            if (!string.IsNullOrEmpty(activeId))
                SetState(selectionRestoreFailed ? LensRuntimeState.Failed : diagnostics != null && (diagnostics.CurrentOutcome == ARDiagnosticOutcome.LensPrefabMissing || diagnostics.CurrentOutcome == ARDiagnosticOutcome.LensRendererUnavailable)
                    ? LensRuntimeState.Unavailable : (ActiveLensRequiresFace ? TrackingActive : CameraReady) ? LensRuntimeState.Active : LensRuntimeState.WaitingForTracking);
            if (!showing) return;
            FaceSample face = tracking.Current;
            effectRoot.position = face.Position;
            effectRoot.rotation = face.Rotation;
            effectRoot.localScale = effect != null ? Vector3.one * LensAttachmentPolicy.ProceduralScale(face.FaceWidthMeters, usingMock) : Vector3.one;
            if (effect != null) effect.Animate(face, Time.unscaledTime - startAt);
        }

        private void BindVisualEffects()
        {
            Camera camera = CameraSession != null ? CameraSession.RenderCamera : Camera.main;
            bool ready = camera != null && camera.isActiveAndEnabled && (CameraSession == null || CameraSession.PreviewReady);
            if (VisualEffects != null && (!ready || VisualEffects.gameObject != camera.gameObject))
            {
                visualSettings = VisualEffects.Settings;
                selectedColorGrade = VisualEffects.ColorGrade;
                selectedBeautyIntensity = VisualEffects.BeautyIntensity;
                selectedGradeIntensity = VisualEffects.GradeIntensity;
                VisualEffects.enabled = false;
                if (camera == null || VisualEffects.gameObject != camera.gameObject) VisualEffects = null;
            }
            if (ready && (VisualEffects == null || !VisualEffects.enabled))
            {
                VisualEffects = GpuBeautyPipeline.GetOrCreate(camera);
                if (visualSettings != null) VisualEffects.Settings = visualSettings;
                VisualEffects.ColorGrade = selectedColorGrade;
                VisualEffects.BeautyIntensity = selectedBeautyIntensity;
                VisualEffects.GradeIntensity = selectedGradeIntensity;
                VisualEffects.SetQuality(LensQualitySettings.Current);
            }
        }

        private void OnApplicationPause(bool paused)
        {
            if (paused && effectRoot != null) effectRoot.gameObject.SetActive(false);
        }

        private void OnApplicationFocus(bool focused)
        {
            if (!focused) return;
            nextRigLookup = 0;
            // CameraSession retains the user-selected facing direction across focus changes.
        }

        private void OnDestroy()
        {
            if (effect != null) effect.OnDeselected();
            LensGeometry.ReleaseMaterials();
        }

        private NativeLensUI cachedNativeLensUi;

        private void OnGUI()
        {
            if (cachedNativeLensUi == null)
                cachedNativeLensUi = FindFirstObjectByType<NativeLensUI>();

            if (cachedNativeLensUi != null &&
                cachedNativeLensUi.isActiveAndEnabled)
                return;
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

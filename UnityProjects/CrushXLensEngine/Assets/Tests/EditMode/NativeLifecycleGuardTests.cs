#if UNITY_EDITOR
using System.Collections.Generic;
using System.Reflection;
using NUnit.Framework;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.TestTools;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// Regression tests for the native camera lifecycle guards: one primary engine per camera
    /// session (additive scene loads must not spawn a second one), pause/resume tracking
    /// semantics, a single UnitySendMessage receiver, and single-shot exit to the host app.
    /// </summary>
    public class NativeLifecycleGuardTests
    {
        private Scene originalActiveScene;
        private Scene testScene;
        private readonly List<GameObject> spawned = new List<GameObject>();

        [SetUp]
        public void SetUp()
        {
            CrushXRuntimeState.Reset();
            originalActiveScene = SceneManager.GetActiveScene();
            testScene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Additive);
            SceneManager.SetActiveScene(testScene);
        }

        [TearDown]
        public void TearDown()
        {
            CrushXRuntimeState.Reset();
            for (int i = spawned.Count - 1; i >= 0; i--)
                if (spawned[i] != null) Object.DestroyImmediate(spawned[i]);
            spawned.Clear();
            if (testScene.IsValid() && testScene.isLoaded)
            {
                EditorSceneManager.MarkSceneClean(testScene);
                EditorSceneManager.CloseScene(testScene, true);
            }
            if (originalActiveScene.IsValid() && originalActiveScene.isLoaded)
                SceneManager.SetActiveScene(originalActiveScene);
        }

        private GameObject Spawn(string name)
        {
            var go = new GameObject(name);
            spawned.Add(go);
            return go;
        }

        private static void EnsureAwake(LensEngineBootstrap engine)
        {
            // EditMode tests do not dispatch Awake automatically; run it exactly once per engine
            // when needed. The tracking manager is created only by a completed Awake on the
            // primary engine, and a duplicate's Awake must still run so it disables itself.
            if (engine.GetComponent<FaceTrackingManager>() == null && engine.enabled)
                typeof(LensEngineBootstrap).GetMethod("Awake", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(engine, null);
        }

        private static void InvokePrivate(object target, string method, params object[] args)
        {
            target.GetType().GetMethod(method, BindingFlags.Instance | BindingFlags.NonPublic).Invoke(target, args);
        }

        private static void Tick(FaceTrackingManager manager)
        {
            InvokePrivate(manager, "Update");
        }

        private int CountInTestScene<T>() where T : Component
        {
            int count = 0;
            foreach (GameObject root in testScene.GetRootGameObjects())
                count += root.GetComponentsInChildren<T>(true).Length;
            return count;
        }

        [Test]
        public void DuplicateBootstrap_IsDisabledAndAddsNoSessionContent()
        {
            var first = Spawn("Engine A").AddComponent<LensEngineBootstrap>();
            EnsureAwake(first);
            Assert.IsTrue(first.enabled);
            Assert.AreSame(first, LensEngineBootstrap.Active);

            int camerasAfterFirst = CountInTestScene<Camera>();
            int lightsAfterFirst = CountInTestScene<Light>();

            var second = Spawn("Engine B").AddComponent<LensEngineBootstrap>();
            EnsureAwake(second);

            Assert.IsFalse(second.enabled, "second engine must disable itself");
            Assert.AreSame(first, LensEngineBootstrap.Active);
            Assert.IsNull(second.transform.Find("LensRoot"), "duplicate must not build scene content");
            Assert.IsNull(second.GetComponent<FaceTrackingManager>(), "duplicate must not add tracking");
            Assert.AreEqual(camerasAfterFirst, CountInTestScene<Camera>(), "duplicate must add no camera");
            Assert.AreEqual(lightsAfterFirst, CountInTestScene<Light>(), "duplicate must add no light");
        }

        [Test]
        public void DuplicateBootstrap_PublicCalls_AreInert()
        {
            var first = Spawn("Engine A").AddComponent<LensEngineBootstrap>();
            EnsureAwake(first);
            var second = Spawn("Engine B").AddComponent<LensEngineBootstrap>();
            EnsureAwake(second);

            int lensesBefore = Object.FindObjectsByType<LensEffect>(FindObjectsSortMode.None).Length;
            Assert.IsFalse(second.SelectLens("cat-ears"), "duplicate must not select lenses");
            Assert.AreEqual(lensesBefore, Object.FindObjectsByType<LensEffect>(FindObjectsSortMode.None).Length);
            Assert.DoesNotThrow(() => second.Step(1));
            Assert.DoesNotThrow(() => second.ToggleFavorite());
            Assert.DoesNotThrow(() => second.ResetRanking());
        }

        [Test]
        public void Pause_DropsTracking_ResumeSnapsFreshPose()
        {
            var engine = Spawn("Engine A").AddComponent<LensEngineBootstrap>();
            EnsureAwake(engine);
            FaceTrackingManager manager = engine.GetComponent<FaceTrackingManager>();
            Assert.IsNotNull(manager, "primary engine owns a tracking manager");

            var providerGo = Spawn("Stub Provider");
            CrushXStubTrackingProvider provider = providerGo.AddComponent<CrushXStubTrackingProvider>();
            provider.Next = new FaceSample
            {
                Valid = true,
                Position = new Vector3(1f, 2f, 3f),
                Rotation = Quaternion.identity,
                Confidence = 1f
            };
            manager.SetProvider(provider);
            Tick(manager);
            Assert.IsTrue(engine.TrackingActive, "stub provider feeds a valid face");

            InvokePrivate(engine, "OnApplicationPause", true);
            Assert.IsFalse(engine.TrackingActive, "pause must drop tracking so no stale pose resumes");
            Assert.IsFalse(manager.Current.Valid);

            InvokePrivate(engine, "OnApplicationPause", false);
            Tick(manager);
            Assert.IsTrue(engine.TrackingActive, "resume re-acquires by snapping to the fresh pose");
            Assert.AreEqual(new Vector3(1f, 2f, 3f), manager.Current.Position);
        }

        [Test]
        public void DuplicateReceiver_IsDestroyed_KeepsSingleBridge()
        {
            GameObject firstGo = Spawn("Receiver A");
            UnityLensReceiver first = firstGo.AddComponent<UnityLensReceiver>();
            InvokePrivate(first, "Awake");
            Assert.IsNotNull(first);
            Assert.AreEqual("CrushXLensReceiver", firstGo.name);

            GameObject secondGo = Spawn("Receiver B");
            UnityLensReceiver second = secondGo.AddComponent<UnityLensReceiver>();
            if (second != null) InvokePrivate(second, "Awake");

            Assert.IsTrue(second == null, "duplicate receiver must be destroyed");
            Assert.IsNotNull(first);
        }

        [Test]
        public void ExitToHost_IsSingleShot()
        {
            LogAssert.Expect(LogType.Log, "Unity native lens close requested (Editor)");
            NativeLensLifecycle.ExitToCrushX();
            LogAssert.Expect(LogType.Log, "Unity native lens close already requested");
            NativeLensLifecycle.ExitToCrushX();
        }
    }
}
#endif

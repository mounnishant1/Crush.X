using System.Collections.Generic;
using System.Reflection;
using NUnit.Framework;
using UnityEngine;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// GameObject-level regression tests for the tracking manager, focused on provider
    /// lifetime: a destroyed provider must never be consulted again (no ghost samples,
    /// no MissingReferenceException), and provider swaps must drop stale poses.
    /// </summary>
    public class FaceTrackingManagerTests
    {
        private GameObject managerGo;
        private readonly List<GameObject> spawned = new List<GameObject>();

        [SetUp]
        public void SetUp()
        {
            CrushXRuntimeState.Reset();
            CrushXStubTrackingProvider.TryGetFaceCalls = 0;
            managerGo = new GameObject("TrackingManagerUnderTest");
        }

        [TearDown]
        public void TearDown()
        {
            for (int i = spawned.Count - 1; i >= 0; i--)
                if (spawned[i] != null) Object.DestroyImmediate(spawned[i]);
            spawned.Clear();
            if (managerGo != null) Object.DestroyImmediate(managerGo);
            CrushXRuntimeState.Reset();
        }

        private CrushXStubTrackingProvider NewProvider()
        {
            var go = new GameObject("StubProvider");
            spawned.Add(go);
            return go.AddComponent<CrushXStubTrackingProvider>();
        }

        private static FaceSample ValidSample()
        {
            return new FaceSample
            {
                Valid = true,
                Position = new Vector3(1f, 2f, 3f),
                Rotation = Quaternion.identity,
                Confidence = 1f
            };
        }

        private static void Tick(FaceTrackingManager manager)
        {
            MethodInfo update = typeof(FaceTrackingManager).GetMethod("Update", BindingFlags.Instance | BindingFlags.NonPublic);
            update.Invoke(manager, null);
        }

        [Test]
        public void ValidProvider_AcquiresTracking()
        {
            var manager = managerGo.AddComponent<FaceTrackingManager>();
            CrushXStubTrackingProvider provider = NewProvider();
            provider.Next = ValidSample();
            manager.SetProvider(provider);
            Tick(manager);
            Assert.IsTrue(manager.IsTracking);
            Assert.AreEqual(new Vector3(1f, 2f, 3f), manager.Current.Position);
            Assert.AreEqual("Stub Provider", manager.ProviderName);
        }

        [Test]
        public void DestroyedProvider_IsNeverConsulted_AndTrackingNeverThrows()
        {
            var manager = managerGo.AddComponent<FaceTrackingManager>();
            CrushXStubTrackingProvider provider = NewProvider();
            provider.Next = ValidSample();
            manager.SetProvider(provider);
            Tick(manager);
            Assert.IsTrue(manager.IsTracking);

            int callsBeforeDestroy = CrushXStubTrackingProvider.TryGetFaceCalls;
            GameObject providerGo = provider.gameObject;
            Object.DestroyImmediate(providerGo);
            spawned.Remove(providerGo);

            for (int i = 0; i < 5; i++) Assert.DoesNotThrow(() => Tick(manager));
            Assert.AreEqual(callsBeforeDestroy, CrushXStubTrackingProvider.TryGetFaceCalls,
                "a destroyed provider must never be consulted again");
            Assert.AreEqual("None", manager.ProviderName);
        }

        [Test]
        public void SetProvider_DropsStalePose()
        {
            var manager = managerGo.AddComponent<FaceTrackingManager>();
            CrushXStubTrackingProvider provider = NewProvider();
            provider.Next = ValidSample();
            manager.SetProvider(provider);
            Tick(manager);
            Assert.IsTrue(manager.IsTracking);
            manager.SetProvider(null);
            Assert.IsFalse(manager.IsTracking);
            Assert.IsFalse(manager.Current.Valid);
        }

        [Test]
        public void LowConfidenceSample_DoesNotTrack()
        {
            var manager = managerGo.AddComponent<FaceTrackingManager>();
            CrushXStubTrackingProvider provider = NewProvider();
            FaceSample low = ValidSample();
            low.Confidence = 0.1f;
            provider.Next = low;
            manager.SetProvider(provider);
            Tick(manager);
            Assert.IsFalse(manager.IsTracking);
        }

        [Test]
        public void MissingProvider_NeverThrows()
        {
            var manager = managerGo.AddComponent<FaceTrackingManager>();
            for (int i = 0; i < 20; i++) Assert.DoesNotThrow(() => Tick(manager));
            Assert.IsFalse(manager.IsTracking);
        }

        [Test]
        public void SuspendAndResume_DropStaleStateThenSnap()
        {
            var manager = managerGo.AddComponent<FaceTrackingManager>();
            CrushXStubTrackingProvider provider = NewProvider();
            provider.Next = ValidSample();
            manager.SetProvider(provider);
            Tick(manager);
            Assert.IsTrue(manager.IsTracking);
            manager.SuspendTracking();
            Assert.IsFalse(manager.IsTracking);
            Assert.IsFalse(manager.Current.Valid);
            manager.ResumeTracking();
            Tick(manager);
            Assert.IsTrue(manager.IsTracking);
            Assert.AreEqual(new Vector3(1f, 2f, 3f), manager.Current.Position);
        }
    }

    /// <summary>Test double for the tracking-provider interface. Never a substitute for device proof.</summary>
    internal sealed class CrushXStubTrackingProvider : MonoBehaviour, ITrackingProvider
    {
        public static int TryGetFaceCalls;
        public FaceSample Next = default;
        public bool HasSample = true;

        public string ProviderName { get { return "Stub Provider"; } }

        public bool TryGetFace(out FaceSample sample)
        {
            TryGetFaceCalls++;
            sample = Next;
            return HasSample;
        }
    }
}

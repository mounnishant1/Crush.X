using System.Collections.Generic;
using NUnit.Framework;
using UnityEngine;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// Tests for lens pooling.
    ///
    /// Pooling is what makes carousel stepping cheap, and it is also where a
    /// lifetime bug would show up as "the lens from three taps ago flashed back" or
    /// "the scene never released its meshes". Both are checked here against the real
    /// effect classes.
    /// </summary>
    public class LensEffectPoolTests
    {
        private sealed class FakeLens : LensEffect
        {
            public override string LensId { get { return "fake"; } }
            public override void Build() { }
        }

        private Transform root;
        private readonly List<GameObject> created = new List<GameObject>();
        private readonly List<LensEffect> destroyed = new List<LensEffect>();

        [SetUp]
        public void SetUp()
        {
            root = new GameObject("PoolRoot").transform;
            created.Clear();
            destroyed.Clear();
        }

        [TearDown]
        public void TearDown()
        {
            if (root != null) Object.DestroyImmediate(root.gameObject);
        }

        private LensEffect MakeFake(string id, Transform parent)
        {
            var go = new GameObject("Lens-" + id);
            go.transform.SetParent(parent, false);
            created.Add(go);
            return go.AddComponent<FakeLens>();
        }

        private LensEffectPool Pool(int maxPooled)
        {
            return new LensEffectPool(root, MakeFake, maxPooled, effect => destroyed.Add(effect));
        }

        [Test]
        public void ShowingTheSameLensTwice_BuildsOnce()
        {
            LensEffectPool pool = Pool(4);
            LensEffect first = pool.Show("puppy");
            LensEffect second = pool.Show("puppy");
            Assert.AreSame(first, second);
            Assert.AreEqual(1, pool.Builds);
            Assert.AreEqual(2, pool.Switches);
            Assert.AreEqual(1, pool.Count);
        }

        [Test]
        public void Switching_DeactivatesThePreviousLens_AndKeepsItPooled()
        {
            LensEffectPool pool = Pool(4);
            LensEffect puppy = pool.Show("puppy");
            LensEffect dragon = pool.Show("dragon");
            Assert.IsFalse(puppy.gameObject.activeSelf, "the previous lens must stop rendering");
            Assert.IsTrue(dragon.gameObject.activeSelf);
            Assert.AreEqual(2, pool.Count);
            Assert.AreEqual(0, destroyed.Count, "nothing should be destroyed while inside the budget");

            pool.Show("cat-ears");
            Assert.IsTrue(puppy.gameObject.activeSelf == false);
            LensEffect back = pool.Show("puppy");
            Assert.AreSame(puppy, back);
            Assert.AreEqual(3, pool.Builds, "returning to a pooled lens must not rebuild it");
        }

        [Test]
        public void BeyondTheBudget_TheLeastRecentlyUsedLensIsReleased()
        {
            LensEffectPool pool = Pool(2);
            LensEffect puppy = pool.Show("puppy");
            pool.Show("dragon");
            pool.Show("puppy");          // puppy is now most recent
            pool.Show("cat-ears");       // dragon should be dropped
            Assert.AreEqual(1, pool.Evictions);
            Assert.AreEqual(1, destroyed.Count);
            Assert.AreEqual(2, pool.Count);
            Assert.AreSame(puppy, pool.Show("puppy"));
            Assert.AreEqual(3, pool.Builds, "puppy was refreshed and must still be pooled");
        }

        [Test]
        public void Clear_ReleasesEverything_AndIsIdempotent()
        {
            LensEffectPool pool = Pool(4);
            pool.Show("puppy");
            pool.Show("dragon");
            pool.Clear();
            Assert.AreEqual(0, pool.Count);
            Assert.AreEqual(2, destroyed.Count);
            Assert.IsNull(pool.ActiveId);
            pool.Clear();
            Assert.AreEqual(2, destroyed.Count, "a second Clear must not destroy anything twice");
        }

        [Test]
        public void EmptyId_IsRefused()
        {
            LensEffectPool pool = Pool(4);
            Assert.IsNull(pool.Show(null));
            Assert.IsNull(pool.Show(""));
            Assert.AreEqual(0, pool.Builds);
        }

        [Test]
        public void Pooling_UnknownCategoryIds_IsTheCallersProblem_NotASilentNull()
        {
            // The pool does not consult the catalog; it builds what it is given. The
            // bootstrap validates first, and this test pins that contract so a pool
            // that started guessing would be caught.
            LensEffectPool pool = Pool(1);
            Assert.IsNotNull(pool.Show("not-a-real-lens"));
            Assert.AreEqual(1, pool.Builds);
        }

        [Test]
        public void AThrowingFactory_IsReportedAndDoesNotPoisonThePool()
        {
            int attempts = 0;
            var pool = new LensEffectPool(root, (id, parent) =>
            {
                attempts += 1;
                if (id == "explodes") throw new System.InvalidOperationException("boom");
                return MakeFake(id, parent);
            }, maxPooled: 2, effect => destroyed.Add(effect));

            Assert.IsNull(pool.Show("explodes"));
            Assert.AreEqual(1, pool.Failures);
            Assert.AreEqual(0, pool.Count);
            Assert.IsNull(pool.ActiveId);

            // The pool must still work afterwards.
            Assert.IsNotNull(pool.Show("puppy"));
            Assert.AreEqual(1, pool.Count);
            Assert.AreEqual(2, attempts);
        }

        [Test]
        public void RealCatalog_EveryLensBuildsOnceThroughThePool()
        {
            int builds = 0;
            var pool = new LensEffectPool(root, (id, parent) =>
            {
                var go = new GameObject("Lens-" + id);
                go.transform.SetParent(parent, false);
                created.Add(go);
                var built = (LensEffect)go.AddComponent(LensCatalog.ResolveType(id));
                built.Build();
                builds += 1;
                return built;
            }, maxPooled: 10);

            foreach (LensManifest manifest in LensCatalog.All)
            {
                LensEffect effect = pool.Show(manifest.Id);
                Assert.IsNotNull(effect, manifest.Id);
                Assert.Greater(effect.GetComponentsInChildren<MeshRenderer>().Length, 0, manifest.Id);
            }
            Assert.AreEqual(LensCatalog.All.Count, builds);

            // Second pass: every lens is already built, so nothing is constructed.
            foreach (LensManifest manifest in LensCatalog.All)
            {
                Assert.IsNotNull(pool.Show(manifest.Id), manifest.Id);
            }
            Assert.AreEqual(LensCatalog.All.Count, builds, "a pooled catalog must not rebuild");
            Assert.AreEqual(0, pool.Evictions);
            pool.Clear();
        }
    }
}

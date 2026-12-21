using NUnit.Framework;
using UnityEngine;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// The layer budget is the one quality knob that changes what is *drawn*, so its
    /// boundary behaviour matters: exactly-at-the-limit must not drop anything, one
    /// over must drop the cheapest part, and the base effect must survive every tier.
    /// </summary>
    public class LensLayerBudgetTests
    {
        private sealed class DetailLens : LensEffect
        {
            public const int OptionalParts = 5;
            public override string LensId { get { return "detail-test"; } }
            public override void Build()
            {
                Piece("Base", PrimitiveType.Cube, Vector3.zero, Vector3.one, Color.white);
                for (int i = 0; i < OptionalParts; i++)
                    Optional(Piece("Detail" + i, PrimitiveType.Cube, Vector3.up * (i + 1), Vector3.one, Color.white));
            }
        }

        private static DetailLens BuildLens(int? budgetBeforeBuild = null)
        {
            var go = new GameObject("LayerBudgetTest");
            var lens = go.AddComponent<DetailLens>();
            if (budgetBeforeBuild.HasValue) lens.SetLayerBudget(budgetBeforeBuild.Value);
            lens.Build();
            return lens;
        }

        private static int ActiveOptional(LensEffect lens)
        {
            int active = 0;
            foreach (Transform part in lens.GetComponentsInChildren<Transform>(true))
            {
                if (part == lens.transform) continue;
                if (part.name.StartsWith("Detail") && part.gameObject.activeSelf) active += 1;
            }
            return active;
        }

        [Test]
        public void WithoutABudget_EveryDetailRenders()
        {
            DetailLens lens = BuildLens();
            Assert.AreEqual(DetailLens.OptionalParts, lens.OptionalLayerCount);
            Assert.AreEqual(DetailLens.OptionalParts, ActiveOptional(lens));
            Assert.AreEqual(DetailLens.OptionalParts + 1, lens.TotalLayerCount);
            Object.DestroyImmediate(lens.gameObject);
        }

        [Test]
        public void ExactlyAtTheLimit_DropsNothing()
        {
            // Budget 6 = base effect + all five details.
            DetailLens lens = BuildLens(6);
            Assert.AreEqual(5, ActiveOptional(lens));
            Assert.AreEqual(6, lens.EnabledLayerCount);
            Object.DestroyImmediate(lens.gameObject);
        }

        [Test]
        public void OneOverTheLimit_DropsTheLastDetailOnly()
        {
            DetailLens lens = BuildLens(5);
            Assert.AreEqual(4, ActiveOptional(lens), "base effect costs one layer");
            Assert.AreEqual(5, lens.EnabledLayerCount);
            Object.DestroyImmediate(lens.gameObject);
        }

        [Test]
        public void BelowTheLimit_DropsFromTheEnd_AndKeepsTheBaseEffect()
        {
            DetailLens lens = BuildLens(2);
            Assert.AreEqual(1, ActiveOptional(lens));
            Assert.AreEqual(2, lens.EnabledLayerCount);
            Assert.AreNotEqual(null, lens.transform.Find("Base"));
            Assert.IsTrue(lens.transform.Find("Base").gameObject.activeSelf, "the base effect must always render");
            Assert.IsTrue(lens.transform.Find("Detail0").gameObject.activeSelf, "the first detail is the one that survives");
            Assert.IsFalse(lens.transform.Find("Detail4").gameObject.activeSelf, "the last detail is the first to go");
            Object.DestroyImmediate(lens.gameObject);
        }

        [Test]
        public void ZeroBudget_LeavesOnlyTheBaseEffect()
        {
            DetailLens lens = BuildLens(0);
            Assert.AreEqual(0, ActiveOptional(lens));
            Assert.AreEqual(1, lens.EnabledLayerCount);
            Assert.IsTrue(lens.transform.Find("Base").gameObject.activeSelf);
            Object.DestroyImmediate(lens.gameObject);
        }

        [Test]
        public void RaisingTheBudget_ReEnablesInBuildOrder()
        {
            DetailLens lens = BuildLens(2);
            Assert.AreEqual(1, ActiveOptional(lens));
            lens.SetLayerBudget(4);
            Assert.AreEqual(3, ActiveOptional(lens));
            lens.SetLayerBudget(int.MaxValue);
            Assert.AreEqual(5, ActiveOptional(lens));
            Object.DestroyImmediate(lens.gameObject);
        }

        [Test]
        public void NegativeBudget_IsClampedAndDoesNotThrow()
        {
            DetailLens lens = BuildLens(-9);
            Assert.AreEqual(0, lens.LayerBudget);
            Assert.AreEqual(0, ActiveOptional(lens));
            Object.DestroyImmediate(lens.gameObject);
        }

        [Test]
        public void RuntimeDetailCounts_MatchTheCatalogInventory()
        {
            // The audit can only count Optional() *sites* in source; a site inside a
            // loop registers one part per iteration. These are the runtime counts, so a
            // change to a loop (or a forgotten registration) fails here instead of
            // silently changing how much a downgrade is able to save.
            var expected = new System.Collections.Generic.Dictionary<string, int>
            {
                { "cat-ears", 6 }, { "puppy", 0 }, { "cyber-visor", 2 }, { "fox", 2 },
                { "holo-crown", 8 }, { "butterfly", 0 }, { "robo-helmet", 2 },
                { "celestial-halo", 7 }, { "neon-mask", 2 }, { "dragon", 2 },
            };
            foreach (LensManifest manifest in LensCatalog.All)
            {
                var go = new GameObject("LayerCount-" + manifest.Id);
                var lens = (LensEffect)go.AddComponent(LensCatalog.ResolveType(manifest.Id));
                lens.Build();
                int count = lens.OptionalLayerCount;
                Object.DestroyImmediate(go);
                Assert.IsTrue(expected.ContainsKey(manifest.Id), "unexpected lens in the catalog: " + manifest.Id);
                Assert.AreEqual(expected[manifest.Id], count, manifest.Id + " detail part count changed");
            }
        }

        [Test]
        public void RealCatalog_ReportsItsDetailCounts_AndSurvivesTheMinimalTier()
        {
            // Guards the wiring: a lens that forgets to register details would silently
            // become un-degradable, and the audit would report zero optional layers.
            foreach (LensManifest manifest in LensCatalog.All)
            {
                var go = new GameObject("LayerBudget-" + manifest.Id);
                var lens = (LensEffect)go.AddComponent(LensCatalog.ResolveType(manifest.Id));
                lens.Build();
                Assert.Greater(lens.TotalLayerCount, 0, manifest.Id);
                int before = lens.EnabledLayerCount;
                lens.SetLayerBudget(2); // the minimal tier's cap
                Assert.LessOrEqual(lens.EnabledLayerCount, 2, manifest.Id);
                Assert.GreaterOrEqual(lens.EnabledLayerCount, 1, manifest.Id);
                Assert.LessOrEqual(lens.EnabledLayerCount, before, manifest.Id);
                Object.DestroyImmediate(go);
            }
        }
    }
}

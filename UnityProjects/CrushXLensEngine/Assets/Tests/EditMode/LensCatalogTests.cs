using System.Collections.Generic;
using NUnit.Framework;
using UnityEngine;

namespace CrushX.LensEngine.Tests
{
    public class LensCatalogTests
    {
        [Test]
        public void Catalog_HasTenUniqueRunnableEffects()
        {
            Assert.AreEqual(10, LensCatalog.All.Count);
            var ids = new HashSet<string>();
            foreach (LensManifest lens in LensCatalog.All)
            {
                Assert.IsTrue(ids.Add(lens.Id));
                Assert.IsTrue(typeof(LensEffect).IsAssignableFrom(LensCatalog.ResolveType(lens.Id)));
            }
        }

        [Test]
        public void ProceduralLens_BuildsRealGeometry()
        {
            foreach (LensManifest lens in LensCatalog.All)
            {
                var go = new GameObject("LensTest");
                var effect = (LensEffect)go.AddComponent(LensCatalog.ResolveType(lens.Id));
                effect.Build();
                Assert.Greater(go.GetComponentsInChildren<MeshRenderer>().Length, 0, lens.Id);
                Object.DestroyImmediate(go);
            }
        }

        [Test]
        public void Favorite_AndRanking_ChangeAfterUse()
        {
            var ranking = new LensPersonalization();
            ranking.Reset();
            ranking.RecordUsage("dragon");
            ranking.ToggleFavorite("dragon");
            Assert.IsTrue(ranking.IsFavorite("dragon"));
            Assert.AreEqual("dragon", ranking.Ranked()[0].Id);
            ranking.Reset();
        }

        // Manifest honesty: a lens flagged UsesExpressions must visibly react to face
        // input, and a lens not flagged must not. Nothing else catches this, because
        // the flag and the animation live in different files.
        [Test]
        public void ExpressionFlag_MatchesAnimationBehaviour()
        {
            foreach (LensManifest lens in LensCatalog.All)
            {
                var go = new GameObject("LensExpressionTest");
                var effect = (LensEffect)go.AddComponent(LensCatalog.ResolveType(lens.Id));
                effect.Build();
                effect.Animate(ExpressionSample(0f, 0f), 1.25f);
                List<Vector3> resting = PoseOf(go.transform);
                effect.Animate(ExpressionSample(1f, 1f), 1.25f);
                bool reacts = !SamePose(resting, PoseOf(go.transform));
                Assert.AreEqual(lens.UsesExpressions, reacts,
                    lens.UsesExpressions
                        ? lens.Id + " declares UsesExpressions but ignores the face sample"
                        : lens.Id + " reacts to the face sample but does not declare UsesExpressions");
                Object.DestroyImmediate(go);
            }
        }

        // Same elapsed time in both calls, so only the face sample can differ.
        private static FaceSample ExpressionSample(float blink, float mouthOpen)
        {
            return new FaceSample { Valid = true, Confidence = 1f, Blink = blink, MouthOpen = mouthOpen };
        }

        private static List<Vector3> PoseOf(Transform root)
        {
            var pose = new List<Vector3>();
            foreach (Transform part in root.GetComponentsInChildren<Transform>(true))
            {
                pose.Add(part.localRotation.eulerAngles);
                pose.Add(part.localScale);
            }
            return pose;
        }

        private static bool SamePose(List<Vector3> a, List<Vector3> b)
        {
            if (a.Count != b.Count) return false;
            for (int i = 0; i < a.Count; i++)
            {
                if ((a[i] - b[i]).sqrMagnitude > 1e-6f) return false;
            }
            return true;
        }

        [Test]
        public void UnknownLensId_IsRejected()
        {
            Assert.Throws<System.ArgumentException>(() => LensCatalog.ResolveType("unlisted-lens"));
        }
    }
}

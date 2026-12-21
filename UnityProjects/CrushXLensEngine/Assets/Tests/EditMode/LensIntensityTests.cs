using System.Collections.Generic;
using NUnit.Framework;
using UnityEngine;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// Intensity is a user-facing control with three inputs (slider, edge swipe,
    /// native bridge), so it has to be clamped, and the lenses that respond to it
    /// have to keep responding at both ends of the range.
    /// </summary>
    public class LensIntensityTests
    {
        private static FaceSample Face(float blink, float mouthOpen)
        {
            return new FaceSample { Valid = true, Confidence = 1f, Blink = blink, MouthOpen = mouthOpen };
        }

        private static List<Vector3> Pose(LensEffect effect, FaceSample face, float time)
        {
            effect.Animate(face, time);
            var pose = new List<Vector3>();
            foreach (Transform part in effect.GetComponentsInChildren<Transform>(true))
            {
                pose.Add(part.localRotation.eulerAngles);
                pose.Add(part.localScale);
            }
            return pose;
        }

        private static bool SamePose(List<Vector3> a, List<Vector3> b)
        {
            if (a.Count != b.Count) return false;
            for (int i = 0; i < a.Count; i++) if ((a[i] - b[i]).sqrMagnitude > 1e-6f) return false;
            return true;
        }

        private static LensEffect Build(string id, float intensity)
        {
            var go = new GameObject("IntensityTest-" + id);
            var effect = (LensEffect)go.AddComponent(LensCatalog.ResolveType(id));
            effect.Intensity = intensity;
            effect.Build();
            return effect;
        }

        [Test]
        public void Intensity_ClampsOutOfRangeAndFallsBackOnNaN()
        {
            LensEffect effect = Build("cat-ears", .5f);
            effect.Intensity = 5f;
            Assert.AreEqual(1f, effect.Intensity);
            effect.Intensity = -3f;
            Assert.AreEqual(0f, effect.Intensity);
            effect.Intensity = float.NaN;
            Assert.AreEqual(.5f, effect.Intensity);
            Object.DestroyImmediate(effect.gameObject);
        }

        [Test]
        public void ExpressionLenses_ChangeWhenIntensityChanges()
        {
            FaceSample face = Face(1f, 1f);
            foreach (LensManifest manifest in LensCatalog.All)
            {
                if (!manifest.UsesExpressions) continue;
                LensEffect quiet = Build(manifest.Id, 0f);
                LensEffect loud = Build(manifest.Id, 1f);
                bool differs = !SamePose(Pose(quiet, face, 1.25f), Pose(loud, face, 1.25f));
                Assert.IsTrue(differs, manifest.Id + " ignores intensity on its expression path");
                Object.DestroyImmediate(quiet.gameObject);
                Object.DestroyImmediate(loud.gameObject);
            }
        }

        [Test]
        public void ExpressionLenses_StillFollowTheFaceAtZeroIntensity()
        {
            foreach (LensManifest manifest in LensCatalog.All)
            {
                if (!manifest.UsesExpressions) continue;
                LensEffect effect = Build(manifest.Id, 0f);
                bool reacts = !SamePose(Pose(effect, Face(0f, 0f), 1.25f), Pose(effect, Face(1f, 1f), 1.25f));
                Assert.IsTrue(reacts, manifest.Id + " goes dead at intensity 0");
                Object.DestroyImmediate(effect.gameObject);
            }
        }

        [Test]
        public void LensesThatDoNotUseExpressions_AreNotRescaledByIntensity()
        {
            // Intensity must dim what opts in, not quietly resize every lens - a
            // global scale would make the whole catalog behave like a volume knob.
            FaceSample face = Face(1f, 1f);
            foreach (string id in new[] { "fox", "holo-crown", "celestial-halo", "butterfly" })
            {
                LensEffect quiet = Build(id, 0f);
                LensEffect loud = Build(id, 1f);
                Assert.IsTrue(SamePose(Pose(quiet, face, .8f), Pose(loud, face, .8f)), id + " changed with intensity");
                Object.DestroyImmediate(quiet.gameObject);
                Object.DestroyImmediate(loud.gameObject);
            }
        }
    }
}

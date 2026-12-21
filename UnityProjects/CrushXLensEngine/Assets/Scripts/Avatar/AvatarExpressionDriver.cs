using System;
using System.Collections.Generic;
using CrushX.LensEngine;
using UnityEngine;

namespace CrushX.Avatar
{
    /// <summary>
    /// Maps a real <see cref="FaceSample"/> (from any ITrackingProvider) onto avatar
    /// expression weights with half-life smoothing, confidence gating and explicit
    /// tracking-loss decay. Pure struct logic: EditMode-testable, no scene access.
    /// The driver never fabricates signals — absent channels decay to neutral.
    /// </summary>
    public sealed class AvatarExpressionDriver
    {
        public struct Settings
        {
            public float HalfLife;         // seconds to approach a fresh confident target
            public float LossHalfLife;     // seconds to decay after tracking loss
            public float MinimumConfidence;
            public double LossGraceSeconds; // hold last value briefly before decaying

            public static Settings Default => new Settings
            {
                HalfLife = .12f,
                LossHalfLife = .35f,
                MinimumConfidence = .4f,
                LossGraceSeconds = 1.5
            };
        }

        private readonly Dictionary<string, float> current = new Dictionary<string, float>();
        private readonly Settings settings;
        private double lastGoodAt = double.NaN;

        public AvatarExpressionDriver(Settings? settings = null)
        {
            this.settings = settings ?? Settings.Default;
        }

        /// <summary>Current smoothed weights (copy).</summary>
        public IReadOnlyDictionary<string, float> Current => current;

        public void Reset()
        {
            current.Clear();
            lastGoodAt = double.NaN;
        }

        private static float Lerp(float a, float b, float t) { return a + (b - a) * t; }

        private static void Blend(Dictionary<string, float> target, Dictionary<string, float> from, Dictionary<string, float> to, float alpha)
        {
            var keys = new HashSet<string>(from.Keys);
            foreach (string key in to.Keys) keys.Add(key);
            foreach (string key in keys)
            {
                from.TryGetValue(key, out float a);
                to.TryGetValue(key, out float b);
                float v = Lerp(a, b, alpha);
                if (Mathf.Abs(v) > .001f) target[key] = v;
                else target.Remove(key);
            }
        }

        private static Dictionary<string, float> TargetFrom(in FaceSample sample)
        {
            var target = new Dictionary<string, float>();
            if (!sample.Valid || sample.Confidence < .4f) return target;
            // Only channels the provider actually reports are mapped. FaceSample carries
            // MouthOpen/Blink plus the richer Expressions sample when available.
            if (sample.MouthOpen > .05f && sample.MouthOpen <= 1f) target["jawOpen"] = sample.MouthOpen;
            if (sample.Blink > .05f && sample.Blink <= 1f) target["blink"] = sample.Blink;
            if (sample.Expressions.TryGet(ExpressionSignal.Smile, out float smile) && smile > .05f)
                target["smile"] = smile;
            if (sample.Expressions.TryGet(ExpressionSignal.BrowRaise, out float brow) && brow > .05f)
                target["browRaise"] = brow;
            return target;
        }

        /// <summary>
        /// Advance the smoothing state. <paramref name="now"/> is a monotonic clock in
        /// seconds (e.g. Time.realtimeSinceStartupAsDouble); <paramref name="deltaTime"/>
        /// is the step in seconds. Returns the new smoothed weights.
        /// </summary>
        public IReadOnlyDictionary<string, float> Step(in FaceSample sample, double now, float deltaTime)
        {
            float dt = Mathf.Clamp(deltaTime, 0f, .25f);
            bool good = sample.Valid && sample.Confidence >= settings.MinimumConfidence;
            if (good) lastGoodAt = now;
            bool tracking = good || (!double.IsNaN(lastGoodAt) && now - lastGoodAt < settings.LossGraceSeconds);

            var target = new Dictionary<string, float>();
            if (good) target = TargetFrom(sample);
            else if (tracking)
            {
                foreach (var pair in current) target[pair.Key] = pair.Value;
            }

            float halfLife = tracking && good ? settings.HalfLife : settings.LossHalfLife;
            float alpha = 1f - Mathf.Pow(.5f, dt / Mathf.Max(.01f, halfLife));

            var blended = new Dictionary<string, float>();
            Blend(blended, current, target, alpha);
            current.Clear();
            foreach (var pair in blended) current[pair.Key] = pair.Value;
            return Current;
        }

        public float Get(string key) { return current.TryGetValue(key, out float v) ? v : 0f; }
    }

    /// <summary>
    /// Applies smoothed expression weights to a SkinnedMeshRenderer's blendshapes by
    /// name. Missing blendshapes are reported once, never silently assumed to exist.
    /// </summary>
    public sealed class AvatarBlendshapeApplier : MonoBehaviour
    {
        public SkinnedMeshRenderer Target;
        [Range(.01f, 1f)] public float MaximumWeight = 100f;

        private readonly Dictionary<string, int> indexCache = new Dictionary<string, int>();
        private readonly HashSet<string> missing = new HashSet<string>();
        private Mesh mesh;

        public IReadOnlyCollection<string> MissingBlendshapes => missing;

        private int IndexFor(string key)
        {
            if (indexCache.TryGetValue(key, out int cached)) return cached;
            if (mesh == null && Target != null) mesh = Target.sharedMesh;
            if (mesh == null) return -1;
            int index = mesh.GetBlendShapeIndex("Avatar_" + key);
            if (index < 0) index = mesh.GetBlendShapeIndex(key);
            indexCache[key] = index;
            return index;
        }

        public void Apply(IReadOnlyDictionary<string, float> weights)
        {
            if (Target == null || Target.sharedMesh == null) return;
            foreach (var pair in weights)
            {
                int index = IndexFor(pair.Key);
                if (index < 0)
                {
                    missing.Add(pair.Key);
                    continue;
                }
                Target.SetBlendShapeWeight(index, Mathf.Clamp(pair.Value, 0f, 1f) * MaximumWeight);
            }
            // Any channel no longer present returns to neutral.
            if (mesh != null)
            {
                for (int i = 0; i < mesh.blendShapeCount; i++)
                {
                    string name = mesh.GetBlendShapeName(i);
                    string key = name.StartsWith("Avatar_") ? name.Substring(7) : name;
                    if (!weights.ContainsKey(key)) Target.SetBlendShapeWeight(i, 0f);
                }
            }
        }

        private void OnDisable()
        {
            indexCache.Clear();
            missing.Clear();
            mesh = null;
        }
    }
}

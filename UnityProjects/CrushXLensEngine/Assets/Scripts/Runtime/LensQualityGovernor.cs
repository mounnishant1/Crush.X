using System;
using System.Collections.Generic;
using UnityEngine;

namespace CrushX.LensEngine
{
    /// <summary>Quality tiers. Names and order mirror the web runtime's `budgetFor`.</summary>
    public enum LensQualityTier { Minimal = 0, Balanced = 1, High = 2, Ultra = 3 }

    /// <summary>
    /// Measured signals. Nothing here is invented: thermal status and battery come
    /// from the Android host through <see cref="LensQualityGovernor.SetThermal"/> and
    /// the corresponding setters, because Unity has no thermal API. If the host
    /// never pushes a value, the field stays unknown and the policy says so.
    /// </summary>
    public struct LensQualitySignals
    {
        public string Thermal;          // "nominal" | "fair" | "serious" | "critical" | "unknown"
        public float? BatteryLevel;     // 0..1
        public bool? Charging;
        public float? MemoryUsedRatio;  // 0..1
        public float FpsDropRatio;      // measured, 0..1
    }

    public struct LensQualityDecision
    {
        public LensQualityTier Tier;
        public string[] Reasons;
        public int TargetFps;
        public int MaxLayers;

        public bool IsDowngrade(LensQualityDecision other) { return (int)Tier < (int)other.Tier; }
    }

    /// <summary>
    /// The single quality policy for the Unity half of Lens X.
    ///
    /// It owns only *decisions*; <see cref="LensQualityGovernor"/> applies them.
    /// No scene state is read, so the thresholds can be tested without a running
    /// player, and the tier budgets can be compared against the web runtime's
    /// budgets by a script rather than by eye.
    /// </summary>
    public static class LensQualityPolicy
    {
        // Indexed by LensQualityTier. These must equal budgetFor() in web/runtime/env.js;
        // tests/web/lens.test.mjs fails the build if they drift apart.
        private static readonly int[] FpsByTier = { 30, 60, 90, 120 };
        private static readonly int[] LayersByTier = { 2, 4, 6, 8 };

        public static int TargetFpsFor(LensQualityTier tier) { return FpsByTier[(int)tier]; }
        public static int MaxLayersFor(LensQualityTier tier) { return LayersByTier[(int)tier]; }

        public static LensQualityDecision Decide(LensQualitySignals signals, bool allowUltra = false)
        {
            var reasons = new List<string>();
            string thermal = string.IsNullOrEmpty(signals.Thermal) ? "unknown" : signals.Thermal;
            if (thermal == "serious" || thermal == "critical") reasons.Add("thermal:" + thermal);
            bool lowBattery = signals.BatteryLevel.HasValue && signals.Charging == false && signals.BatteryLevel.Value < .15f;
            if (lowBattery) reasons.Add("low-battery");
            if (signals.MemoryUsedRatio.HasValue && signals.MemoryUsedRatio.Value > .85f) reasons.Add("memory-pressure");
            if (signals.FpsDropRatio > .2f) reasons.Add("frame-drops");

            bool hard = thermal == "critical"
                || (signals.BatteryLevel.HasValue && signals.Charging == false && signals.BatteryLevel.Value < .10f)
                || signals.FpsDropRatio > .35f;

            LensQualityTier tier = LensQualityTier.Balanced;
            if (!hard)
            {
                bool healthy = (thermal == "nominal" || thermal == "unknown")
                    && (!signals.MemoryUsedRatio.HasValue || signals.MemoryUsedRatio.Value < .6f)
                    && signals.FpsDropRatio <= .2f
                    && !lowBattery;
                if (healthy) tier = LensQualityTier.High;
                // Ultra is desktop-only: no phone build of Lens X claims it. The
                // caller decides whether this device may use it.
                if (healthy && allowUltra) tier = LensQualityTier.Ultra;
            }
            else
            {
                tier = LensQualityTier.Minimal;
            }

            return new LensQualityDecision
            {
                Tier = tier,
                Reasons = reasons.ToArray(),
                TargetFps = TargetFpsFor(tier),
                MaxLayers = MaxLayersFor(tier),
            };
        }
    }

    /// <summary>
    /// Applies the policy to the running player and records why.
    ///
    /// The governor never raises quality on its own: recovery needs a measured
    /// healthy window, otherwise a lens flickers between tiers on every frame that
    /// happens to be fast. Downgrades apply immediately - a hot phone must not keep
    /// rendering at 90 fps for a second to prove it is hot.
    /// </summary>
    public sealed class LensQualityGovernor : MonoBehaviour
    {
        public const string ThermalUnknown = "unknown";
        [Range(.5f, 10f)] public float HealthyWindowSeconds = 3f;
        [Range(.5f, 5f)] public float SampleWindowSeconds = 1f;

        private LensQualitySignals signals = new LensQualitySignals { Thermal = ThermalUnknown };
        private LensQualityTier pendingUpgrade = (LensQualityTier)(-1);
        private float pendingSince = -1;
        private float sampleStart;
        private int framesInWindow;
        private float baselineFps;
        private LensQualityDecision current;

        public LensQualityTier Tier { get { return current.Tier; } }
        public int MaxLayers { get { return current.MaxLayers; } }
        public string[] Reasons { get { return current.Reasons ?? Array.Empty<string>(); } }

        private static readonly string[] ThermalWords = { "unknown", "nominal", "fair", "serious", "critical" };

        /// <summary>
        /// Measured thermal status pushed by the Android host. Never guessed, and
        /// never trusted: the payload arrives over UnitySendMessage, so an unknown
        /// word is treated as "unknown" rather than copied into the decision.
        /// </summary>
        public void SetThermal(string status)
        {
            string word = (status ?? string.Empty).Trim().ToLowerInvariant();
            foreach (string allowed in ThermalWords)
            {
                if (word == allowed) { signals.Thermal = word; return; }
            }
            if (word.Length > 0) Debug.LogWarning("LensQualityGovernor: ignoring thermal status '" + word + "'");
            signals.Thermal = ThermalUnknown;
        }

        public void SetBattery(float level01, bool charging)
        {
            signals.BatteryLevel = Mathf.Clamp01(level01);
            signals.Charging = charging;
        }

        public void SetMemoryUsedRatio(float ratio) { signals.MemoryUsedRatio = Mathf.Clamp01(ratio); }

        private void Awake()
        {
            sampleStart = Time.unscaledTime;
            current = Evaluate();
            Apply();
        }

        private void Update()
        {
            framesInWindow += 1;
            float elapsed = Time.unscaledTime - sampleStart;
            if (elapsed < SampleWindowSeconds) return;

            float measured = framesInWindow / Mathf.Max(elapsed, .0001f);
            framesInWindow = 0;
            sampleStart = Time.unscaledTime;
            baselineFps = baselineFps <= 0 ? measured : Mathf.Lerp(baselineFps, measured, .3f);
            signals.FpsDropRatio = baselineFps > 1 ? Mathf.Clamp01(1f - measured / baselineFps) : 0;

            LensQualityDecision decision = Evaluate();
            if (decision.Tier == current.Tier)
            {
                pendingUpgrade = (LensQualityTier)(-1);
                pendingSince = -1;
                return;
            }
            if ((int)decision.Tier < (int)current.Tier)
            {
                current = decision;
                Apply();
                pendingUpgrade = (LensQualityTier)(-1);
                pendingSince = -1;
                return;
            }
            // Upgrade: the same higher tier has to be requested continuously for the
            // whole healthy window, otherwise one fast second buys a permanent tier.
            if (pendingUpgrade != decision.Tier)
            {
                pendingUpgrade = decision.Tier;
                pendingSince = Time.unscaledTime;
            }
            if (Time.unscaledTime - pendingSince < HealthyWindowSeconds) return;
            current = decision;
            Apply();
            pendingUpgrade = (LensQualityTier)(-1);
            pendingSince = -1;
        }

        private LensQualityDecision Evaluate()
        {
            return LensQualityPolicy.Decide(signals);
        }

        private void Apply()
        {
            Application.targetFrameRate = current.TargetFps;
            // MaxLayers is reported, not yet enforced: no lens classifies its parts as
            // optional, so there is nothing honest to switch off. Lenses read the tier
            // through <see cref="Tier"/>; enforcement is tracked in
            // reports/LENS_X_R1_STATUS.md rather than pretended here.
        }

        public Dictionary<string, object> Diagnostics()
        {
            return new Dictionary<string, object>
            {
                { "tier", current.Tier.ToString() },
                { "targetFps", current.TargetFps },
                { "maxLayers", current.MaxLayers },
                { "reasons", Reasons },
                { "thermal", signals.Thermal },
                { "battery", signals.BatteryLevel },
                { "fpsDropRatio", signals.FpsDropRatio },
            };
        }
    }
}

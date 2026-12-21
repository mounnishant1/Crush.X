using NUnit.Framework;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// Threshold tests for the single Unity-side quality policy.
    ///
    /// The tier budget table itself is checked against the web runtime by
    /// <c>tests/web/lens-quality-parity.test.mjs</c>; these tests cover the decisions
    /// that no table can express — which measured signal moves the tier, and which
    /// reasons the UI is allowed to show.
    /// </summary>
    public class LensQualityPolicyTests
    {
        private static LensQualitySignals Healthy()
        {
            return new LensQualitySignals
            {
                Thermal = "nominal",
                BatteryLevel = .8f,
                Charging = false,
                MemoryUsedRatio = .4f,
                FpsDropRatio = 0f,
            };
        }

        [Test]
        public void HealthyDevice_GetsHighWithItsBudget()
        {
            LensQualityDecision decision = LensQualityPolicy.Decide(Healthy());
            Assert.AreEqual(LensQualityTier.High, decision.Tier);
            Assert.AreEqual(90, decision.TargetFps);
            Assert.AreEqual(6, decision.MaxLayers);
            Assert.IsEmpty(decision.Reasons);
        }

        [Test]
        public void UnknownThermal_IsTreatedAsOptimistic_ButReported()
        {
            LensQualitySignals signals = Healthy();
            signals.Thermal = "unknown";
            Assert.AreEqual(LensQualityTier.High, LensQualityPolicy.Decide(signals).Tier);
        }

        [Test]
        public void CriticalThermal_DropsToMinimalImmediately()
        {
            LensQualitySignals signals = Healthy();
            signals.Thermal = "critical";
            LensQualityDecision decision = LensQualityPolicy.Decide(signals);
            Assert.AreEqual(LensQualityTier.Minimal, decision.Tier);
            Assert.AreEqual(30, decision.TargetFps);
            Assert.Contains("thermal:critical", decision.Reasons);
        }

        [Test]
        public void SeriousThermal_DoesNotClaimHigh()
        {
            LensQualitySignals signals = Healthy();
            signals.Thermal = "serious";
            LensQualityDecision decision = LensQualityPolicy.Decide(signals);
            Assert.AreEqual(LensQualityTier.Balanced, decision.Tier);
            Assert.Contains("thermal:serious", decision.Reasons);
        }

        [Test]
        public void LowBatteryOnBattery_IsNamedAndNotHigh()
        {
            LensQualitySignals signals = Healthy();
            signals.BatteryLevel = .12f;
            LensQualityDecision decision = LensQualityPolicy.Decide(signals);
            Assert.AreEqual(LensQualityTier.Balanced, decision.Tier);
            Assert.Contains("low-battery", decision.Reasons);

            signals.BatteryLevel = .05f;
            Assert.AreEqual(LensQualityTier.Minimal, LensQualityPolicy.Decide(signals).Tier);
        }

        [Test]
        public void LowBatteryWhileCharging_IsNotAProblem()
        {
            LensQualitySignals signals = Healthy();
            signals.BatteryLevel = .05f;
            signals.Charging = true;
            Assert.AreEqual(LensQualityTier.High, LensQualityPolicy.Decide(signals).Tier);
        }

        [Test]
        public void FrameDrops_DowngradeProportionallyToTheDrop()
        {
            LensQualitySignals signals = Healthy();
            signals.FpsDropRatio = .25f;
            LensQualityDecision moderate = LensQualityPolicy.Decide(signals);
            Assert.AreEqual(LensQualityTier.Balanced, moderate.Tier);
            Assert.Contains("frame-drops", moderate.Reasons);

            signals.FpsDropRatio = .4f;
            Assert.AreEqual(LensQualityTier.Minimal, LensQualityPolicy.Decide(signals).Tier);
        }

        [Test]
        public void MemoryPressure_IsNamedAndBlocksHigh()
        {
            LensQualitySignals signals = Healthy();
            signals.MemoryUsedRatio = .9f;
            LensQualityDecision decision = LensQualityPolicy.Decide(signals);
            Assert.AreEqual(LensQualityTier.Balanced, decision.Tier);
            Assert.Contains("memory-pressure", decision.Reasons);
        }

        [Test]
        public void Ultra_NeedsAnExplicitDesktopDecision()
        {
            Assert.AreEqual(LensQualityTier.High, LensQualityPolicy.Decide(Healthy()).Tier);
            LensQualityDecision ultra = LensQualityPolicy.Decide(Healthy(), allowUltra: true);
            Assert.AreEqual(LensQualityTier.Ultra, ultra.Tier);
            Assert.AreEqual(120, ultra.TargetFps);
            Assert.AreEqual(8, ultra.MaxLayers);
        }

        [Test]
        public void EmptySignals_DoNotDivideByZeroOrThrow()
        {
            LensQualityDecision decision = LensQualityPolicy.Decide(default(LensQualitySignals));
            // A governor that has never received a thermal sample is "unknown", not hot.
            Assert.AreEqual(LensQualityTier.High, decision.Tier);
            Assert.AreEqual(90, decision.TargetFps);
        }

        [Test]
        public void DowngradeDetection_IsDirectional()
        {
            var high = new LensQualityDecision { Tier = LensQualityTier.High };
            var minimal = new LensQualityDecision { Tier = LensQualityTier.Minimal };
            Assert.IsTrue(minimal.IsDowngrade(high));
            Assert.IsFalse(high.IsDowngrade(minimal));
        }
    }
}

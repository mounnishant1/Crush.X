using NUnit.Framework;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// Properties of the smoothing used for expressions, including the one that
    /// protects the default configuration: with no expression source
    /// (<c>MeshExpressions = false</c>) the smoothed value must stay exactly 0, so the
    /// estimator work cannot change how the shipped provider behaves.
    /// </summary>
    public class FaceSmoothingTests
    {
        [Test]
        public void ZeroTargetFromZero_StaysExactlyZero()
        {
            float value = 0f;
            for (int i = 0; i < 200; i++) value = FaceSmoothing.Step(value, 0f, 1f / 60f, .05f);
            Assert.AreEqual(0f, value, "expressions must not drift when the provider reports none");
        }

        [Test]
        public void AfterOneHalfLife_HalfTheDistanceIsCovered()
        {
            float value = FaceSmoothing.Step(0f, 1f, .05f, .05f);
            Assert.AreEqual(.5f, value, 1e-4f);
        }

        [Test]
        public void SmoothingConvergesAndNeverOvershoots()
        {
            float value = 0f;
            float previous = -1f;
            for (int i = 0; i < 60; i++)
            {
                value = FaceSmoothing.Step(value, .8f, 1f / 60f, .05f);
                Assert.GreaterOrEqual(value, previous, "smoothing must be monotonic toward the target");
                Assert.LessOrEqual(value, .8f, "smoothing must not overshoot");
                previous = value;
            }
            Assert.Greater(value, .79f);
        }

        [Test]
        public void FrameRateIndependence_IsWithinTolerance()
        {
            float slow = 0f, fast = 0f;
            for (int i = 0; i < 6; i++) slow = FaceSmoothing.Step(slow, 1f, 1f / 30f, .1f);   // 0.2s at 30fps
            for (int i = 0; i < 12; i++) fast = FaceSmoothing.Step(fast, 1f, 1f / 60f, .1f);  // 0.2s at 60fps
            Assert.AreEqual(slow, fast, .02f);
        }

        [Test]
        public void NaNAndBadTiming_DoNotPoisonTheValue()
        {
            Assert.AreEqual(.3f, FaceSmoothing.Step(.3f, float.NaN, .016f, .05f), "a NaN sample keeps the old value");
            Assert.AreEqual(.7f, FaceSmoothing.Step(float.NaN, .7f, .016f, .05f), "a NaN state recovers to the sample");
            Assert.AreEqual(1f, FaceSmoothing.Step(0f, 1f, 0f, .05f), "a zero delta with zero half-life is a snap");
            Assert.AreEqual(.5f, FaceSmoothing.Step(0f, .5f, .016f, 0f), "half-life 0 means no smoothing");
        }

        [Test]
        public void HugeDelta_IsClampedRatherThanSnappingTheWholeWay()
        {
            // A long hitch must not teleport expressions to the target: the clamp keeps
            // the first frame after a stall continuous.
            float value = FaceSmoothing.Step(0f, 1f, 5f, .05f);
            Assert.Less(value, 1f);
            Assert.Greater(value, .7f);
        }
    }
}

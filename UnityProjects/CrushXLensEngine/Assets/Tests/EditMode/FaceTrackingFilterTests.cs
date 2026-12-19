using NUnit.Framework;
using UnityEngine;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// Deterministic regression tests for the face-sample filter: acquisition snap, pose
    /// smoothing, tracking-loss timeout and recovery. Callers supply exact time values, so
    /// these tests do not depend on wall-clock or frame timing.
    /// </summary>
    public class FaceTrackingFilterTests
    {
        private static FaceSample Sample(Vector3 position, float confidence = 1f, bool valid = true)
        {
            return new FaceSample
            {
                Valid = valid,
                Position = position,
                Rotation = Quaternion.identity,
                Confidence = confidence,
                Timestamp = 0
            };
        }

        [Test]
        public void FirstValidSample_SnapsWithoutInterpolation()
        {
            var filter = new FaceTrackingFilter();
            Assert.IsTrue(filter.Advance(Sample(new Vector3(1f, 2f, 3f)), true, 0f, 0f));
            Assert.AreEqual(new Vector3(1f, 2f, 3f), filter.Current.Position);
            Assert.IsTrue(filter.IsTracking);
        }

        [Test]
        public void ConsecutiveSamples_SmoothTowardTarget()
        {
            var filter = new FaceTrackingFilter();
            filter.Advance(Sample(Vector3.zero), true, 0f, 0f);
            filter.Advance(Sample(new Vector3(1f, 0f, 0f)), true, 0.1f, 0.1f);
            float x = filter.Current.Position.x;
            Assert.Greater(x, 0f);
            Assert.Less(x, 1f);
        }

        [Test]
        public void Smoothing_MovesMonotonicallyOverFrames()
        {
            var filter = new FaceTrackingFilter();
            filter.Advance(Sample(Vector3.zero), true, 0f, 0f);
            float previous = 0f;
            for (int i = 1; i <= 5; i++)
            {
                filter.Advance(Sample(new Vector3(1f, 0f, 0f)), true, i * 0.05f, 0.05f);
                float x = filter.Current.Position.x;
                Assert.GreaterOrEqual(x, previous);
                Assert.Less(x, 1f);
                previous = x;
            }
        }

        [Test]
        public void SmoothingDelta_IsClamped()
        {
            var filter = new FaceTrackingFilter();
            filter.Advance(Sample(Vector3.zero), true, 0f, 0f);
            filter.Advance(Sample(new Vector3(1f, 0f, 0f)), true, 0.2f, 10f);
            float clamped = filter.Current.Position.x;

            filter.Reset();
            filter.Advance(Sample(Vector3.zero), true, 0f, 0f);
            filter.Advance(Sample(new Vector3(1f, 0f, 0f)), true, 0.2f, FaceTrackingFilter.MaxSmoothDelta);
            Assert.AreEqual(filter.Current.Position.x, clamped, 1e-5f);
        }

        [Test]
        public void RotationSmoothing_StaysBetweenQuaternions()
        {
            var filter = new FaceTrackingFilter();
            FaceSample a = Sample(Vector3.zero);
            a.Rotation = Quaternion.identity;
            filter.Advance(a, true, 0f, 0f);
            FaceSample b = Sample(Vector3.zero);
            b.Rotation = Quaternion.Euler(0f, 90f, 0f);
            filter.Advance(b, true, 0.1f, 0.1f);
            float yaw = filter.Current.Rotation.eulerAngles.y;
            Assert.Greater(yaw, 0.1f);
            Assert.Less(yaw, 89.9f);
        }

        [Test]
        public void TrackingLoss_HoldsLastPoseWithinTimeout()
        {
            var filter = new FaceTrackingFilter();
            filter.Advance(Sample(new Vector3(0.5f, 0f, 0f)), true, 10f, 0f);
            FaceSample none = default;
            Assert.IsTrue(filter.Advance(none, false, 10.1f, 0.1f));
            Assert.AreEqual(new Vector3(0.5f, 0f, 0f), filter.Current.Position);
        }

        [Test]
        public void TrackingLoss_DropsAfterTimeout()
        {
            var filter = new FaceTrackingFilter();
            filter.Advance(Sample(Vector3.one), true, 10f, 0f);
            FaceSample none = default;
            Assert.IsFalse(filter.Advance(none, false, 10.4f, 0.1f));
            Assert.IsFalse(filter.IsTracking);
            Assert.IsFalse(filter.Current.Valid);
        }

        [Test]
        public void RecoveryAfterDrop_SnapsToNewPose()
        {
            var filter = new FaceTrackingFilter();
            filter.Advance(Sample(Vector3.zero), true, 0f, 0f);
            FaceSample none = default;
            filter.Advance(none, false, 1f, 0.1f);
            Assert.IsTrue(filter.Advance(Sample(new Vector3(2f, 2f, 2f)), true, 1.5f, 0.1f));
            Assert.AreEqual(new Vector3(2f, 2f, 2f), filter.Current.Position);
        }

        [Test]
        public void GapLongerThanTimeout_SnapsInsteadOfSmoothing()
        {
            var filter = new FaceTrackingFilter();
            filter.Advance(Sample(Vector3.zero), true, 0f, 0f);
            filter.Advance(Sample(new Vector3(3f, 0f, 0f)), true, 1f, 0.5f);
            Assert.AreEqual(3f, filter.Current.Position.x);
        }

        [Test]
        public void LowConfidenceSample_IsRejected()
        {
            var filter = new FaceTrackingFilter();
            Assert.IsFalse(filter.Advance(Sample(new Vector3(1f, 0f, 0f), 0.39f), true, 0f, 0f));
            Assert.IsFalse(filter.IsTracking);
            Assert.IsFalse(filter.Current.Valid);
        }

        [Test]
        public void InvalidSample_IsRejectedEvenWithHighConfidence()
        {
            var filter = new FaceTrackingFilter();
            Assert.IsFalse(filter.Advance(Sample(Vector3.one, 1f, false), true, 0f, 0f));
        }

        [Test]
        public void MissingSample_IsRejected()
        {
            var filter = new FaceTrackingFilter();
            FaceSample ignored = Sample(Vector3.one);
            Assert.IsFalse(filter.Advance(ignored, false, 0f, 0f));
        }

        [Test]
        public void Configure_MinimumConfidenceGatesSamples()
        {
            var filter = new FaceTrackingFilter();
            filter.Configure(.06f, .045f, .35f, .9f);
            Assert.IsFalse(filter.Advance(Sample(Vector3.one, .85f), true, 0f, 0f));
            Assert.IsTrue(filter.Advance(Sample(Vector3.one, .95f), true, 0f, 0f));
        }

        [Test]
        public void Reset_ClearsStateAndForcesNextSnap()
        {
            var filter = new FaceTrackingFilter();
            filter.Advance(Sample(Vector3.one), true, 5f, 0f);
            filter.Reset();
            Assert.IsFalse(filter.IsTracking);
            Assert.IsFalse(filter.Current.Valid);
            filter.Advance(Sample(new Vector3(7f, 0f, 0f)), true, 5.05f, 0.05f);
            Assert.AreEqual(7f, filter.Current.Position.x);
        }
    }
}

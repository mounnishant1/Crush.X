using UnityEngine;

namespace CrushX.LensEngine
{
    /// <summary>
    /// Deterministic face-sample filter: confidence gate, acquisition snap, exponential pose
    /// smoothing and tracking-loss timeout. Pure C# with caller-supplied time so EditMode tests
    /// can drive exact timestamps and deltas. <see cref="FaceTrackingManager"/> is the
    /// MonoBehaviour host that feeds it live samples.
    /// </summary>
    public sealed class FaceTrackingFilter
    {
        public const float MaxSmoothDelta = .1f;
        public const float DefaultPositionHalfLife = .06f;
        public const float DefaultRotationHalfLife = .045f;
        public const float DefaultTrackingTimeout = .35f;
        public const float DefaultMinimumConfidence = .4f;

        private float positionHalfLife = DefaultPositionHalfLife;
        private float rotationHalfLife = DefaultRotationHalfLife;
        private float trackingTimeout = DefaultTrackingTimeout;
        private float minimumConfidence = DefaultMinimumConfidence;

        private FaceSample current;
        private float lastGoodAt = -100f;
        private bool initialized;

        public FaceSample Current { get { return current; } }
        public bool IsTracking { get; private set; }

        public void Configure(float positionHalfLife, float rotationHalfLife, float trackingTimeout, float minimumConfidence)
        {
            this.positionHalfLife = Mathf.Max(.0001f, positionHalfLife);
            this.rotationHalfLife = Mathf.Max(.0001f, rotationHalfLife);
            this.trackingTimeout = Mathf.Max(0f, trackingTimeout);
            this.minimumConfidence = minimumConfidence;
        }

        /// <summary>
        /// Advance the filter with the latest provider sample. <paramref name="now"/> and
        /// <paramref name="deltaTime"/> are unscaled seconds supplied by the caller so results
        /// are deterministic in tests. Returns the resulting tracking state.
        /// </summary>
        public bool Advance(in FaceSample incoming, bool hasSample, float now, float deltaTime)
        {
            bool good = hasSample && incoming.Valid && incoming.Confidence >= minimumConfidence;
            if (good)
            {
                // Snap on first acquisition and after any gap longer than the timeout so the
                // effect never interpolates from a stale or zero pose.
                if (!initialized || now - lastGoodAt > trackingTimeout)
                {
                    current = incoming;
                    initialized = true;
                }
                else
                {
                    float dt = Mathf.Clamp(deltaTime, 0f, MaxSmoothDelta);
                    float p = 1f - Mathf.Pow(.5f, dt / positionHalfLife);
                    float r = 1f - Mathf.Pow(.5f, dt / rotationHalfLife);
                    FaceSample smoothed = incoming;
                    smoothed.Position = Vector3.Lerp(current.Position, incoming.Position, p);
                    smoothed.Rotation = Quaternion.Slerp(current.Rotation, incoming.Rotation, r);
                    current = smoothed;
                }
                lastGoodAt = now;
                IsTracking = true;
            }
            else
            {
                // Hold the last good pose briefly during glitches, then drop tracking entirely.
                IsTracking = initialized && now - lastGoodAt < trackingTimeout;
                if (!IsTracking)
                {
                    initialized = false;
                    current = default;
                }
            }
            return IsTracking;
        }

        /// <summary>Drop all tracking state (provider swap, app pause, teardown).</summary>
        public void Reset()
        {
            current = default;
            initialized = false;
            IsTracking = false;
            lastGoodAt = -100f;
        }
    }
}

using UnityEngine;

namespace CrushX.LensEngine
{
    /// <summary>
    /// Frame-rate independent smoothing for tracked values.
    ///
    /// Extracted from <see cref="FaceTrackingManager"/> so the "zero in, zero out"
    /// property can be tested directly: when the provider reports no expressions
    /// (the default <c>MeshExpressions = false</c> path), smoothing must leave
    /// MouthOpen and Blink at exactly 0 rather than drifting toward some resting
    /// value and animating lenses that the device cannot actually drive.
    /// </summary>
    public static class FaceSmoothing
    {
        /// <summary>
        /// Move `current` toward `target`. `halfLife` is the time to cover half the
        /// remaining distance, so the result does not depend on frame rate.
        /// </summary>
        public static float Step(float current, float target, float deltaSeconds, float halfLife)
        {
            if (float.IsNaN(target)) return current;
            if (float.IsNaN(current)) return target;
            if (halfLife <= 0f) return target;
            float dt = Mathf.Clamp(deltaSeconds, 0f, .1f);
            float k = 1f - Mathf.Pow(.5f, dt / halfLife);
            return Mathf.Lerp(current, target, k);
        }
    }
}

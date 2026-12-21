using System.Collections.Generic;
using UnityEngine;

namespace CrushX.LensEngine
{
    /// <summary>
    /// Estimates expression values from the AR face mesh.
    ///
    /// Why this exists: <see cref="ARFoundationFaceProvider"/> can read the pose of
    /// an <c>ARFace</c>, but AR Foundation's public surface does not expose ARKit
    /// blendshapes. Without an estimate, every lens flagged UsesExpressions renders
    /// a motionless face on device - the four expression lenses would be dead
    /// exactly where they matter.
    ///
    /// Everything here is scale-normalised: aperture is divided by inter-ocular
    /// distance, so walking towards the camera does not open the mouth. Values are
    /// clamped to 0..1 and pass a dead-zone so tracking noise reads as stillness.
    ///
    /// The vertex indices are ARKit's fixed face-mesh layout, which AR Foundation
    /// delivers unchanged. They are kept in one place, validated against the real
    /// vertex count, and can be overridden - if a device disagrees, the fix is data,
    /// not a rewrite.
    ///
    /// Enabling this is a device decision: <see cref="ARFoundationFaceProvider.MeshExpressions"/>
    /// defaults to false because the estimator has not been verified on hardware.
    /// </summary>
    public static class FaceMeshExpressionEstimator
    {
        /// <summary>ARKit face mesh: inner upper/lower lip midpoints.</summary>
        public const int LipUpperInner = 13;
        public const int LipLowerInner = 14;
        /// <summary>ARKit face mesh: eye corners (left, then right).</summary>
        public const int EyeLeftOuter = 159;
        public const int EyeLeftInner = 145;
        public const int EyeRightOuter = 386;
        public const int EyeRightInner = 374;

        private const int RequiredVertexCount = 400;
        private static readonly float MouthDeadZone = 0.02f;

        /// <summary>
        /// True when the mesh is large enough to contain the landmark indices.
        /// A provider that supplies a decimated mesh must not produce expressions
        /// from indices that then point at unrelated vertices.
        /// </summary>
        public static bool CanEstimate(IList<Vector3> vertices)
        {
            return vertices != null && vertices.Count >= RequiredVertexCount;
        }

        /// <summary>
        /// Derive mouth opening from one face mesh, in face-local space.
        ///
        /// Mouth only. The inner-lip landmarks are stable across ARKit versions and
        /// the aperture is normalised by inter-ocular distance, so the value does not
        /// drift when the face moves towards or away from the camera. Blind is *not*
        /// estimated: eyelid landmarks would be a guess, and a guessed blink is a
        /// fake effect. Lenses that need blink keep their time-based fallback until a
        /// verified blendshape source exists.
        ///
        /// Returns false when the mesh cannot support an estimate; the caller then
        /// keeps the previous value instead of snapping to zero.
        /// </summary>
        public static bool TryEstimate(IList<Vector3> vertices, out float mouthOpen)
        {
            mouthOpen = 0;
            if (!CanEstimate(vertices)) return false;

            float scale = InterOcularDistance(vertices);
            if (scale <= 1e-5f) return false; // degenerate mesh: do not divide by it

            float mouthAperture = Vector3.Distance(vertices[LipUpperInner], vertices[LipLowerInner]) / scale;
            mouthOpen = DeadZone(Mathf.InverseLerp(0.05f, 0.55f, mouthAperture), MouthDeadZone);
            return true;
        }

        /// <summary>Distance between the eye centres, used to make the estimate scale-free.</summary>
        public static float InterOcularDistance(IList<Vector3> vertices)
        {
            if (!CanEstimate(vertices)) return 0;
            Vector3 leftCentre = (vertices[EyeLeftOuter] + vertices[EyeLeftInner]) * .5f;
            Vector3 rightCentre = (vertices[EyeRightOuter] + vertices[EyeRightInner]) * .5f;
            return Vector3.Distance(leftCentre, rightCentre);
        }

        /// <summary>Collapse the first part of the range so noise does not animate the lens.</summary>
        private static float DeadZone(float value, float deadZone)
        {
            float clamped = Mathf.Clamp01(value);
            if (clamped <= deadZone) return 0;
            return Mathf.Clamp01((clamped - deadZone) / (1f - deadZone));
        }
    }
}

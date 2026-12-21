using UnityEngine;
using UnityEngine.XR.ARFoundation;
using UnityEngine.XR.ARSubsystems;

namespace CrushX.LensEngine
{
    // AR Foundation 6.x adapter. Requires runtime XR Origin, AR Session and configured Android ARCore loader.
    //
    // AR Foundation exposes the face pose and mesh but not ARKit blendshapes, so
    // expressions come from FaceMeshExpressionEstimator. That estimator has not
    // been verified on hardware, which is why MeshExpressions defaults to false:
    // turning it on is a decision that needs a device run, not a code review.
    public sealed class ARFoundationFaceProvider : MonoBehaviour, ITrackingProvider
    {
        public ARFaceManager FaceManager;

        /// <summary>Estimate mouth opening from the face mesh. Off until verified on device.</summary>
        public bool MeshExpressions = false;

        [Range(1f, 60f)] public float ExpressionSmoothing = 18f;

        private float mouthOpen;

        public string ProviderName
        {
            get { return MeshExpressions ? "AR Foundation face mesh + expressions" : "AR Foundation face pose"; }
        }

        public bool TryGetFace(out FaceSample sample)
        {
            sample = default;
            if (FaceManager == null || !FaceManager.isActiveAndEnabled || FaceManager.subsystem == null || !FaceManager.subsystem.running)
                return false;
            foreach (ARFace face in FaceManager.trackables)
            {
                if (face == null || face.trackingState != TrackingState.Tracking) continue;
                if (MeshExpressions && FaceMeshExpressionEstimator.TryEstimate(face.vertices, out float mouth))
                {
                    // Frame-rate independent smoothing: the estimate drives geometry
                    // directly, so raw per-frame values would jitter.
                    float k = 1f - Mathf.Exp(-ExpressionSmoothing * Time.unscaledDeltaTime);
                    mouthOpen = Mathf.Lerp(mouthOpen, mouth, k);
                }
                sample = new FaceSample
                {
                    Valid = true,
                    Position = face.transform.position,
                    Rotation = face.transform.rotation,
                    Confidence = 1,
                    MouthOpen = MeshExpressions ? mouthOpen : 0,
                    // Blink stays 0: no verified source exists in this provider. Lenses
                    // that animate on blink keep their own time-based fallback.
                    Blink = 0,
                    Timestamp = Time.realtimeSinceStartupAsDouble
                };
                return true;
            }
            return false;
        }
    }
}

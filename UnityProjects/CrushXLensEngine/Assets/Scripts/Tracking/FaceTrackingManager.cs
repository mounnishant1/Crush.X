using UnityEngine;

namespace CrushX.LensEngine
{
    /// <summary>
    /// MonoBehaviour host for <see cref="FaceTrackingFilter"/>. Owns the provider lifetime
    /// checks and feeds unscaled time into the filter. The provider is held as a
    /// <see cref="MonoBehaviour"/> reference (not an interface) so Unity's destroyed-object
    /// semantics apply: a destroyed provider can never keep feeding ghost samples.
    /// </summary>
    public sealed class FaceTrackingManager : MonoBehaviour
    {
        public MonoBehaviour ProviderComponent;
        [Range(.01f, .5f)] public float PositionHalfLife = FaceTrackingFilter.DefaultPositionHalfLife;
        [Range(.01f, .5f)] public float RotationHalfLife = FaceTrackingFilter.DefaultRotationHalfLife;
        [Range(.05f, 1)] public float TrackingTimeout = FaceTrackingFilter.DefaultTrackingTimeout;
        [Range(0, 1)] public float MinimumConfidence = FaceTrackingFilter.DefaultMinimumConfidence;

        private readonly FaceTrackingFilter filter = new FaceTrackingFilter();
        private ITrackingProvider provider;

        public FaceSample Current { get { return filter.Current; } }
        public bool IsTracking { get { return filter.IsTracking; } }

        public string ProviderName
        {
            get
            {
                // ProviderComponent == null uses UnityEngine.Object's overload and catches
                // destroyed components; the interface check alone cannot.
                return ProviderComponent == null || provider == null ? "None" : provider.ProviderName;
            }
        }

        public void SetProvider(MonoBehaviour component)
        {
            ProviderComponent = component;
            provider = component as ITrackingProvider;
            filter.Reset();
        }

        /// <summary>Drop tracking state when the app pauses so stale poses never resume mid-effect.</summary>
        public void SuspendTracking() { filter.Reset(); }

        /// <summary>Resume tracking; the next valid sample snaps instead of interpolating.</summary>
        public void ResumeTracking() { filter.Reset(); }

        private void OnDisable() { filter.Reset(); }

        private void Update()
        {
            MonoBehaviour providerComponent = ProviderComponent;
            if (providerComponent == null)
            {
                provider = null;
                FaceSample empty = default;
                filter.Advance(empty, false, Time.unscaledTime, Time.unscaledDeltaTime);
                return;
            }
            if (provider == null || !ReferenceEquals(provider, providerComponent))
                provider = providerComponent as ITrackingProvider;

            filter.Configure(PositionHalfLife, RotationHalfLife, TrackingTimeout, MinimumConfidence);

            FaceSample incoming = default;
            bool hasSample = provider != null && provider.TryGetFace(out incoming);
            filter.Advance(incoming, hasSample, Time.unscaledTime, Time.unscaledDeltaTime);
        }
    }
}

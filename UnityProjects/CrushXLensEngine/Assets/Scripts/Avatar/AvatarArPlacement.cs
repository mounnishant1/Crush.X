using System.Collections.Generic;
using CrushX.LensEngine;
using UnityEngine;
using UnityEngine.XR.ARFoundation;
using UnityEngine.XR.ARSubsystems;

namespace CrushX.Avatar
{
    public enum AvatarPlacementMode { Unavailable, Plane, Face }

    /// <summary>
    /// Places the avatar in a real AR scene: plane raycasts (ARRaycastManager)
    /// or a tracked face pose from any ITrackingProvider. Explicit state machine —
    /// without a running AR session the mode is Unavailable and the avatar is not
    /// moved. No simulated placement: every pose comes from a real AR subsystem.
    /// </summary>
    public sealed class AvatarArPlacement : MonoBehaviour
    {
        [Header("AR (required for plane mode)")]
        public ARRaycastManager RaycastManager;
        public ARSession Session;

        [Header("Face attachment (optional)")]
        public MonoBehaviour TrackingProviderComponent; // must implement ITrackingProvider
        [Range(0f, 1f)] public float MinimumFaceConfidence = .5f;
        public bool AttachToFace;

        [Header("Avatar")]
        public Transform AvatarRoot;
        [Range(.05f, 2f)] public float PlaneScaleMeters = 1f;

        private static readonly List<ARRaycastHit> Hits = new List<ARRaycastHit>();
        private ITrackingProvider provider;
        private MonoBehaviour boundProvider;

        public AvatarPlacementMode Mode { get; private set; } = AvatarPlacementMode.Unavailable;
        public string LastStatus { get; private set; } = "AR session not ready";

        private ITrackingProvider Provider
        {
            get
            {
                if (TrackingProviderComponent != boundProvider)
                {
                    boundProvider = TrackingProviderComponent;
                    provider = TrackingProviderComponent as ITrackingProvider;
                }
                return provider;
            }
        }

        private bool SessionReady
        {
            get { return Session != null && Session.enabled && ARSession.state == ARSessionState.Ready; }
        }

        /// <summary>Raycast a screen point onto real AR planes. False when unavailable.</summary>
        public bool TryPlaceOnPlane(Vector2 screenPoint)
        {
            if (AvatarRoot == null) { LastStatus = "avatar root not assigned"; Mode = AvatarPlacementMode.Unavailable; return false; }
            if (RaycastManager == null || !SessionReady)
            {
                Mode = AvatarPlacementMode.Unavailable;
                LastStatus = "AR session not ready";
                return false;
            }
            Hits.Clear();
            if (!RaycastManager.Raycast(screenPoint, Hits, TrackableType.PlaneWithinPolygon) || Hits.Count == 0)
            {
                LastStatus = "no plane hit at this point";
                return false;
            }
            // Nearest hit is the real plane pose reported by ARCore.
            ARRaycastHit best = Hits[0];
            for (int i = 1; i < Hits.Count; i++)
                if (Hits[i].distance < best.distance) best = Hits[i];
            AvatarRoot.SetPositionAndRotation(best.pose.position, best.pose.rotation);
            AvatarRoot.localScale = Vector3.one * PlaneScaleMeters;
            Mode = AvatarPlacementMode.Plane;
            LastStatus = "placed on plane (trackable " + best.trackableId + ")";
            return true;
        }

        /// <summary>
        /// Attach the avatar to the currently tracked face. Uses only the real
        /// provider pose; low-confidence or missing samples leave the avatar put.
        /// </summary>
        public bool TryAttachToFace()
        {
            if (AvatarRoot == null) { LastStatus = "avatar root not assigned"; return false; }
            if (!AttachToFace) { LastStatus = "face attachment disabled"; return false; }
            ITrackingProvider current = Provider;
            if (current == null || !current.TryGetFace(out FaceSample sample))
            {
                Mode = AvatarPlacementMode.Unavailable;
                LastStatus = "no face tracking sample";
                return false;
            }
            if (!sample.Valid || sample.Confidence < MinimumFaceConfidence)
            {
                LastStatus = "face sample below confidence minimum";
                return false;
            }
            AvatarRoot.SetPositionAndRotation(sample.Position, sample.Rotation);
            Mode = AvatarPlacementMode.Face;
            LastStatus = "attached to tracked face (confidence " + sample.Confidence.ToString("0.00") + ")";
            return true;
        }

        /// <summary>Tick from Update: prefer face attachment, else keep last plane pose.</summary>
        private void Update()
        {
            if (AttachToFace) TryAttachToFace();
            else if (Mode == AvatarPlacementMode.Unavailable && RaycastManager != null && SessionReady)
                LastStatus = "AR ready; tap to place on a plane";
        }

        private void OnDisable()
        {
            Mode = AvatarPlacementMode.Unavailable;
            LastStatus = "placement disabled";
        }
    }
}

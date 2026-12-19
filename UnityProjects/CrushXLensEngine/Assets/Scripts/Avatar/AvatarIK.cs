using UnityEngine;

namespace CrushX.Avatar
{
    /// <summary>
    /// Analytic two-bone IK (arm/leg) with a pole vector, plus a foot-placement
    /// ground adapter. All solvers are pure static math operating on vectors —
    /// EditMode-testable without a scene.
    /// </summary>
    public static class AvatarIK
    {
        public struct TwoBoneResult
        {
            public bool Reached;
            public Vector3 RootPosition;
            public Vector3 MidPosition;
            public Vector3 EndPosition;
            public string Error;
        }

        /// <summary>
        /// Solve a two-bone chain (root → mid → end) so the end reaches
        /// <paramref name="target"/> while preserving bone lengths. The mid joint is
        /// pushed toward <paramref name="poleDirection"/> (a world-space hint, e.g.
        /// "elbow points back"). Returns Reached=false with an Error when the target
        /// is unreachable or inputs are non-finite — never NaN output.
        /// </summary>
        public static TwoBoneResult SolveTwoBone(
            Vector3 root, Vector3 mid, Vector3 end,
            Vector3 target, Vector3 poleDirection)
        {
            var result = new TwoBoneResult { RootPosition = root, MidPosition = mid, EndPosition = end };
            if (!Finite(root) || !Finite(mid) || !Finite(end) || !Finite(target) || !Finite(poleDirection))
            {
                result.Error = "non-finite input";
                return result;
            }
            float upperLength = Vector3.Distance(root, mid);
            float lowerLength = Vector3.Distance(mid, end);
            if (upperLength < 1e-5f || lowerLength < 1e-5f)
            {
                result.Error = "degenerate bone lengths";
                return result;
            }
            Vector3 toTarget = target - root;
            float targetDistance = toTarget.magnitude;
            float reach = upperLength + lowerLength;
            const float epsilon = 1e-4f;
            if (targetDistance < Mathf.Abs(upperLength - lowerLength) + epsilon)
            {
                // Target inside the inner dead zone: fold toward it along current bend.
                result.Error = "target inside minimum reach";
                return result;
            }
            bool stretched = targetDistance >= reach;
            Vector3 direction = targetDistance > epsilon ? toTarget / targetDistance : Vector3.up;
            float clampedDistance = stretched ? reach - epsilon : targetDistance;

            // Law of cosines for the angle at the root between chain and target line.
            float cosAngle = (upperLength * upperLength + clampedDistance * clampedDistance - lowerLength * lowerLength)
                            / (2f * upperLength * clampedDistance);
            cosAngle = Mathf.Clamp(cosAngle, -1f, 1f);
            float upperAngle = Mathf.Acos(cosAngle);

            // Bend plane from the pole hint; fall back to a stable perpendicular.
            Vector3 pole = poleDirection;
            if (pole.sqrMagnitude < 1e-8f) pole = Vector3.forward;
            Vector3 bendNormal = Vector3.Cross(direction, pole.normalized);
            if (bendNormal.sqrMagnitude < 1e-8f) bendNormal = Vector3.Cross(direction, Vector3.up);
            if (bendNormal.sqrMagnitude < 1e-8f) bendNormal = Vector3.Cross(direction, Vector3.right);
            bendNormal.Normalize();

            Vector3 bendRight = Quaternion.AngleAxis(upperAngle * Mathf.Rad2Deg, bendNormal) * direction;
            Vector3 solvedMid = root + bendRight * upperLength;
            Vector3 solvedEnd = root + direction * clampedDistance;

            result.MidPosition = solvedMid;
            result.EndPosition = solvedEnd;
            result.Reached = !stretched;
            result.Error = stretched ? "target beyond reach (clamped)" : null;
            return result;
        }

        /// <summary>Write solver output onto transforms, preserving each bone's world rotation aim.</summary>
        public static void ApplyTwoBone(Transform root, Transform mid, Transform end, TwoBoneResult solution)
        {
            if (root == null || mid == null || end == null) return;
            root.position = solution.RootPosition;
            Aim(root, mid, solution.MidPosition);
            mid.position = solution.MidPosition;
            Aim(mid, end, solution.EndPosition);
            end.position = solution.EndPosition;
        }

        private static void Aim(Transform bone, Transform child, Vector3 childPosition)
        {
            Vector3 direction = childPosition - bone.position;
            if (direction.sqrMagnitude < 1e-10f) return;
            Quaternion desired = Quaternion.FromToRotation(bone.up, direction.normalized) * bone.rotation;
            bone.rotation = desired;
        }

        /// <summary>
        /// Foot placement: raycast-free ground adaptation using an explicit plane height
        /// (caller supplies the sampled ground height so no Physics scene is required).
        /// Returns the hip height adjustment that keeps both feet on the plane.
        /// </summary>
        public static float FootPlacementHipAdjustment(
            float leftFootWorldY, float rightFootWorldY,
            float leftAnkleHeight, float rightAnkleHeight,
            float groundY, float maxAdjustment)
        {
            if (float.IsNaN(leftFootWorldY) || float.IsNaN(rightFootWorldY) ||
                float.IsNaN(leftAnkleHeight) || float.IsNaN(rightAnkleHeight) ||
                float.IsNaN(groundY) || float.IsNaN(maxAdjustment)) return 0f;
            float leftError = groundY - (leftFootWorldY - leftAnkleHeight);
            float rightError = groundY - (rightFootWorldY - rightAnkleHeight);
            // Lower the hips when the lower foot would sink, raise when both float.
            float adjustment = Mathf.Min(leftError, rightError);
            return Mathf.Clamp(adjustment, -Mathf.Abs(maxAdjustment), Mathf.Abs(maxAdjustment));
        }

        private static bool Finite(Vector3 v)
        {
            return !float.IsNaN(v.x) && !float.IsInfinity(v.x) &&
                   !float.IsNaN(v.y) && !float.IsInfinity(v.y) &&
                   !float.IsNaN(v.z) && !float.IsInfinity(v.z);
        }
    }

    /// <summary>
    /// Scene driver for two-bone IK on arms/legs with optional ground plane.
    /// </summary>
    public sealed class AvatarIkDriver : MonoBehaviour
    {
        [System.Serializable]
        public sealed class Chain
        {
            public Transform root;
            public Transform mid;
            public Transform end;
            public Vector3 poleHint = Vector3.back;
            public bool enabled = true;
        }

        public Chain LeftArm;
        public Chain RightArm;
        public Chain LeftLeg;
        public Chain RightLeg;
        public bool GroundAdaptation;
        public float GroundY;
        [Range(0f, .3f)] public float MaxHipAdjustment = .12f;
        public Transform Hips;

        private void LateUpdate()
        {
            Solve(LeftArm);
            Solve(RightArm);
            Solve(LeftLeg);
            Solve(RightLeg);
            if (GroundAdaptation && Hips != null && LeftLeg != null && RightLeg != null &&
                LeftLeg.end != null && RightLeg.end != null)
            {
                float adjustment = AvatarIK.FootPlacementHipAdjustment(
                    LeftLeg.end.position.y, RightLeg.end.position.y,
                    LeftLeg.end.position.y - LeftLeg.mid.position.y,
                    RightLeg.end.position.y - RightLeg.mid.position.y,
                    GroundY, MaxHipAdjustment);
                Vector3 position = Hips.position;
                position.y += adjustment;
                Hips.position = position;
            }
        }

        private static void Solve(Chain chain)
        {
            if (chain == null || !chain.enabled || chain.root == null || chain.mid == null || chain.end == null) return;
            var solution = AvatarIK.SolveTwoBone(
                chain.root.position, chain.mid.position, chain.end.position,
                chain.end.position, chain.poleHint);
            if (solution.Error == null || solution.Reached)
                AvatarIK.ApplyTwoBone(chain.root, chain.mid, chain.end, solution);
        }
    }
}

using System;
using System.Collections.Generic;
using UnityEngine;

namespace CrushX.Avatar
{
    /// <summary>
    /// Humanoid rig builder and validator. Creates a canonical bone hierarchy
    /// (hips → spine → chest → neck → head, arms with fingers, legs with toes)
    /// and validates any existing hierarchy against the same bone table.
    /// Pure Transform math: safe for EditMode tests.
    /// </summary>
    public static class AvatarRig
    {
        public const string RootName = "AvatarRoot";

        /// <summary>Canonical humanoid bone names in parent-before-child order.</summary>
        public static readonly string[] RequiredBones =
        {
            "Hips", "Spine", "Chest", "Neck", "Head",
            "LeftUpperArm", "LeftLowerArm", "LeftHand",
            "RightUpperArm", "RightLowerArm", "RightHand",
            "LeftUpperLeg", "LeftLowerLeg", "LeftFoot", "LeftToes",
            "RightUpperLeg", "RightLowerLeg", "RightFoot", "RightToes"
        };

        public static readonly string[] FingerBones =
        {
            "LeftHandThumb1", "LeftHandThumb2", "LeftHandThumb3",
            "LeftHandIndex1", "LeftHandIndex2", "LeftHandIndex3",
            "LeftHandMiddle1", "LeftHandMiddle2", "LeftHandMiddle3",
            "LeftHandRing1", "LeftHandRing2", "LeftHandRing3",
            "LeftHandPinky1", "LeftHandPinky2", "LeftHandPinky3",
            "RightHandThumb1", "RightHandThumb2", "RightHandThumb3",
            "RightHandIndex1", "RightHandIndex2", "RightHandIndex3",
            "RightHandMiddle1", "RightHandMiddle2", "RightHandMiddle3",
            "RightHandRing1", "RightHandRing2", "RightHandRing3",
            "RightHandPinky1", "RightHandPinky2", "RightHandPinky3"
        };

        private static readonly Dictionary<string, string> Parents = new Dictionary<string, string>
        {
            ["Spine"] = "Hips", ["Chest"] = "Spine", ["Neck"] = "Chest", ["Head"] = "Neck",
            ["LeftUpperArm"] = "Chest", ["LeftLowerArm"] = "LeftUpperArm", ["LeftHand"] = "LeftLowerArm",
            ["RightUpperArm"] = "Chest", ["RightLowerArm"] = "RightUpperArm", ["RightHand"] = "RightLowerArm",
            ["LeftUpperLeg"] = "Hips", ["LeftLowerLeg"] = "LeftUpperLeg", ["LeftFoot"] = "LeftLowerLeg", ["LeftToes"] = "LeftFoot",
            ["RightUpperLeg"] = "Hips", ["RightLowerLeg"] = "RightUpperLeg", ["RightFoot"] = "RightLowerLeg", ["RightToes"] = "RightFoot"
        };

        // Rest-pose local offsets in meters for a ~1.7 m humanoid.
        private static readonly Dictionary<string, Vector3> Offsets = new Dictionary<string, Vector3>
        {
            ["Hips"] = new Vector3(0f, 0.98f, 0f),
            ["Spine"] = new Vector3(0f, 0.11f, 0f),
            ["Chest"] = new Vector3(0f, 0.14f, 0f),
            ["Neck"] = new Vector3(0f, 0.18f, 0f),
            ["Head"] = new Vector3(0f, 0.09f, 0f),
            ["LeftUpperArm"] = new Vector3(0.17f, 0.12f, 0f),
            ["LeftLowerArm"] = new Vector3(0.28f, 0f, 0f),
            ["LeftHand"] = new Vector3(0.25f, 0f, 0f),
            ["RightUpperArm"] = new Vector3(-0.17f, 0.12f, 0f),
            ["RightLowerArm"] = new Vector3(-0.28f, 0f, 0f),
            ["RightHand"] = new Vector3(-0.25f, 0f, 0f),
            ["LeftUpperLeg"] = new Vector3(0.09f, -0.06f, 0f),
            ["LeftLowerLeg"] = new Vector3(0f, -0.44f, 0f),
            ["LeftFoot"] = new Vector3(0f, -0.42f, 0f),
            ["LeftToes"] = new Vector3(0f, -0.06f, 0.13f),
            ["RightUpperLeg"] = new Vector3(-0.09f, -0.06f, 0f),
            ["RightLowerLeg"] = new Vector3(0f, -0.44f, 0f),
            ["RightFoot"] = new Vector3(0f, -0.42f, 0f),
            ["RightToes"] = new Vector3(0f, -0.06f, 0.13f)
        };

        private static Transform Ensure(Transform parent, string name, Vector3 localPosition)
        {
            Transform existing = parent.Find(name);
            if (existing != null) return existing;
            var child = new GameObject(name).transform;
            child.SetParent(parent, false);
            child.localPosition = localPosition;
            child.localRotation = Quaternion.identity;
            child.localScale = Vector3.one;
            return child;
        }

        /// <summary>Create (or complete) the canonical rig under <paramref name="root"/>.</summary>
        public static Transform Build(Transform root)
        {
            if (root == null) throw new ArgumentNullException(nameof(root));
            Transform hips = Ensure(root, "Hips", Offsets["Hips"]);
            Transform previous = hips;
            for (int i = 1; i < RequiredBones.Length; i++)
            {
                string bone = RequiredBones[i];
                previous = Ensure(previous, bone, Offsets[bone]);
            }
            // Fingers hang off each hand; walk hands again to attach them.
            foreach (string finger in FingerBones)
            {
                string hand = finger.StartsWith("Left") ? "LeftHand" : "RightHand";
                Transform handBone = FindDeep(root, hand);
                if (handBone == null) continue;
                string bare = finger.StartsWith("Left") ? finger.Substring(4) : finger.Substring(5);
                Vector3 offset = FingerOffset(bare, finger.StartsWith("Right"));
                Ensure(handBone, finger, offset);
            }
            return hips;
        }

        private static Vector3 FingerOffset(string bareName, bool right)
        {
            float side = right ? -1f : 1f;
            int row = 0;
            if (bareName.StartsWith("Index")) row = 1;
            else if (bareName.StartsWith("Middle")) row = 2;
            else if (bareName.StartsWith("Ring")) row = 3;
            else if (bareName.StartsWith("Pinky")) row = 4;
            float spread = (row - 2f) * 0.012f;
            int segment = 1;
            if (bareName.EndsWith("2")) segment = 2;
            else if (bareName.EndsWith("3")) segment = 3;
            float length = segment == 1 ? 0.028f : segment == 2 ? 0.024f : 0.020f;
            float thumb = bareName.StartsWith("Thumb") ? 1f : 0f;
            return new Vector3(side * (0.030f + thumb * -0.010f), spread, length * (segment == 1 ? 1f : 1f) + thumb * 0.010f);
        }

        public static Transform FindDeep(Transform root, string name)
        {
            if (root == null) return null;
            if (root.name == name) return root;
            for (int i = 0; i < root.childCount; i++)
            {
                Transform found = FindDeep(root.GetChild(i), name);
                if (found != null) return found;
            }
            return null;
        }

        /// <summary>
        /// Validate a hierarchy: every required bone exists exactly once, parents match
        /// the canonical table, and no bone has non-finite or negative-scale transform data.
        /// </summary>
        public static List<string> Validate(Transform root)
        {
            var errors = new List<string>();
            if (root == null) return new List<string> { "rig root is null" };
            var seen = new HashSet<string>();
            Collect(root, seen, errors);
            foreach (string bone in RequiredBones)
                if (!seen.Contains(bone)) errors.Add("missing bone: " + bone);
            foreach (string bone in RequiredBones)
            {
                Transform found = FindDeep(root, bone);
                if (found == null || !Parents.TryGetValue(bone, out string expectedParent)) continue;
                Transform parent = found.parent;
                if (parent == null || parent.name != expectedParent)
                    errors.Add(bone + " must be parented under " + expectedParent);
            }
            return errors;
        }

        private static void Collect(Transform node, HashSet<string> seen, List<string> errors)
        {
            foreach (string bone in RequiredBones)
            {
                if (node.name != bone) continue;
                if (!seen.Add(bone)) errors.Add("duplicate bone: " + bone);
            }
            Vector3 p = node.localPosition;
            Vector3 s = node.localScale;
            bool finite = IsFinite(p) && IsFinite(s) && IsFinite(node.localEulerAngles);
            bool positiveScale = s.x > 0f && s.y > 0f && s.z > 0f;
            if (!finite) errors.Add("bone " + node.name + " has non-finite transform data");
            else if (!positiveScale) errors.Add("bone " + node.name + " has non-positive scale");
            for (int i = 0; i < node.childCount; i++) Collect(node.GetChild(i), seen, errors);
        }

        private static bool IsFinite(Vector3 v)
        {
            return !float.IsNaN(v.x) && !float.IsInfinity(v.x) &&
                   !float.IsNaN(v.y) && !float.IsInfinity(v.y) &&
                   !float.IsNaN(v.z) && !float.IsInfinity(v.z);
        }

        /// <summary>
        /// Simple humanoid retargeting: copy local rotations from a source hierarchy onto
        /// this rig by canonical bone name. Unmatched bones are reported, never guessed.
        /// </summary>
        public static List<string> RetargetFrom(Transform sourceRoot, Transform targetRoot)
        {
            var report = new List<string>();
            if (sourceRoot == null || targetRoot == null)
            {
                report.Add("source and target roots are required");
                return report;
            }
            foreach (string bone in RequiredBones)
            {
                Transform source = FindDeep(sourceRoot, bone);
                Transform target = FindDeep(targetRoot, bone);
                if (source == null || target == null)
                {
                    report.Add("unmatched bone: " + bone);
                    continue;
                }
                target.localRotation = source.localRotation;
            }
            return report;
        }
    }
}

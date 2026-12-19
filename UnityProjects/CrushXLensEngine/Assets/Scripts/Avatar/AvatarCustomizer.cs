using System;
using System.Collections.Generic;
using UnityEngine;

namespace CrushX.Avatar
{
    /// <summary>
    /// Applies an <see cref="AvatarDefinition"/> to real scene geometry:
    /// skin/outfit material colors, body proportions by bone scale, hair/facial-hair/
    /// outfit/accessory objects by explicit part registry. Every mutation is a real
    /// Transform/Material change; missing parts are reported, never fabricated.
    /// </summary>
    public sealed class AvatarCustomizer : MonoBehaviour
    {
        [Serializable]
        public sealed class PartBinding
        {
            public string id;        // e.g. "hair:long", "outfit:hoodie", "acc:glasses"
            public GameObject target;
        }

        [Header("Renderers")]
        public SkinnedMeshRenderer BodyRenderer;
        public SkinnedMeshRenderer HeadRenderer;

        [Header("Rig")]
        public Transform RigRoot;

        [Header("Parts (hair/outfit/accessory GameObjects)")]
        public List<PartBinding> Parts = new List<PartBinding>();

        [Header("Materials")]
        public Renderer[] SkinRenderers;
        public Renderer[] OutfitTopRenderers;
        public Renderer[] OutfitBottomRenderers;
        public Renderer[] OutfitShoeRenderers;

        private static readonly int BaseColorId = Shader.PropertyToID("_BaseColor");
        private static readonly int ColorId = Shader.PropertyToID("_Color");

        private readonly List<string> reportedMissing = new List<string>();
        public IReadOnlyCollection<string> MissingParts { get { return reportedMissing; } }

        private static Color HexColor(string hex, Color fallback)
        {
            if (string.IsNullOrEmpty(hex) || hex.Length != 7 || hex[0] != '#') return fallback;
            if (!ColorUtility.TryParseHtmlString(hex, out Color parsed)) return fallback;
            return parsed;
        }

        private static void Tint(Renderer[] renderers, Color color)
        {
            if (renderers == null) return;
            foreach (Renderer renderer in renderers)
            {
                if (renderer == null) continue;
                MaterialPropertyBlock block = new MaterialPropertyBlock();
                renderer.GetPropertyBlock(block);
                if (renderer.sharedMaterial != null && renderer.sharedMaterial.HasProperty(BaseColorId))
                    block.SetColor(BaseColorId, color);
                block.SetColor(ColorId, color);
                renderer.SetPropertyBlock(block);
            }
        }

        private void SetPart(string id, bool active)
        {
            for (int i = 0; i < Parts.Count; i++)
            {
                PartBinding binding = Parts[i];
                if (binding == null || binding.id != id) continue;
                if (binding.target != null) binding.target.SetActive(active);
                return;
            }
            if (active && !reportedMissing.Contains(id)) reportedMissing.Add(id);
        }

        private void ApplyParts(AvatarDefinition definition)
        {
            var wanted = new HashSet<string>
            {
                "hair:" + definition.hair.style,
                "fh:" + definition.facialHair.style,
                "outfit:" + definition.outfit.top,
                "outfit:" + definition.outfit.bottom,
                "shoes:" + definition.outfit.shoes
            };
            if (definition.accessories.glasses) wanted.Add("acc:glasses");
            if (definition.accessories.hat) wanted.Add("acc:hat");
            if (definition.accessories.earrings) wanted.Add("acc:earrings");
            if (definition.accessories.necklace) wanted.Add("acc:necklace");
            if (definition.accessories.bag) wanted.Add("acc:bag");
            foreach (PartBinding binding in Parts)
            {
                if (binding == null || binding.target == null) continue;
                bool active = wanted.Contains(binding.id);
                // Parts never listed are left untouched so hand-authored outfits survive.
                if (Parts.Exists(p => p != null && p.id == binding.id) && binding.id.StartsWith("hair:")
                    || binding.id.StartsWith("fh:") || binding.id.StartsWith("outfit:")
                    || binding.id.StartsWith("shoes:") || binding.id.StartsWith("acc:"))
                    binding.target.SetActive(active);
            }
            // Explicitly report wanted parts with no binding at all.
            foreach (string id in wanted)
                if (!Parts.Exists(p => p != null && p.id == id) && !reportedMissing.Contains(id))
                    reportedMissing.Add(id);
        }

        private void ApplyBody(AvatarDefinition definition)
        {
            if (RigRoot == null) return;
            // Proportion sliders scale the canonical rig: height stretches the vertical
            // chain, shoulders widen the chest, weight widens hips/chest uniformly.
            float height = Mathf.Lerp(.92f, 1.10f, definition.body.height);
            float shoulders = Mathf.Lerp(.86f, 1.22f, definition.body.shoulders);
            float weight = Mathf.Lerp(.88f, 1.25f, definition.body.weight);

            Transform hips = AvatarRig.FindDeep(RigRoot, "Hips");
            if (hips != null) hips.localScale = new Vector3(weight, height, weight);
            Transform chest = AvatarRig.FindDeep(RigRoot, "Chest");
            if (chest != null) chest.localScale = new Vector3(shoulders * weight, 1f, weight);
            foreach (string arm in new[] { "LeftUpperArm", "RightUpperArm" })
            {
                Transform bone = AvatarRig.FindDeep(RigRoot, arm);
                if (bone != null) bone.localScale = new Vector3(weight, 1f, weight);
            }
            foreach (string leg in new[] { "LeftUpperLeg", "RightUpperLeg" })
            {
                Transform bone = AvatarRig.FindDeep(RigRoot, leg);
                if (bone != null) bone.localScale = new Vector3(weight, 1f, weight);
            }
        }

        /// <summary>Apply the definition. Returns a report of parts that could not be applied.</summary>
        public IReadOnlyCollection<string> Apply(AvatarDefinition definition)
        {
            reportedMissing.Clear();
            if (definition == null)
            {
                reportedMissing.Add("definition is null");
                return reportedMissing;
            }
            AvatarDefinition clean = AvatarDefinition.Sanitize(definition);
            if (clean.Validate().Count > 0)
            {
                reportedMissing.Add("definition failed validation");
                return reportedMissing;
            }

            Tint(SkinRenderers, HexColor(clean.skin.tone, Color.white));
            Tint(OutfitTopRenderers, HexColor(clean.outfit.topColor, Color.white));
            Tint(OutfitBottomRenderers, HexColor(clean.outfit.bottomColor, Color.white));
            Tint(OutfitShoeRenderers, HexColor(clean.outfit.shoeColor, Color.white));

            ApplyParts(clean);
            ApplyBody(clean);

            // Face proportions drive blendshapes when the head mesh provides them.
            if (HeadRenderer != null && HeadRenderer.sharedMesh != null)
            {
                ApplyBlendshapeIfPresent(HeadRenderer, "faceWidth", clean.face.width);
                ApplyBlendshapeIfPresent(HeadRenderer, "jawWidth", clean.face.jaw);
                ApplyBlendshapeIfPresent(HeadRenderer, "chinLength", clean.face.chin);
                ApplyBlendshapeIfPresent(HeadRenderer, "cheekbone", clean.face.cheekbone);
                ApplyBlendshapeIfPresent(HeadRenderer, "forehead", clean.face.forehead);
                ApplyBlendshapeIfPresent(HeadRenderer, "eyeSize", clean.eyes.size);
                ApplyBlendshapeIfPresent(HeadRenderer, "noseLength", clean.nose.length);
                ApplyBlendshapeIfPresent(HeadRenderer, "lipFullness", clean.lips.fullness);
            }

            var applier = GetComponent<AvatarBlendshapeApplier>();
            if (applier != null && HeadRenderer != null)
            {
                applier.Target = HeadRenderer;
                var weights = new Dictionary<string, float>();
                foreach (var pair in CleanWeights(clean)) weights[pair.Key] = pair.Value;
                applier.Apply(weights);
            }
            return reportedMissing;
        }

        private static IEnumerable<KeyValuePair<string, float>> CleanWeights(AvatarDefinition definition)
        {
            var seen = new HashSet<string>();
            if (definition.expression != null && definition.expression.weights != null)
            {
                foreach (var weight in definition.expression.weights)
                {
                    if (string.IsNullOrEmpty(weight.key) || !seen.Add(weight.key)) continue;
                    yield return new KeyValuePair<string, float>(weight.key, weight.value);
                }
            }
        }

        private static void ApplyBlendshapeIfPresent(SkinnedMeshRenderer renderer, string key, float normalized)
        {
            Mesh mesh = renderer.sharedMesh;
            int index = mesh.GetBlendShapeIndex("Avatar_" + key);
            if (index < 0) index = mesh.GetBlendShapeIndex(key);
            if (index < 0) return; // Mesh without this shape: proportions stay rig-driven.
            renderer.SetBlendShapeWeight(index, Mathf.Clamp01(normalized) * 100f);
        }

        private void OnDisable()
        {
            reportedMissing.Clear();
        }
    }
}

using System;
using System.Collections.Generic;
using UnityEngine;

namespace CrushX.Avatar
{
    /// <summary>
    /// Serializable avatar definition. Mirrors the browser avatar-core schema so the
    /// same JSON round-trips between the web studio and the Unity runtime.
    /// Pure data + validation: no scene access, no biometric storage.
    /// </summary>
    [Serializable]
    public sealed class AvatarFace
    {
        public string shape = "oval";
        public float width = .5f, jaw = .5f, chin = .5f, cheekbone = .5f, forehead = .5f;
    }

    [Serializable]
    public sealed class AvatarSkin
    {
        public string tone = "#eab98f";
    }

    [Serializable]
    public sealed class AvatarEyes
    {
        public float size = .5f, spacing = .5f, tilt = .5f;
        public string color = "#3b2f2f";
        public float browThickness = .5f, browHeight = .5f;
        public string browColor = "#2b1d12";
    }

    [Serializable]
    public sealed class AvatarLips
    {
        public float fullness = .5f, width = .5f;
        public string color = "#c97070";
    }

    [Serializable]
    public sealed class AvatarNose
    {
        public float length = .5f, width = .5f, bridge = .5f;
    }

    [Serializable]
    public sealed class AvatarEars
    {
        public float size = .5f, protrusion = .5f;
    }

    [Serializable]
    public sealed class AvatarHair
    {
        public string style = "short";
        public string color = "#2b1d12";
    }

    [Serializable]
    public sealed class AvatarFacialHair
    {
        public string style = "none";
        public string color = "#2b1d12";
    }

    [Serializable]
    public sealed class AvatarBody
    {
        public float height = .5f, shoulders = .5f, weight = .5f;
    }

    [Serializable]
    public sealed class AvatarOutfit
    {
        public string preset = "casual";
        public string top = "tee", bottom = "jeans", shoes = "sneakers";
        public string topColor = "#e8e8e8", bottomColor = "#3f5e8c", shoeColor = "#f5f5f5";
    }

    [Serializable]
    public sealed class AvatarAccessories
    {
        public bool glasses, hat, earrings, necklace, bag;
    }

    [Serializable]
    public struct ExpressionWeight
    {
        public string key;
        public float value;
    }

    [Serializable]
    public sealed class AvatarExpression
    {
        public string preset = "neutral";
        public List<ExpressionWeight> weights = new List<ExpressionWeight>();
    }

    [Serializable]
    public sealed class AvatarDefinition
    {
        public const int CurrentVersion = 1;
        public const int MaxJsonBytes = 64 * 1024;

        public int version = CurrentVersion;
        public string name = "My Avatar";
        public AvatarFace face = new AvatarFace();
        public AvatarSkin skin = new AvatarSkin();
        public AvatarEyes eyes = new AvatarEyes();
        public AvatarLips lips = new AvatarLips();
        public AvatarNose nose = new AvatarNose();
        public AvatarEars ears = new AvatarEars();
        public AvatarHair hair = new AvatarHair();
        public AvatarFacialHair facialHair = new AvatarFacialHair();
        public AvatarBody body = new AvatarBody();
        public AvatarOutfit outfit = new AvatarOutfit();
        public AvatarAccessories accessories = new AvatarAccessories();
        public AvatarExpression expression = new AvatarExpression();

        private static readonly HashSet<string> FaceShapes = new HashSet<string> { "oval", "round", "square", "heart", "oblong" };
        private static readonly HashSet<string> HairStyles = new HashSet<string> { "none", "buzz", "short", "long", "ponytail", "bun" };
        private static readonly HashSet<string> FacialHairStyles = new HashSet<string> { "none", "stubble", "beard", "mustache" };
        private static readonly HashSet<string> Tops = new HashSet<string> { "tee", "hoodie", "jacket", "dress" };
        private static readonly HashSet<string> Bottoms = new HashSet<string> { "jeans", "shorts", "skirt" };
        private static readonly HashSet<string> Shoes = new HashSet<string> { "sneakers", "boots", "heels" };
        private static readonly HashSet<string> WeightKeys = new HashSet<string>
        {
            "smile", "frown", "jawOpen", "browRaise", "browFurrow", "blink", "eyeWide", "squint"
        };

        private static bool Hex(string value)
        {
            if (string.IsNullOrEmpty(value) || value.Length != 7 || value[0] != '#') return false;
            for (int i = 1; i < 7; i++)
            {
                char c = value[i];
                bool digit = c >= '0' && c <= '9';
                bool lower = c >= 'a' && c <= 'f';
                bool upper = c >= 'A' && c <= 'F';
                if (!digit && !lower && !upper) return false;
            }
            return true;
        }

        private static bool Range(float value) { return !float.IsNaN(value) && !float.IsInfinity(value) && value >= 0f && value <= 1f; }

        /// <summary>Fail-closed validation. Returns human-readable errors; empty means valid.</summary>
        public List<string> Validate()
        {
            var errors = new List<string>();
            if (version != CurrentVersion) errors.Add("unsupported avatar version: " + version);
            if (string.IsNullOrEmpty(name) || name.Trim().Length < 1 || name.Length > 60) errors.Add("name must be 1-60 characters");
            if (face == null || skin == null || eyes == null || lips == null || nose == null || ears == null ||
                hair == null || facialHair == null || body == null || outfit == null || accessories == null || expression == null)
            {
                errors.Add("avatar sections must not be null");
                return errors;
            }
            if (!FaceShapes.Contains(face.shape ?? "")) errors.Add("face.shape must be one of: " + string.Join(", ", FaceShapes));
            foreach (var pair in new Dictionary<string, float>
            {
                ["face.width"] = face.width, ["face.jaw"] = face.jaw, ["face.chin"] = face.chin,
                ["face.cheekbone"] = face.cheekbone, ["face.forehead"] = face.forehead,
                ["eyes.size"] = eyes.size, ["eyes.spacing"] = eyes.spacing, ["eyes.tilt"] = eyes.tilt,
                ["eyes.browThickness"] = eyes.browThickness, ["eyes.browHeight"] = eyes.browHeight,
                ["lips.fullness"] = lips.fullness, ["lips.width"] = lips.width,
                ["nose.length"] = nose.length, ["nose.width"] = nose.width, ["nose.bridge"] = nose.bridge,
                ["ears.size"] = ears.size, ["ears.protrusion"] = ears.protrusion,
                ["body.height"] = body.height, ["body.shoulders"] = body.shoulders, ["body.weight"] = body.weight
            })
            {
                if (!Range(pair.Value)) errors.Add(pair.Key + " must be in [0, 1]");
            }
            foreach (var pair in new Dictionary<string, string>
            {
                ["skin.tone"] = skin.tone, ["eyes.color"] = eyes.color, ["eyes.browColor"] = eyes.browColor,
                ["lips.color"] = lips.color, ["hair.color"] = hair.color, ["facialHair.color"] = facialHair.color,
                ["outfit.topColor"] = outfit.topColor, ["outfit.bottomColor"] = outfit.bottomColor,
                ["outfit.shoeColor"] = outfit.shoeColor
            })
            {
                if (!Hex(pair.Value)) errors.Add(pair.Key + " must be a #rrggbb color");
            }
            if (!HairStyles.Contains(hair.style ?? "")) errors.Add("hair.style must be one of: " + string.Join(", ", HairStyles));
            if (!FacialHairStyles.Contains(facialHair.style ?? "")) errors.Add("facialHair.style must be one of: " + string.Join(", ", FacialHairStyles));
            if (!Tops.Contains(outfit.top ?? "")) errors.Add("outfit.top must be one of: " + string.Join(", ", Tops));
            if (!Bottoms.Contains(outfit.bottom ?? "")) errors.Add("outfit.bottom must be one of: " + string.Join(", ", Bottoms));
            if (!Shoes.Contains(outfit.shoes ?? "")) errors.Add("outfit.shoes must be one of: " + string.Join(", ", Shoes));
            if (expression.weights != null)
            {
                foreach (var weight in expression.weights)
                {
                    if (string.IsNullOrEmpty(weight.key) || !WeightKeys.Contains(weight.key))
                        errors.Add("expression weight key not allowed: " + (weight.key ?? "null"));
                    else if (float.IsNaN(weight.value) || float.IsInfinity(weight.value) || weight.value < -1f || weight.value > 1.5f)
                        errors.Add("expression weight " + weight.key + " must be in [-1, 1.5]");
                }
            }
            return errors;
        }

        /// <summary>Merge any input with defaults, clamping numbers and whitelisting strings.</summary>
        public static AvatarDefinition Sanitize(AvatarDefinition input)
        {
            var clean = new AvatarDefinition();
            if (input == null) return clean;
            if (!string.IsNullOrEmpty(input.name) && input.name.Trim().Length > 0)
                clean.name = input.name.Trim().Length > 60 ? input.name.Trim().Substring(0, 60) : input.name.Trim();
            if (input.face != null)
            {
                if (FaceShapes.Contains(input.face.shape ?? "")) clean.face.shape = input.face.shape;
                clean.face.width = Mathf.Clamp01(input.face.width);
                clean.face.jaw = Mathf.Clamp01(input.face.jaw);
                clean.face.chin = Mathf.Clamp01(input.face.chin);
                clean.face.cheekbone = Mathf.Clamp01(input.face.cheekbone);
                clean.face.forehead = Mathf.Clamp01(input.face.forehead);
            }
            if (input.skin != null && Hex(input.skin.tone)) clean.skin.tone = input.skin.tone.ToLowerInvariant();
            if (input.eyes != null)
            {
                clean.eyes.size = Mathf.Clamp01(input.eyes.size);
                clean.eyes.spacing = Mathf.Clamp01(input.eyes.spacing);
                clean.eyes.tilt = Mathf.Clamp01(input.eyes.tilt);
                clean.eyes.browThickness = Mathf.Clamp01(input.eyes.browThickness);
                clean.eyes.browHeight = Mathf.Clamp01(input.eyes.browHeight);
                if (Hex(input.eyes.color)) clean.eyes.color = input.eyes.color.ToLowerInvariant();
                if (Hex(input.eyes.browColor)) clean.eyes.browColor = input.eyes.browColor.ToLowerInvariant();
            }
            if (input.lips != null)
            {
                clean.lips.fullness = Mathf.Clamp01(input.lips.fullness);
                clean.lips.width = Mathf.Clamp01(input.lips.width);
                if (Hex(input.lips.color)) clean.lips.color = input.lips.color.ToLowerInvariant();
            }
            if (input.nose != null)
            {
                clean.nose.length = Mathf.Clamp01(input.nose.length);
                clean.nose.width = Mathf.Clamp01(input.nose.width);
                clean.nose.bridge = Mathf.Clamp01(input.nose.bridge);
            }
            if (input.ears != null)
            {
                clean.ears.size = Mathf.Clamp01(input.ears.size);
                clean.ears.protrusion = Mathf.Clamp01(input.ears.protrusion);
            }
            if (input.hair != null)
            {
                if (HairStyles.Contains(input.hair.style ?? "")) clean.hair.style = input.hair.style;
                if (Hex(input.hair.color)) clean.hair.color = input.hair.color.ToLowerInvariant();
            }
            if (input.facialHair != null)
            {
                if (FacialHairStyles.Contains(input.facialHair.style ?? "")) clean.facialHair.style = input.facialHair.style;
                if (Hex(input.facialHair.color)) clean.facialHair.color = input.facialHair.color.ToLowerInvariant();
            }
            if (input.body != null)
            {
                clean.body.height = Mathf.Clamp01(input.body.height);
                clean.body.shoulders = Mathf.Clamp01(input.body.shoulders);
                clean.body.weight = Mathf.Clamp01(input.body.weight);
            }
            if (input.outfit != null)
            {
                if (Tops.Contains(input.outfit.top ?? "")) clean.outfit.top = input.outfit.top;
                if (Bottoms.Contains(input.outfit.bottom ?? "")) clean.outfit.bottom = input.outfit.bottom;
                if (Shoes.Contains(input.outfit.shoes ?? "")) clean.outfit.shoes = input.outfit.shoes;
                if (Hex(input.outfit.topColor)) clean.outfit.topColor = input.outfit.topColor.ToLowerInvariant();
                if (Hex(input.outfit.bottomColor)) clean.outfit.bottomColor = input.outfit.bottomColor.ToLowerInvariant();
                if (Hex(input.outfit.shoeColor)) clean.outfit.shoeColor = input.outfit.shoeColor.ToLowerInvariant();
            }
            if (input.accessories != null)
            {
                clean.accessories.glasses = input.accessories.glasses;
                clean.accessories.hat = input.accessories.hat;
                clean.accessories.earrings = input.accessories.earrings;
                clean.accessories.necklace = input.accessories.necklace;
                clean.accessories.bag = input.accessories.bag;
            }
            if (input.expression != null)
            {
                if (!string.IsNullOrEmpty(input.expression.preset) && input.expression.preset.Length <= 40)
                    clean.expression.preset = input.expression.preset;
                if (input.expression.weights != null)
                {
                    foreach (var weight in input.expression.weights)
                    {
                        if (weight.key == null || !WeightKeys.Contains(weight.key)) continue;
                        float v = Mathf.Clamp(weight.value, -1f, 1.5f);
                        if (float.IsNaN(v) || float.IsInfinity(v)) continue;
                        clean.expression.weights.Add(new ExpressionWeight { key = weight.key, value = v });
                    }
                }
            }
            return clean;
        }

        public string ToJson()
        {
            var errors = Validate();
            if (errors.Count > 0) throw new InvalidOperationException("INVALID_AVATAR: " + errors[0]);
            return JsonUtility.ToJson(this);
        }

        /// <summary>Parse + validate untrusted JSON. Never throws on bad input; errors explain the rejection.</summary>
        public static AvatarDefinition FromJson(string json, out List<string> errors)
        {
            errors = new List<string>();
            if (string.IsNullOrEmpty(json))
            {
                errors.Add("avatar JSON is empty");
                return null;
            }
            if (System.Text.Encoding.UTF8.GetByteCount(json) > MaxJsonBytes)
            {
                errors.Add("avatar JSON exceeds " + MaxJsonBytes + " bytes");
                return null;
            }
            AvatarDefinition parsed;
            try { parsed = JsonUtility.FromJson<AvatarDefinition>(json); }
            catch (Exception e) { errors.Add("avatar JSON is malformed: " + e.Message); return null; }
            if (parsed == null)
            {
                errors.Add("avatar JSON produced no definition");
                return null;
            }
            var found = parsed.Validate();
            if (found.Count > 0)
            {
                errors.AddRange(found);
                return null;
            }
            return Sanitize(parsed);
        }

        public float GetWeight(string key)
        {
            if (expression == null || expression.weights == null) return 0f;
            for (int i = 0; i < expression.weights.Count; i++)
                if (expression.weights[i].key == key) return expression.weights[i].value;
            return 0f;
        }

        public void SetWeight(string key, float value)
        {
            if (expression.weights == null) expression.weights = new List<ExpressionWeight>();
            for (int i = 0; i < expression.weights.Count; i++)
            {
                if (expression.weights[i].key != key) continue;
                expression.weights[i] = new ExpressionWeight { key = key, value = value };
                return;
            }
            expression.weights.Add(new ExpressionWeight { key = key, value = value });
        }
    }
}

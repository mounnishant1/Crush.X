using UnityEngine;

namespace CrushX.Avatar
{
    /// <summary>
    /// Procedural idle animation: breathing, blinking and subtle sway driven by a
    /// deterministic clock. Pure functions of time — EditMode-testable, and the
    /// same math runs in PlayMode without any random per-frame drift.
    /// </summary>
    public static class AvatarProceduralMotion
    {
        /// <summary>Breath cycle 0..1 (inhale rises, exhale falls), ~4.2 s period.</summary>
        public static float Breath(double timeSeconds)
        {
            float t = (float)(timeSeconds / 4.2 * System.Math.PI * 2.0);
            return 0.5f + 0.5f * Mathf.Sin(t);
        }

        /// <summary>Chest scale delta for breathing (about ±1.5%).</summary>
        public static float BreathScale(double timeSeconds)
        {
            return 1f + (Breath(timeSeconds) - .5f) * .03f;
        }

        /// <summary>
        /// Blink impulse: returns 1 during a ~120 ms blink every ~3.4 s with a
        /// deterministic phase offset so paired eyes never desynchronize.
        /// </summary>
        public static float Blink(double timeSeconds, double phaseOffsetSeconds = 0)
        {
            double period = 3.4;
            double phase = (timeSeconds + phaseOffsetSeconds) % period;
            if (phase < 0) phase += period;
            const double blinkLength = .12;
            if (phase >= blinkLength) return 0f;
            // Smooth up-down within the blink window.
            float x = (float)(phase / blinkLength);
            return Mathf.Sin(x * Mathf.PI);
        }

        /// <summary>Idle sway rotation (degrees) for the head, ±0.8° over ~7 s.</summary>
        public static float IdleSwayDegrees(double timeSeconds)
        {
            float t = (float)(timeSeconds / 7.0 * System.Math.PI * 2.0);
            return Mathf.Sin(t) * .8f;
        }

        /// <summary>Weighted idle blink value blended with tracked blink (never invents tracking).</summary>
        public static float CombineBlink(float trackedBlink, double timeSeconds, bool idleEnabled)
        {
            if (!idleEnabled) return Mathf.Clamp01(trackedBlink);
            return Mathf.Max(Mathf.Clamp01(trackedBlink), Blink(timeSeconds));
        }
    }

    /// <summary>
    /// Drives breathing/blinking/sway on a built rig each frame. When idle motion is
    /// disabled the component writes neutral values once and stops touching transforms.
    /// </summary>
    public sealed class AvatarIdleDriver : MonoBehaviour
    {
        public bool IdleEnabled = true;
        public Transform Chest;
        public Transform Head;
        public SkinnedMeshRenderer FaceRenderer;

        private int blinkLeftIndex = -1, blinkRightIndex = -1, blinkIndex = -1;
        private Mesh faceMesh;
        private bool neutralApplied;

        private void Awake()
        {
            if (Chest == null) Chest = AvatarRig.FindDeep(transform, "Chest");
            if (Head == null) Head = AvatarRig.FindDeep(transform, "Head");
            ResolveBlinks();
        }

        private void ResolveBlinks()
        {
            if (FaceRenderer == null || FaceRenderer.sharedMesh == null) return;
            faceMesh = FaceRenderer.sharedMesh;
            blinkLeftIndex = faceMesh.GetBlendShapeIndex("eyeBlinkLeft");
            if (blinkLeftIndex < 0) blinkLeftIndex = faceMesh.GetBlendShapeIndex("BlinkLeft");
            blinkRightIndex = faceMesh.GetBlendShapeIndex("eyeBlinkRight");
            if (blinkRightIndex < 0) blinkRightIndex = faceMesh.GetBlendShapeIndex("BlinkRight");
            blinkIndex = faceMesh.GetBlendShapeIndex("Blink");
        }

        private void LateUpdate()
        {
            if (!IdleEnabled)
            {
                if (neutralApplied) return;
                neutralApplied = true;
                if (Chest != null) Chest.localScale = new Vector3(Chest.localScale.x, 1f, Chest.localScale.z);
                if (Head != null) Head.localRotation = Quaternion.identity;
                if (FaceRenderer != null && faceMesh != null)
                {
                    if (blinkLeftIndex >= 0) FaceRenderer.SetBlendShapeWeight(blinkLeftIndex, 0f);
                    if (blinkRightIndex >= 0) FaceRenderer.SetBlendShapeWeight(blinkRightIndex, 0f);
                    if (blinkIndex >= 0) FaceRenderer.SetBlendShapeWeight(blinkIndex, 0f);
                }
                return;
            }
            neutralApplied = false;
            double now = Time.realtimeSinceStartupAsDouble;
            if (Chest != null)
            {
                Vector3 scale = Chest.localScale;
                Chest.localScale = new Vector3(scale.x, AvatarProceduralMotion.BreathScale(now), scale.z);
            }
            if (Head != null)
            {
                float sway = AvatarProceduralMotion.IdleSwayDegrees(now);
                Head.localRotation = Quaternion.Euler(0f, sway, 0f) * Head.localRotation;
            }
            float blink = AvatarProceduralMotion.Blink(now);
            if (FaceRenderer != null && faceMesh != null)
            {
                float percent = blink * 100f;
                if (blinkLeftIndex >= 0) FaceRenderer.SetBlendShapeWeight(blinkLeftIndex, percent);
                if (blinkRightIndex >= 0) FaceRenderer.SetBlendShapeWeight(blinkRightIndex, percent);
                if (blinkIndex >= 0) FaceRenderer.SetBlendShapeWeight(blinkIndex, percent);
            }
        }
    }
}

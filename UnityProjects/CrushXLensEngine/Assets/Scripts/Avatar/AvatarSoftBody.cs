using System;
using System.Collections.Generic;
using UnityEngine;

namespace CrushX.Avatar
{
    /// <summary>
    /// Verlet chain solver for hair/cloth strands: position integration, segment
    /// distance constraints and root pinning. Pure math over float arrays —
    /// EditMode-testable without a scene or Physics callbacks.
    /// </summary>
    public sealed class AvatarSoftBodyChain
    {
        public readonly Vector3[] Positions;
        public readonly Vector3[] Previous;
        public readonly float[] SegmentLengths;
        public readonly int RootIndex;

        public AvatarSoftBodyChain(IList<Vector3> restPose, int rootIndex = 0, float damping = .985f)
        {
            if (restPose == null || restPose.Count < 2) throw new ArgumentException("chain needs >= 2 points");
            if (rootIndex < 0 || rootIndex >= restPose.Count) throw new ArgumentOutOfRangeException(nameof(rootIndex));
            Positions = new Vector3[restPose.Count];
            Previous = new Vector3[restPose.Count];
            SegmentLengths = new float[restPose.Count - 1];
            RootIndex = rootIndex;
            Damping = Mathf.Clamp(damping, .9f, 1f);
            for (int i = 0; i < restPose.Count; i++)
            {
                Positions[i] = restPose[i];
                Previous[i] = restPose[i];
            }
            for (int i = 0; i < SegmentLengths.Length; i++)
                SegmentLengths[i] = Vector3.Distance(restPose[i], restPose[i + 1]);
        }

        public float Damping { get; }

        /// <summary>Advance one simulation step. Gravity in m/s², dt clamped for stability.</summary>
        public void Step(Vector3 gravity, float dt)
        {
            float step = Mathf.Clamp(dt, 0f, 1f / 30f);
            Vector3 deltaGravity = gravity * (step * step);
            for (int i = 0; i < Positions.Length; i++)
            {
                if (i == RootIndex) continue;
                Vector3 current = Positions[i];
                Vector3 velocity = (current - Previous[i]) * Damping;
                Positions[i] = current + velocity + deltaGravity;
                Previous[i] = current;
            }
        }

        /// <summary>Pin a point (e.g. strand root attached to a moving head bone).</summary>
        public void Pin(int index, Vector3 worldPosition)
        {
            if (index < 0 || index >= Positions.Length) return;
            Positions[index] = worldPosition;
            Previous[index] = worldPosition;
        }

        /// <summary>Constraint relaxation passes; preserves segment lengths toward rest.</summary>
        public void Constrain(int iterations = 3)
        {
            int passes = Mathf.Clamp(iterations, 1, 8);
            for (int pass = 0; pass < passes; pass++)
            {
                for (int i = 0; i < SegmentLengths.Length; i++)
                {
                    int a = i, b = i + 1;
                    if (a == RootIndex && b == RootIndex) continue;
                    Vector3 delta = Positions[b] - Positions[a];
                    float distance = delta.magnitude;
                    if (distance < 1e-6f) continue;
                    float error = (distance - SegmentLengths[i]) / distance;
                    Vector3 correction = delta * (.5f * error);
                    bool pinA = a == RootIndex, pinB = b == RootIndex;
                    if (pinA && pinB) continue;
                    if (pinA) Positions[b] -= correction * 2f;
                    else if (pinB) Positions[a] += correction * 2f;
                    else
                    {
                        Positions[a] += correction;
                        Positions[b] -= correction;
                    }
                }
            }
        }

        public void Reset(IList<Vector3> restPose)
        {
            if (restPose == null || restPose.Count != Positions.Length) return;
            for (int i = 0; i < Positions.Length; i++)
            {
                Positions[i] = restPose[i];
                Previous[i] = restPose[i];
            }
        }

        public bool AllFinite()
        {
            for (int i = 0; i < Positions.Length; i++)
            {
                Vector3 p = Positions[i];
                if (float.IsNaN(p.x) || float.IsInfinity(p.x) ||
                    float.IsNaN(p.y) || float.IsInfinity(p.y) ||
                    float.IsNaN(p.z) || float.IsInfinity(p.z)) return false;
            }
            return true;
        }
    }

    /// <summary>
    /// Mobile fallback governor: watches frame time and steps a soft-body system at
    /// reduced rate (or pauses it) when the budget is exceeded. High-end devices
    /// keep full-rate simulation; low-end devices degrade instead of dropping FPS.
    /// </summary>
    public sealed class SoftBodyFrameGovernor
    {
        public enum Tier { Full, Reduced, Paused }

        public readonly float FullBudgetMs;
        public readonly float ReducedBudgetMs;
        public readonly int FullStepsPerSecond;
        public readonly int ReducedStepsPerSecond;

        public Tier Current { get; private set; } = Tier.Full;
        public float AccumulatedMs { get; private set; }

        private float slowSeconds;
        private float fastSeconds;

        public SoftBodyFrameGovernor(float fullBudgetMs = 16.6f, float reducedBudgetMs = 25f,
            int fullSteps = 60, int reducedSteps = 20)
        {
            FullBudgetMs = Mathf.Max(8f, fullBudgetMs);
            ReducedBudgetMs = Mathf.Max(FullBudgetMs + 1f, reducedBudgetMs);
            FullStepsPerSecond = Mathf.Clamp(fullSteps, 10, 120);
            ReducedStepsPerSecond = Mathf.Clamp(reducedSteps, 5, fullSteps);
        }

        /// <summary>
        /// Feed the measured frame delta in milliseconds. Sustained overload
        /// (0.75 s beyond the reduced budget) drops one tier; sustained fast
        /// frames (0.75 s within the full budget) recover one tier. Brief spikes
        /// in either direction change nothing.
        /// </summary>
        public void Observe(float frameDeltaMs)
        {
            if (float.IsNaN(frameDeltaMs) || float.IsInfinity(frameDeltaMs) || frameDeltaMs < 0f) return;
            AccumulatedMs = frameDeltaMs;
            float seconds = frameDeltaMs / 1000f;
            if (frameDeltaMs > ReducedBudgetMs)
            {
                fastSeconds = 0f;
                slowSeconds += seconds;
                if (slowSeconds >= .75f)
                {
                    Current = Current == Tier.Full ? Tier.Reduced : Tier.Paused;
                    slowSeconds = 0f;
                }
            }
            else if (frameDeltaMs <= FullBudgetMs)
            {
                slowSeconds = Mathf.Max(0f, slowSeconds - seconds * .5f);
                fastSeconds += seconds;
                if (fastSeconds >= .75f && Current != Tier.Full)
                {
                    Current = Current == Tier.Paused ? Tier.Reduced : Tier.Full;
                    fastSeconds = 0f;
                }
            }
            else
            {
                // Between budgets: neither credit accumulates.
                fastSeconds = 0f;
                slowSeconds = Mathf.Max(0f, slowSeconds - seconds * .25f);
            }
        }

        public int StepsPerSecond
        {
            get
            {
                switch (Current)
                {
                    case Tier.Full: return FullStepsPerSecond;
                    case Tier.Reduced: return ReducedStepsPerSecond;
                    default: return 0;
                }
            }
        }

        /// <summary>Whether the system should simulate this frame given accumulated time.</summary>
        public bool ShouldStep(float deltaSeconds, ref float accumulator)
        {
            if (Current == Tier.Paused) { accumulator = 0f; return false; }
            float interval = 1f / StepsPerSecond;
            accumulator += Mathf.Clamp(deltaSeconds, 0f, .25f);
            if (accumulator < interval) return false;
            accumulator -= interval;
            return true;
        }

        /// <summary>Recovery hook: callers can force Full after a scene change.</summary>
        public void Reset()
        {
            Current = Tier.Full;
            slowSeconds = 0f;
            fastSeconds = 0f;
            AccumulatedMs = 0f;
        }
    }

    /// <summary>
    /// Scene component: simulates registered hair/cloth chains through the frame
    /// governor so low-end devices degrade simulation rate instead of frame rate.
    /// </summary>
    public sealed class AvatarSoftBodyDriver : MonoBehaviour
    {
        [Serializable]
        public sealed class Strand
        {
            public Transform rootBone;
            public int pointCount = 6;
            public float segmentLength = .05f;
            public Vector3 restDirection = Vector3.down;
        }

        public List<Strand> Strands = new List<Strand>();
        public Vector3 Gravity = new Vector3(0f, -9.81f, 0f);
        [Range(.9f, 1f)] public float Damping = .985f;
        public SoftBodyFrameGovernor Governor = new SoftBodyFrameGovernor();

        private readonly List<AvatarSoftBodyChain> chains = new List<AvatarSoftBodyChain>();
        private readonly List<Strand> chainStrands = new List<Strand>();
        private float accumulator;

        public IReadOnlyList<AvatarSoftBodyChain> Chains { get { return chains; } }
        public SoftBodyFrameGovernor.Tier Tier { get { return Governor.Current; } }

        private void Awake()
        {
            foreach (Strand strand in Strands)
            {
                if (strand == null || strand.rootBone == null || strand.pointCount < 2) continue;
                var rest = new List<Vector3>();
                for (int i = 0; i < strand.pointCount; i++)
                    rest.Add(strand.rootBone.position + strand.restDirection.normalized * (strand.segmentLength * i));
                chains.Add(new AvatarSoftBodyChain(rest, 0, Damping));
                chainStrands.Add(strand);
            }
        }

        private void LateUpdate()
        {
            Governor.Observe(Time.unscaledDeltaTime * 1000f);
            if (!Governor.ShouldStep(Time.deltaTime, ref accumulator)) return;
            float dt = 1f / Mathf.Max(1, Governor.StepsPerSecond);
            for (int c = 0; c < chains.Count; c++)
            {
                AvatarSoftBodyChain chain = chains[c];
                Strand strand = chainStrands[c];
                if (strand.rootBone != null) chain.Pin(0, strand.rootBone.position);
                chain.Step(Gravity, dt);
                chain.Constrain(Governor.Current == SoftBodyFrameGovernor.Tier.Full ? 4 : 2);
                if (!chain.AllFinite()) chain.Reset(RestOf(strand));
            }
        }

        private List<Vector3> RestOf(Strand strand)
        {
            var rest = new List<Vector3>();
            for (int i = 0; i < strand.pointCount; i++)
                rest.Add(strand.rootBone != null
                    ? strand.rootBone.position + strand.restDirection.normalized * (strand.segmentLength * i)
                    : Vector3.zero);
            return rest;
        }
    }
}

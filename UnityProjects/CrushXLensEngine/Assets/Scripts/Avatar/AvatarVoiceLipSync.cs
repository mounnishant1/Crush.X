using System;
using System.Collections.Generic;
using UnityEngine;

namespace CrushX.Avatar
{
    /// <summary>
    /// Viseme provider contract. A provider delivers real audio-derived mouth
    /// shapes: microphone amplitude, an on-device speech model, or a configured
    /// TTS viseme track. Without a provider the lip-sync state is Unavailable
    /// and the mouth stays neutral — nothing is ever simulated as speech.
    /// </summary>
    public interface IVisemeProvider
    {
        string ProviderName { get; }
        bool IsAvailable { get; }
        /// <summary>Sample the current mouth shape in [0,1]. False when no signal.</summary>
        bool TryGetJawOpen(out float jawOpen, out float confidence);
    }

    public enum LipSyncState { Unavailable, Listening, Speaking }

    /// <summary>
    /// Real-signal lip sync: drives jawOpen from a provider through the shared
    /// smoothing driver. Explicit state machine — callers can render honest UI
    /// ("Listening", "No voice provider configured") instead of guessing.
    /// </summary>
    public sealed class AvatarVoiceLipSync : MonoBehaviour
    {
        public AvatarBlendshapeApplier Applier;
        [Range(.01f, 1f)] public float MinimumConfidence = .35f;
        [Range(.01f, 1f)] public float HalfLife = .08f;
        [Range(.01f, 4f)] public float SilenceDecaySeconds = .6f;

        private IVisemeProvider provider;
        private float smoothed;
        private float lastSignalAt = float.NegativeInfinity;

        public LipSyncState State { get; private set; } = LipSyncState.Unavailable;
        public string ProviderName { get { return provider == null ? "none" : provider.ProviderName; } }
        public float CurrentJawOpen { get { return smoothed; } }

        public void SetProvider(IVisemeProvider newProvider)
        {
            provider = newProvider;
            State = LipSyncState.Unavailable;
            smoothed = 0f;
        }

        private void Update()
        {
            double now = Time.realtimeSinceStartupAsDouble;
            bool hasSignal = provider != null && provider.IsAvailable &&
                             provider.TryGetJawOpen(out float sample, out float confidence) &&
                             confidence >= MinimumConfidence &&
                             !float.IsNaN(sample) && !float.IsInfinity(sample);
            if (hasSignal)
            {
                State = LipSyncState.Speaking;
                lastSignalAt = (float)now;
                float target = Mathf.Clamp01(sample);
                float alpha = 1f - Mathf.Pow(.5f, Time.deltaTime / Mathf.Max(.01f, HalfLife));
                smoothed = Mathf.Lerp(smoothed, target, alpha);
            }
            else
            {
                // No usable signal: report Listening while a live provider is quiet,
                // Unavailable when none is configured. The mouth always decays to neutral.
                State = provider == null || !provider.IsAvailable
                    ? LipSyncState.Unavailable
                    : LipSyncState.Listening;
                float decay = 1f - Mathf.Pow(.5f, Time.deltaTime / Mathf.Max(.01f, SilenceDecaySeconds));
                smoothed = Mathf.Lerp(smoothed, 0f, decay);
                if (smoothed < .004f) smoothed = 0f;
            }
            if (Applier != null && smoothed > 0f)
                Applier.Apply(new Dictionary<string, float> { ["jawOpen"] = smoothed });
        }
    }

    /// <summary>
    /// Real microphone amplitude provider: computes RMS from the Unity audio
    /// pipeline (Microphone clip). This is measured audio energy, not a phoneme
    /// model — jaw movement follows actual voice loudness. Requires an active
    /// Microphone clip supplied by the capture layer; otherwise unavailable.
    /// </summary>
    public sealed class MicrophoneAmplitudeVisemeProvider : IVisemeProvider
    {
        private readonly Func<AudioClip> clipSource;
        private readonly Func<int> positionSource;
        private readonly int sampleWindow;

        public MicrophoneAmplitudeVisemeProvider(Func<AudioClip> clipSource, Func<int> positionSource, int sampleWindow = 256)
        {
            this.clipSource = clipSource ?? throw new ArgumentNullException(nameof(clipSource));
            this.positionSource = positionSource ?? throw new ArgumentNullException(nameof(positionSource));
            this.sampleWindow = Mathf.Clamp(sampleWindow, 32, 4096);
        }

        public string ProviderName { get { return "microphone-amplitude"; } }

        public bool IsAvailable
        {
            get
            {
                try { return clipSource() != null && Microphone.IsRecording(null); }
                catch { return false; }
            }
        }

        public bool TryGetJawOpen(out float jawOpen, out float confidence)
        {
            jawOpen = 0f;
            confidence = 0f;
            AudioClip clip = clipSource();
            if (clip == null) return false;
            bool recording;
            try { recording = Microphone.IsRecording(null); }
            catch { return false; } // Headless or no audio device: treat as no signal.
            if (!recording) return false;
            int position = positionSource();
            if (position < 0 || position >= clip.samples) return false;
            int channels = clip.channels;
            var samples = new float[sampleWindow * channels];
            int start = position - sampleWindow;
            if (start < 0) return false; // Not enough history yet: stay neutral.
            if (!clip.GetData(samples, start)) return false;
            double sum = 0;
            int counted = 0;
            for (int i = 0; i < samples.Length; i++)
            {
                float value = samples[i];
                if (float.IsNaN(value) || float.IsInfinity(value)) continue;
                sum += (double)value * value;
                counted++;
            }
            if (counted == 0) return false;
            float rms = Mathf.Sqrt((float)(sum / counted));
            // Map measured RMS through a soft curve: quiet floors stay closed,
            // normal speech opens the jaw proportionally, clipping at 1.
            jawOpen = Mathf.Clamp01(Mathf.Pow(Mathf.Clamp01(rms * 6f), .6f));
            confidence = Mathf.Clamp01(rms * 12f);
            return confidence > 0f;
        }
    }

    /// <summary>
    /// Explicitly-unavailable provider used until a real TTS/ASR viseme source is
    /// configured. Exists so the pipeline shape is testable without pretending
    /// any provider is live.
    /// </summary>
    public sealed class UnavailableVisemeProvider : IVisemeProvider
    {
        public string ProviderName { get { return "unconfigured"; } }
        public bool IsAvailable { get { return false; } }
        public bool TryGetJawOpen(out float jawOpen, out float confidence)
        {
            jawOpen = 0f;
            confidence = 0f;
            return false;
        }
    }
}

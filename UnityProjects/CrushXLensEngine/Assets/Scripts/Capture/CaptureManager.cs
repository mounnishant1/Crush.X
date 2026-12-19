using System;
using System.Collections;
using System.Globalization;
using System.IO;
using System.Threading;
using UnityEngine;

namespace CrushX.LensEngine
{
    /// <summary>
    /// Verified lens photo capture. A capture name is reserved synchronously so callers receive
    /// a path immediately; Unity writes the PNG at end of frame and the result is then verified
    /// on disk before success is reported. A capture is never claimed as saved without a
    /// non-empty file behind it. Camera permissions and gallery publishing stay with the
    /// Android host integration.
    /// </summary>
    public static class CaptureManager
    {
        private const string CaptureFolderName = "CrushXLensCaptures";
        private const float VerifyTimeoutSeconds = 5f;
        private static int sequence;

        /// <summary>Builds a collision-free, sortable capture file name.</summary>
        public static string BuildCaptureName(DateTime utcNow, int sequenceValue)
        {
            return "lens_" + utcNow.ToString("yyyyMMdd_HHmmss_fff", CultureInfo.InvariantCulture)
                + "_" + sequenceValue.ToString("D6", CultureInfo.InvariantCulture) + ".png";
        }

        /// <summary>Reserves the next capture path under persistent storage.</summary>
        public static string NextCapturePath(DateTime utcNow)
        {
            string folder = Path.Combine(Application.persistentDataPath, CaptureFolderName);
            Directory.CreateDirectory(folder);
            int seq = Interlocked.Increment(ref sequence);
            return Path.Combine(folder, BuildCaptureName(utcNow, seq));
        }

        /// <summary>True only when a capture file exists on disk with content.</summary>
        public static bool IsUsableCaptureFile(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            try
            {
                return File.Exists(path) && new FileInfo(path).Length > 0;
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }

        /// <summary>
        /// Requests a photo of the currently rendered frame, including effects. Returns the
        /// intended file path, or null when no face is tracked. The write completes
        /// asynchronously; the engine notice reports the verified outcome.
        /// </summary>
        public static string SavePhoto(LensEngineBootstrap engine)
        {
            if (engine == null || !engine.TrackingActive)
            {
                if (engine != null) engine.Say("No tracked face; photo not captured");
                return null;
            }
            string path = NextCapturePath(DateTime.UtcNow);
            ScreenCapture.CaptureScreenshot(path);
            engine.StartCoroutine(VerifyCapture(engine, path));
            engine.Say("PNG capture requested: " + Path.GetFileName(path));
            return path;
        }

        private static IEnumerator VerifyCapture(LensEngineBootstrap engine, string path)
        {
            float deadline = Time.realtimeSinceStartup + VerifyTimeoutSeconds;
            while (Time.realtimeSinceStartup < deadline)
            {
                if (IsUsableCaptureFile(path))
                {
                    engine.Say("Photo saved: " + Path.GetFileName(path));
                    yield break;
                }
                yield return null;
            }
            if (IsUsableCaptureFile(path))
            {
                engine.Say("Photo saved: " + Path.GetFileName(path));
            }
            else
            {
                TryDeleteFailedCapture(path);
                engine.Say("Photo capture failed; nothing was saved");
            }
        }

        private static void TryDeleteFailedCapture(string path)
        {
            try
            {
                if (File.Exists(path)) File.Delete(path);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}

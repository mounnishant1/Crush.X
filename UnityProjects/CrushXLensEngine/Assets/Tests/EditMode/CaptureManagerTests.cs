using System;
using System.IO;
using NUnit.Framework;
using UnityEngine;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// Regression tests for verified capture: collision-free naming, honest on-disk
    /// verification, and null-safe behavior when no tracked face is available.
    /// </summary>
    public class CaptureManagerTests
    {
        private string tempFile;

        [SetUp]
        public void SetUp() { CrushXRuntimeState.Reset(); }

        [TearDown]
        public void TearDown()
        {
            if (!string.IsNullOrEmpty(tempFile) && File.Exists(tempFile)) File.Delete(tempFile);
            tempFile = null;
            CrushXRuntimeState.Reset();
        }

        [Test]
        public void BuildCaptureName_IsUnique_ForIdenticalTimestamps()
        {
            var stamp = new DateTime(2026, 12, 19, 11, 30, 45, 123, DateTimeKind.Utc);
            string a = CaptureManager.BuildCaptureName(stamp, 1);
            string b = CaptureManager.BuildCaptureName(stamp, 2);
            Assert.AreNotEqual(a, b);
        }

        [Test]
        public void BuildCaptureName_UsesSortableStampFormat()
        {
            var stamp = new DateTime(2026, 12, 19, 11, 30, 45, 7, DateTimeKind.Utc);
            string name = CaptureManager.BuildCaptureName(stamp, 42);
            Assert.IsTrue(System.Text.RegularExpressions.Regex.IsMatch(name, @"^lens_\d{8}_\d{6}_\d{3}_\d{6}\.png$"), name);
        }

        [Test]
        public void IsUsableCaptureFile_FalseForMissingNullOrEmptyPaths()
        {
            Assert.IsFalse(CaptureManager.IsUsableCaptureFile(null));
            Assert.IsFalse(CaptureManager.IsUsableCaptureFile(string.Empty));
            string missing = Path.Combine(Path.GetTempPath(), "crushx_missing_" + Guid.NewGuid().ToString("N") + ".png");
            Assert.IsFalse(CaptureManager.IsUsableCaptureFile(missing));
        }

        [Test]
        public void IsUsableCaptureFile_FalseForEmptyFile_TrueForContent()
        {
            string dir = Path.Combine(Path.GetTempPath(), "crushx_capture_tests");
            Directory.CreateDirectory(dir);
            tempFile = Path.Combine(dir, "frame_" + Guid.NewGuid().ToString("N") + ".png");
            File.WriteAllBytes(tempFile, Array.Empty<byte>());
            Assert.IsFalse(CaptureManager.IsUsableCaptureFile(tempFile), "a zero-byte capture is not usable");
            File.WriteAllBytes(tempFile, new byte[] { 1, 2, 3 });
            Assert.IsTrue(CaptureManager.IsUsableCaptureFile(tempFile));
        }

        [Test]
        public void SavePhoto_WithoutEngine_ReturnsNullWithoutThrowing()
        {
            string result = "sentinel";
            Assert.DoesNotThrow(() => result = CaptureManager.SavePhoto(null));
            Assert.IsNull(result);
        }

        [Test]
        public void SavePhoto_WithoutActiveTracking_ReturnsNull()
        {
            var go = new GameObject("EngineForCaptureTest");
            try
            {
                var engine = go.AddComponent<LensEngineBootstrap>();
                Assert.IsFalse(engine.TrackingActive, "no provider means no tracked face");
                Assert.IsNull(CaptureManager.SavePhoto(engine));
            }
            finally
            {
                CrushXRuntimeState.Reset();
                UnityEngine.Object.DestroyImmediate(go);
            }
        }

        [Test]
        public void NextCapturePath_CreatesFolderAndReservesUniquePaths()
        {
            var stamp = new DateTime(2026, 12, 19, 0, 0, 0, 0, DateTimeKind.Utc);
            string first = CaptureManager.NextCapturePath(stamp);
            string second = CaptureManager.NextCapturePath(stamp);
            Assert.AreNotEqual(first, second);
            Assert.IsTrue(Directory.Exists(Path.GetDirectoryName(first)));
        }
    }
}

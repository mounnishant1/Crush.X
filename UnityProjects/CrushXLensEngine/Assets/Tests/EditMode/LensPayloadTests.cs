using NUnit.Framework;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// Regression tests for UnitySendMessage payload validation: untrusted strings from the
    /// native bridge must be rejected or normalized before they reach the engine.
    /// </summary>
    public class LensPayloadTests
    {
        [Test]
        public void NullEmptyOrWhitespace_IsRejected()
        {
            Assert.IsFalse(LensPayloads.TryNormalizeLensId(null, out string ignored1));
            Assert.IsFalse(LensPayloads.TryNormalizeLensId(string.Empty, out string ignored2));
            Assert.IsFalse(LensPayloads.TryNormalizeLensId("   ", out string ignored3));
            Assert.IsNull(ignored1);
            Assert.IsNull(ignored2);
            Assert.IsNull(ignored3);
        }

        [Test]
        public void ValidId_IsAcceptedUnchanged()
        {
            Assert.IsTrue(LensPayloads.TryNormalizeLensId("cat-ears", out string id));
            Assert.AreEqual("cat-ears", id);
        }

        [Test]
        public void SurroundingWhitespace_IsTrimmed()
        {
            Assert.IsTrue(LensPayloads.TryNormalizeLensId("  cat-ears \t", out string id));
            Assert.AreEqual("cat-ears", id);
        }

        [Test]
        public void ExactMaxLength_IsAccepted_OneOver_IsRejected()
        {
            string max = new string('a', LensPayloads.MaxLensIdLength);
            Assert.IsTrue(LensPayloads.TryNormalizeLensId(max, out string accepted));
            Assert.AreEqual(max, accepted);
            Assert.IsFalse(LensPayloads.TryNormalizeLensId(new string('a', LensPayloads.MaxLensIdLength + 1), out string rejected));
            Assert.IsNull(rejected);
        }

        [Test]
        public void ControlCharacters_AreRejected()
        {
            Assert.IsFalse(LensPayloads.TryNormalizeLensId("cat\0ears", out string ignored1));
            Assert.IsFalse(LensPayloads.TryNormalizeLensId("cat\nears", out string ignored2));
        }

        [Test]
        public void PathAndShellStylePayloads_AreRejected()
        {
            Assert.IsFalse(LensPayloads.TryNormalizeLensId("../etc/passwd", out string ignored1));
            Assert.IsFalse(LensPayloads.TryNormalizeLensId("cat-ears;rm -rf /", out string ignored2));
            Assert.IsFalse(LensPayloads.TryNormalizeLensId("cat ears", out string ignored3));
        }

        [Test]
        public void UnderscoresDotsAndDigits_AreAccepted()
        {
            Assert.IsTrue(LensPayloads.TryNormalizeLensId("Cat_1.2", out string id));
            Assert.AreEqual("Cat_1.2", id);
        }
    }
}

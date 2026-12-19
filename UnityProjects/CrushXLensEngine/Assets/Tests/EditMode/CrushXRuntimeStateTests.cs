using NUnit.Framework;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// Regression tests for the camera-session state machine: one primary owner per session,
    /// single-shot exit, and recovery rules used by the native bridge.
    /// </summary>
    public class CrushXRuntimeStateTests
    {
        [SetUp] public void SetUp() { CrushXRuntimeState.Reset(); }
        [TearDown] public void TearDown() { CrushXRuntimeState.Reset(); }

        [Test]
        public void TryClaimPrimary_FirstOwnerWins_SecondOwnerRejected()
        {
            var owner = new object();
            Assert.IsTrue(CrushXRuntimeState.TryClaimPrimary(owner));
            Assert.AreSame(owner, CrushXRuntimeState.Primary);
            Assert.IsFalse(CrushXRuntimeState.TryClaimPrimary(new object()));
            Assert.AreSame(owner, CrushXRuntimeState.Primary);
        }

        [Test]
        public void TryClaimPrimary_SameOwnerReclaimsIdempotently()
        {
            var owner = new object();
            Assert.IsTrue(CrushXRuntimeState.TryClaimPrimary(owner));
            Assert.IsTrue(CrushXRuntimeState.TryClaimPrimary(owner));
        }

        [Test]
        public void TryClaimPrimary_NullIsRejected()
        {
            Assert.IsFalse(CrushXRuntimeState.TryClaimPrimary(null));
            Assert.IsNull(CrushXRuntimeState.Primary);
        }

        [Test]
        public void ReleasePrimary_OnlyOwnerCanRelease()
        {
            var owner = new object();
            CrushXRuntimeState.TryClaimPrimary(owner);
            Assert.IsFalse(CrushXRuntimeState.ReleasePrimary(new object()));
            Assert.AreSame(owner, CrushXRuntimeState.Primary);
            Assert.IsTrue(CrushXRuntimeState.ReleasePrimary(owner));
            Assert.IsNull(CrushXRuntimeState.Primary);
        }

        [Test]
        public void TryBeginExit_IsSingleShot()
        {
            Assert.IsTrue(CrushXRuntimeState.TryBeginExit());
            Assert.IsTrue(CrushXRuntimeState.ExitRequested);
            Assert.IsFalse(CrushXRuntimeState.TryBeginExit());
        }

        [Test]
        public void CancelExit_AllowsRetry()
        {
            CrushXRuntimeState.TryBeginExit();
            CrushXRuntimeState.CancelExit();
            Assert.IsFalse(CrushXRuntimeState.ExitRequested);
            Assert.IsTrue(CrushXRuntimeState.TryBeginExit());
        }

        [Test]
        public void NewPrimaryClaim_ClearsExitFromPreviousSession()
        {
            CrushXRuntimeState.TryClaimPrimary(new object());
            CrushXRuntimeState.TryBeginExit();
            Assert.IsTrue(CrushXRuntimeState.TryClaimPrimary(new object()));
            Assert.IsFalse(CrushXRuntimeState.ExitRequested);
            Assert.IsTrue(CrushXRuntimeState.TryBeginExit());
        }

        [Test]
        public void Reset_ClearsClaimAndExit()
        {
            CrushXRuntimeState.TryClaimPrimary(new object());
            CrushXRuntimeState.TryBeginExit();
            CrushXRuntimeState.Reset();
            Assert.IsNull(CrushXRuntimeState.Primary);
            Assert.IsFalse(CrushXRuntimeState.ExitRequested);
        }
    }
}

namespace CrushX.LensEngine
{
    /// <summary>
    /// Process-wide camera session state shared by the native bridge and the lens engine:
    /// exactly one primary engine instance owns the camera session, and an exit back to the
    /// Crush.X host app is accepted once per session. Plain C# so EditMode tests can exercise
    /// the rules without entering Play mode.
    /// </summary>
    public static class CrushXRuntimeState
    {
        private static object primary;
        private static bool exitRequested;

        /// <summary>The object that currently owns the camera session, or null.</summary>
        public static object Primary { get { return primary; } }

        /// <summary>True once an exit to the Crush.X host app has been accepted.</summary>
        public static bool ExitRequested { get { return exitRequested; } }

        /// <summary>
        /// Claim ownership of the camera session. Returns false when a different owner already
        /// holds it. A successful claim starts a fresh session, so any exit request left over
        /// from a previous session is cleared.
        /// </summary>
        public static bool TryClaimPrimary(object claimant)
        {
            if (claimant == null) return false;
            if (primary != null && !ReferenceEquals(primary, claimant)) return false;
            primary = claimant;
            exitRequested = false;
            return true;
        }

        /// <summary>Release ownership. Only the current owner can release it.</summary>
        public static bool ReleasePrimary(object claimant)
        {
            if (!ReferenceEquals(primary, claimant)) return false;
            primary = null;
            return true;
        }

        /// <summary>Accept an exit request exactly once until it is cancelled or a new session starts.</summary>
        public static bool TryBeginExit()
        {
            if (exitRequested) return false;
            exitRequested = true;
            return true;
        }

        /// <summary>Roll back an exit request that could not be carried out so the user can retry.</summary>
        public static void CancelExit() { exitRequested = false; }

        /// <summary>Clear all session state (tests, and Play-mode entry with domain reload disabled).</summary>
        public static void Reset()
        {
            primary = null;
            exitRequested = false;
        }

        [UnityEngine.RuntimeInitializeOnLoadMethod(UnityEngine.RuntimeInitializeLoadType.SubsystemRegistration)]
        private static void ResetOnPlayerStart() { Reset(); }
    }
}

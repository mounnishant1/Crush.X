namespace CrushX.LensEngine
{
    /// <summary>
    /// Validation for payloads arriving over UnitySendMessage from the native Crush.X host.
    /// UnitySendMessage delivers unauthenticated strings, so payloads are treated as untrusted
    /// input: null, oversized or malformed values are rejected before they reach the engine.
    /// </summary>
    public static class LensPayloads
    {
        public const int MaxLensIdLength = 64;

        /// <summary>
        /// Accept only trimmed lens IDs made of letters, digits, '-', '_' or '.'.
        /// Returns false and sets <paramref name="normalized"/> to null for anything else.
        /// </summary>
        public static bool TryNormalizeLensId(string raw, out string normalized)
        {
            normalized = null;
            if (string.IsNullOrEmpty(raw)) return false;
            string trimmed = raw.Trim();
            if (trimmed.Length == 0 || trimmed.Length > MaxLensIdLength) return false;
            for (int i = 0; i < trimmed.Length; i++)
            {
                char c = trimmed[i];
                if (!char.IsLetterOrDigit(c) && c != '-' && c != '_' && c != '.') return false;
            }
            normalized = trimmed;
            return true;
        }
    }
}

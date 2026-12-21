using System;
using System.IO;
using UnityEngine;

namespace CrushX.LensEngine
{
    public static class CaptureManager
    {
        // ScreenCapture is the Unity-rendered frame, including effects. Camera permissions
        // and access to the external gallery need separate Android host integration.
        //
        // The actual capture lives on LensEngineBootstrap because suppressing the debug
        // overlay for the captured frames needs a coroutine, and a static helper cannot
        // own one. This class only decides where files go.
        public static string SavePhoto(LensEngineBootstrap engine)
        {
            if (engine == null) return null;
            return engine.CapturePhoto();
        }

        public static string NextPhotoPath()
        {
            var folder = Path.Combine(Application.persistentDataPath, "CrushXLensCaptures");
            Directory.CreateDirectory(folder);
            string name = "lens_" + DateTime.UtcNow.ToString("yyyyMMdd_HHmmss_fff") + ".png";
            return Path.Combine(folder, name);
        }
    }
}

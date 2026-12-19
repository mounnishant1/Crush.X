using UnityEngine;

namespace CrushX.LensEngine
{
    /// <summary>
    /// Closes the Unity full-screen camera Activity and returns to the Crush.X host app.
    /// The exit request is single-shot per camera session so double taps cannot call
    /// Activity.finish() twice, and a failed close can be retried.
    /// </summary>
    public static class NativeLensLifecycle
    {
        public static void ExitToCrushX()
        {
            if (!CrushXRuntimeState.TryBeginExit())
            {
                Debug.Log("Unity native lens close already requested");
                return;
            }
#if UNITY_ANDROID && !UNITY_EDITOR
            try
            {
                // Finish only the Unity full-screen Activity. Do not call Application.Quit on host app.
                using (var player = new AndroidJavaClass("com.unity3d.player.UnityPlayer"))
                using (var activity = player.GetStatic<AndroidJavaObject>("currentActivity"))
                    if (activity != null) activity.Call("finish");
            }
            catch (System.Exception e)
            {
                CrushXRuntimeState.CancelExit();
                Debug.LogWarning("Unity camera close failed: " + e.GetType().Name);
            }
#else
            Debug.Log("Unity native lens close requested (Editor)");
#endif
        }
    }
}

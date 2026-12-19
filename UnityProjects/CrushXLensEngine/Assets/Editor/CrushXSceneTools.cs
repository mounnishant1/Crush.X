#if UNITY_EDITOR
using UnityEditor;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace CrushX.LensEngine.Editor
{
    public static class CrushXSceneTools
    {
        private const string ScenePath = "Assets/Scenes/CrushXMockDemo.unity";

        [MenuItem("CrushX/Lens Engine/Create Mock Demo Scene")]
        public static void CreateMockDemoScene()
        {
            Scene generatedScene;
            string error;
            bool success = CrushXSceneGenerationSupport.GenerateScene(
                ScenePath,
                IsValidMockScene,
                BuildMockScene,
                out generatedScene,
                out error);

            if (!success)
            {
                EditorUtility.DisplayDialog("Mock scene was not created", error, "OK");
                return;
            }

            SceneManager.SetActiveScene(generatedScene);
            LensEngineBootstrap engine = FindEngine(generatedScene);
            if (engine != null) Selection.activeGameObject = engine.gameObject;
            Debug.Log("Crush.X mock demo scene is ready. This scene uses mock tracking and is not a native AR camera.");
        }

        private static bool BuildMockScene(Scene scene, System.Collections.Generic.List<string> createdAssets, System.Collections.Generic.List<string> createdFolders)
        {
            var cameraObject = new GameObject("Main Camera");
            SceneManager.MoveGameObjectToScene(cameraObject, scene);
            cameraObject.tag = "MainCamera";
            Camera camera = cameraObject.AddComponent<Camera>();
            cameraObject.AddComponent<AudioListener>();
            cameraObject.transform.position = new Vector3(0, 0, -2);
            cameraObject.transform.rotation = Quaternion.identity;
            camera.backgroundColor = new Color(.04f, .065f, .105f);
            camera.clearFlags = CameraClearFlags.SolidColor;
            camera.fieldOfView = 56;

            var engineObject = new GameObject("CrushX Lens Engine (Mock)");
            SceneManager.MoveGameObjectToScene(engineObject, scene);
            engineObject.AddComponent<LensEngineBootstrap>();
            return true;
        }

        private static bool IsValidMockScene(Scene scene)
        {
            if (!scene.IsValid() || !scene.isLoaded) return false;
            Camera[] cameras = CrushXSceneGenerationSupport.FindComponentsInScene<Camera>(scene);
            for (int i = 0; i < cameras.Length; i++)
                if (cameras[i].CompareTag("MainCamera")) return FindEngine(scene) != null;
            return false;
        }

        private static LensEngineBootstrap FindEngine(Scene scene)
        {
            LensEngineBootstrap[] engines = CrushXSceneGenerationSupport.FindComponentsInScene<LensEngineBootstrap>(scene);
            return engines.Length == 1 ? engines[0] : null;
        }
    }
}
#endif

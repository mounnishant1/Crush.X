#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.XR.ARFoundation;
using UnityEngine.XR.ARSubsystems;
using Unity.XR.CoreUtils;

namespace CrushX.LensEngine.Editor
{
    public static class CrushXNativeARSceneTools
    {
        private const string ScenePath = "Assets/SCENES/CrushXNativeAR.unity";
        private const string DepthShaderPath = "Assets/Shaders/CrushXFaceDepth.shader";
        private const string DepthMaterialPath = "Assets/Materials/CrushXFaceDepth.mat";
        private const string FacePrefabPath = "Assets/Prefabs/CrushXARFace.prefab";
        private const string FoxPrefabPath = "Assets/CrushX/ImportedLenses/FoxMask/FoxMask_AR.prefab";

        private static readonly string[] RequiredAssemblies =
        {
            "Unity.XR.ARFoundation",
            "Unity.XR.ARSubsystems",
            "Unity.XR.CoreUtils"
        };

        [MenuItem("CrushX/Lens Engine/Create Native Android AR Scene")]
        public static void CreateNativeAndroidScene()
        {
            string[] missing = CrushXSceneGenerationSupport.MissingAssemblies(
                RequiredAssemblies,
                CrushXSceneGenerationSupport.GetLoadedAssemblyNames());
            if (missing.Length > 0)
            {
                EditorUtility.DisplayDialog(
                    "AR packages are unavailable",
                    "Install or repair these project packages, then reopen the Unity project:\n\n" + string.Join("\n", missing),
                    "OK");
                return;
            }

            Shader depthShader;
            if (!CrushXSceneGenerationSupport.TryLoadRequiredAsset(DepthShaderPath, out depthShader) || !depthShader.isSupported)
            {
                EditorUtility.DisplayDialog(
                    "AR face depth shader unavailable",
                    "Unity could not import a supported shader at " + DepthShaderPath + ". Check the Console and the active render pipeline. No scene was changed.",
                    "OK");
                return;
            }

            Scene generatedScene;
            string error;
            bool success = CrushXSceneGenerationSupport.GenerateScene(
                ScenePath,
                IsValidNativeScene,
                (scene, createdAssets, createdFolders) => BuildNativeScene(scene, createdAssets, createdFolders, depthShader),
                out generatedScene,
                out error);

            if (!success)
            {
                EditorUtility.DisplayDialog("Native AR scene was not created", error, "OK");
                return;
            }

            SceneManager.SetActiveScene(generatedScene);
            LensEngineBootstrap engine = FindSingle<LensEngineBootstrap>(generatedScene);
            if (engine != null) Selection.activeGameObject = engine.gameObject;
            Debug.Log("Crush.X native AR scene is ready. Enable ARCore in Android XR Plug-in Management and verify on a supported physical device.");
        }

        private static bool BuildNativeScene(Scene scene, List<string> createdAssets, List<string> createdFolders, Shader depthShader)
        {
            if (!EditorApplication.ExecuteMenuItem("GameObject/XR/AR Session"))
                throw new InvalidOperationException("Unity could not create an AR Session. Confirm AR Foundation 6 is installed and the GameObject > XR > AR Session menu is available.");
            if (!EditorApplication.ExecuteMenuItem("GameObject/XR/XR Origin (Mobile AR)"))
                throw new InvalidOperationException("Unity could not create an XR Origin (Mobile AR). Confirm AR Foundation 6 scene setup is available from GameObject > XR.");

            ARSession[] sessions = CrushXSceneGenerationSupport.FindComponentsInScene<ARSession>(scene);
            if (sessions.Length != 1)
                throw new InvalidOperationException("AR scene setup must create exactly one AR Session; found " + sessions.Length + ".");

            XROrigin[] origins = CrushXSceneGenerationSupport.FindComponentsInScene<XROrigin>(scene);
            if (origins.Length != 1)
                throw new InvalidOperationException("AR scene setup must create exactly one XROrigin component; found " + origins.Length + ". Rename is supported; duplicate origins are not.");

            XROrigin origin = origins[0];
            Camera camera = origin.Camera;
            if (camera == null || camera.gameObject.scene != scene)
                throw new InvalidOperationException("The generated XROrigin has no camera in the generated scene.");

            ARCameraManager[] cameraManagers = CrushXSceneGenerationSupport.FindComponentsInScene<ARCameraManager>(scene);
            ARCameraBackground[] backgrounds = CrushXSceneGenerationSupport.FindComponentsInScene<ARCameraBackground>(scene);
            if (cameraManagers.Length != 1 || cameraManagers[0].gameObject != camera.gameObject)
                throw new InvalidOperationException("The XR Origin camera must have exactly one AR Camera Manager; found " + cameraManagers.Length + ".");
            if (backgrounds.Length != 1 || backgrounds[0].gameObject != camera.gameObject)
                throw new InvalidOperationException("The XR Origin camera must have exactly one AR Camera Background; found " + backgrounds.Length + ".");

            ARFaceManager[] faceManagers = CrushXSceneGenerationSupport.FindComponentsInScene<ARFaceManager>(scene);
            if (faceManagers.Length > 1)
                throw new InvalidOperationException("The generated AR scene contains multiple AR Face Managers. Remove duplicates and retry.");
            ARFaceManager faceManager = faceManagers.Length == 1 ? faceManagers[0] : origin.gameObject.AddComponent<ARFaceManager>();
            if (faceManager.gameObject != origin.gameObject)
                throw new InvalidOperationException("The existing AR Face Manager must be attached to the generated XROrigin root; it was not moved or duplicated.");
            cameraManagers[0].requestedFacingDirection = CameraFacingDirection.User;

            Material depthMaterial = LoadOrCreateDepthMaterial(depthShader, createdAssets, createdFolders);
            GameObject facePrefab = LoadOrCreateFacePrefab(depthMaterial, createdAssets, createdFolders);
            faceManager.facePrefab = facePrefab;

            var engine = new GameObject("CrushX Native 3D AR Runtime");
            SceneManager.MoveGameObjectToScene(engine, scene);
            engine.AddComponent<LensEngineBootstrap>();
            var ui = new GameObject("CrushX Native Lens UI");
            SceneManager.MoveGameObjectToScene(ui, scene);
            ui.AddComponent<NativeLensUI>();

            GameObject foxPrefab = AssetDatabase.LoadAssetAtPath<GameObject>(FoxPrefabPath);
            if (foxPrefab != null)
            {
                var bridgeObject = new GameObject("CrushX_LensBridge");
                SceneManager.MoveGameObjectToScene(bridgeObject, scene);
                var bridge = bridgeObject.AddComponent<CrushX.ImportedLenses.FoxMaskARLens>();
                bridge.faceManager = faceManager;
                bridge.foxMaskPrefab = foxPrefab;
                bridge.enabledOnStart = false;
            }
            return IsValidNativeScene(scene);
        }

        private static Material LoadOrCreateDepthMaterial(Shader shader, List<string> createdAssets, List<string> createdFolders)
        {
            Material material = AssetDatabase.LoadAssetAtPath<Material>(DepthMaterialPath);
            if (material == null && CrushXSceneGenerationSupport.AssetPathExists(DepthMaterialPath))
                throw new InvalidOperationException("A non-material file already occupies " + DepthMaterialPath + ". It was not overwritten.");
            if (material != null)
            {
                if (material.shader != shader)
                    throw new InvalidOperationException("Existing material " + DepthMaterialPath + " uses a different shader. It was not overwritten.");
                return material;
            }

            CrushXSceneGenerationSupport.EnsureAssetFolder("Assets/Materials", createdFolders);
            material = new Material(shader) { name = "CrushXFaceDepth" };
            createdAssets.Add(DepthMaterialPath);
            AssetDatabase.CreateAsset(material, DepthMaterialPath);
            Material imported = AssetDatabase.LoadAssetAtPath<Material>(DepthMaterialPath);
            if (imported == null)
                throw new InvalidOperationException("Unity could not create the AR face-depth material at " + DepthMaterialPath + ".");
            return imported;
        }

        private static GameObject LoadOrCreateFacePrefab(Material depthMaterial, List<string> createdAssets, List<string> createdFolders)
        {
            GameObject existing = AssetDatabase.LoadAssetAtPath<GameObject>(FacePrefabPath);
            if (existing == null && CrushXSceneGenerationSupport.AssetPathExists(FacePrefabPath))
                throw new InvalidOperationException("A non-prefab file already occupies " + FacePrefabPath + ". It was not overwritten.");
            if (existing != null)
            {
                ARFace prefabFace = existing.GetComponentInChildren<ARFace>(true);
                ARFaceMeshVisualizer visualizer = existing.GetComponentInChildren<ARFaceMeshVisualizer>(true);
                MeshFilter filter = existing.GetComponentInChildren<MeshFilter>(true);
                MeshRenderer renderer = existing.GetComponentInChildren<MeshRenderer>(true);
                if (prefabFace == null || visualizer == null || filter == null || renderer == null ||
                    renderer.sharedMaterial == null || renderer.sharedMaterial.shader != depthMaterial.shader)
                    throw new InvalidOperationException("Existing prefab " + FacePrefabPath + " is customized or incomplete for the configured face-depth shader. It was not overwritten.");
                return existing;
            }

            CrushXSceneGenerationSupport.EnsureAssetFolder("Assets/Prefabs", createdFolders);
            var face = new GameObject("CrushX AR Face Occlusion");
            try
            {
                face.AddComponent<ARFace>();
                face.AddComponent<MeshFilter>();
                MeshRenderer renderer = face.AddComponent<MeshRenderer>();
                renderer.sharedMaterial = depthMaterial;
                face.AddComponent<ARFaceMeshVisualizer>();
                createdAssets.Add(FacePrefabPath);
                GameObject prefab = PrefabUtility.SaveAsPrefabAsset(face, FacePrefabPath);
                if (prefab == null)
                    throw new InvalidOperationException("Unity could not save the AR face prefab at " + FacePrefabPath + ".");
                if (prefab.GetComponentInChildren<ARFace>(true) == null ||
                    prefab.GetComponentInChildren<ARFaceMeshVisualizer>(true) == null ||
                    prefab.GetComponentInChildren<MeshFilter>(true) == null ||
                    prefab.GetComponentInChildren<MeshRenderer>(true) == null)
                    throw new InvalidOperationException("The saved AR face prefab is missing required face-mesh components.");
                return prefab;
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(face);
            }
        }

        private static bool IsValidNativeScene(Scene scene)
        {
            if (!scene.IsValid() || !scene.isLoaded) return false;
            if (CrushXSceneGenerationSupport.FindComponentsInScene<ARSession>(scene).Length != 1) return false;
            XROrigin[] origins = CrushXSceneGenerationSupport.FindComponentsInScene<XROrigin>(scene);
            if (origins.Length != 1 || origins[0].Camera == null || origins[0].Camera.gameObject.scene != scene) return false;
            Camera camera = origins[0].Camera;
            ARCameraManager[] managers = CrushXSceneGenerationSupport.FindComponentsInScene<ARCameraManager>(scene);
            ARCameraBackground[] backgrounds = CrushXSceneGenerationSupport.FindComponentsInScene<ARCameraBackground>(scene);
            ARFaceManager[] faces = CrushXSceneGenerationSupport.FindComponentsInScene<ARFaceManager>(scene);
            if (managers.Length != 1 || managers[0].gameObject != camera.gameObject) return false;
            if (backgrounds.Length != 1 || backgrounds[0].gameObject != camera.gameObject) return false;
            if (faces.Length != 1 || faces[0].facePrefab == null) return false;
            if (FindSingle<LensEngineBootstrap>(scene) == null || FindSingle<NativeLensUI>(scene) == null) return false;
            GameObject foxPrefab = AssetDatabase.LoadAssetAtPath<GameObject>(FoxPrefabPath);
            if (foxPrefab != null)
            {
                CrushX.ImportedLenses.FoxMaskARLens[] bridges =
                    CrushXSceneGenerationSupport.FindComponentsInScene<CrushX.ImportedLenses.FoxMaskARLens>(scene);
                if (bridges.Length != 1 || bridges[0].faceManager != faces[0] ||
                    bridges[0].foxMaskPrefab != foxPrefab || bridges[0].enabledOnStart) return false;
            }
            return true;
        }

        private static T FindSingle<T>(Scene scene) where T : Component
        {
            T[] components = CrushXSceneGenerationSupport.FindComponentsInScene<T>(scene);
            return components.Length == 1 ? components[0] : null;
        }
    }
}
#endif

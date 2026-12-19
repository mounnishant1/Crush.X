#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using NUnit.Framework;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
using Unity.XR.CoreUtils;
using CrushX.LensEngine.Editor;

namespace CrushX.LensEngine.Tests
{
    public class CrushXSceneGenerationTests
    {
        private EditorBuildSettingsScene[] originalBuildScenes;
        private Scene originalActiveScene;
        private string testFolder;
        private readonly List<Scene> testScenes = new List<Scene>();

        [SetUp]
        public void SetUp()
        {
            originalBuildScenes = EditorBuildSettings.scenes;
            originalActiveScene = SceneManager.GetActiveScene();
            testFolder = "Assets/__CrushXSceneTests_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", testFolder.Substring("Assets/".Length));
        }

        [TearDown]
        public void TearDown()
        {
            for (int i = testScenes.Count - 1; i >= 0; i--)
            {
                Scene scene = testScenes[i];
                if (scene.IsValid() && scene.isLoaded && scene != originalActiveScene)
                {
                    EditorSceneManager.MarkSceneClean(scene);
                    EditorSceneManager.CloseScene(scene, true);
                }
            }
            testScenes.Clear();
            for (int i = SceneManager.sceneCount - 1; i >= 0; i--)
            {
                Scene scene = SceneManager.GetSceneAt(i);
                if (scene.IsValid() && scene.isLoaded && scene.path.StartsWith(testFolder, StringComparison.Ordinal))
                {
                    EditorSceneManager.MarkSceneClean(scene);
                    EditorSceneManager.CloseScene(scene, true);
                }
            }
            EditorBuildSettings.scenes = originalBuildScenes;
            if (AssetDatabase.IsValidFolder(testFolder)) AssetDatabase.DeleteAsset(testFolder);
            AssetDatabase.Refresh();
            if (originalActiveScene.IsValid() && originalActiveScene.isLoaded)
                SceneManager.SetActiveScene(originalActiveScene);
        }

        [Test]
        public void Merge_PreservesSceneOrderAndExistingEnabledStates()
        {
            var existing = new[]
            {
                new EditorBuildSettingsScene("Assets/Scenes/First.unity", true),
                new EditorBuildSettingsScene("Assets/Scenes/Disabled.unity", false)
            };

            EditorBuildSettingsScene[] merged = CrushXSceneGenerationSupport.MergeBuildScenes(
                existing, "Assets/Scenes/Generated.unity");

            Assert.AreEqual(3, merged.Length);
            Assert.AreEqual("Assets/Scenes/First.unity", merged[0].path);
            Assert.IsTrue(merged[0].enabled);
            Assert.AreEqual("Assets/Scenes/Disabled.unity", merged[1].path);
            Assert.IsFalse(merged[1].enabled);
            Assert.AreEqual("Assets/Scenes/Generated.unity", merged[2].path);
            Assert.IsTrue(merged[2].enabled);
        }

        [Test]
        public void Merge_DeduplicatesNormalizedPathsAndKeepsFirstState()
        {
            var existing = new[]
            {
                new EditorBuildSettingsScene("Assets\\Scenes\\Main.unity", false),
                new EditorBuildSettingsScene("Assets/Scenes/Main.unity", true),
                new EditorBuildSettingsScene("Assets/Scenes/Other.unity", false)
            };

            EditorBuildSettingsScene[] once = CrushXSceneGenerationSupport.MergeBuildScenes(
                existing, "Assets/Scenes/Main.unity");
            EditorBuildSettingsScene[] twice = CrushXSceneGenerationSupport.MergeBuildScenes(
                once, "Assets\\Scenes\\Main.unity");

            Assert.AreEqual(2, once.Length);
            Assert.AreEqual(2, twice.Length);
            Assert.AreEqual("Assets/Scenes/Main.unity", twice[0].path);
            Assert.IsFalse(twice[0].enabled);
            Assert.AreEqual("Assets/Scenes/Other.unity", twice[1].path);
            Assert.IsFalse(twice[1].enabled);
        }

        [Test]
        public void Merge_DoesNotEnableAnExistingDisabledGeneratedScene()
        {
            var existing = new[] { new EditorBuildSettingsScene("Assets/Scenes/Generated.unity", false) };
            EditorBuildSettingsScene[] merged = CrushXSceneGenerationSupport.MergeBuildScenes(
                existing, "Assets/Scenes/Generated.unity");
            Assert.AreEqual(1, merged.Length);
            Assert.IsFalse(merged[0].enabled);
        }

        [Test]
        public void NormalizeScenePath_RejectsAbsoluteTraversalAndNonScenePaths()
        {
            string normalized;
            Assert.IsFalse(CrushXSceneGenerationSupport.TryNormalizeScenePath("C:/Temp/Bad.unity", out normalized));
            Assert.IsFalse(CrushXSceneGenerationSupport.TryNormalizeScenePath("Assets/../Outside.unity", out normalized));
            Assert.IsFalse(CrushXSceneGenerationSupport.TryNormalizeScenePath("Assets/Scenes/Bad.prefab", out normalized));
            Assert.IsFalse(CrushXSceneGenerationSupport.TryNormalizeScenePath("Packages/SomeScene.unity", out normalized));
            Assert.IsTrue(CrushXSceneGenerationSupport.TryNormalizeScenePath(" ./Assets\\Scenes\\Good.unity ", out normalized));
            Assert.AreEqual("Assets/Scenes/Good.unity", normalized);
        }

        [Test]
        public void GenerateScene_InvalidPathDoesNotChangeEditorSceneOrBuildSettings()
        {
            Scene activeBefore = SceneManager.GetActiveScene();
            int sceneCountBefore = SceneManager.sceneCount;
            EditorBuildSettingsScene[] buildBefore = EditorBuildSettings.scenes;
            Scene generated;
            string error;

            bool result = CrushXSceneGenerationSupport.GenerateScene(
                "../invalid.unity", scene => true,
                (scene, assets, folders) => true, out generated, out error);

            Assert.IsFalse(result);
            Assert.IsNotEmpty(error);
            Assert.AreEqual(activeBefore, SceneManager.GetActiveScene());
            Assert.AreEqual(sceneCountBefore, SceneManager.sceneCount);
            AssertBuildScenesEqual(buildBefore, EditorBuildSettings.scenes);
        }

        [Test]
        public void GenerateScene_FailedBuilderRollsBackAndRestoresOriginalSceneSetup()
        {
            Scene activeBefore = SceneManager.GetActiveScene();
            int sceneCountBefore = SceneManager.sceneCount;
            string path = testFolder + "/Scenes/Failed.unity";
            Scene generated;
            string error;

            bool result = CrushXSceneGenerationSupport.GenerateScene(
                path,
                scene => false,
                (scene, assets, folders) =>
                {
                    var abandoned = new GameObject("Must be rolled back");
                    SceneManager.MoveGameObjectToScene(abandoned, scene);
                    return false;
                },
                out generated,
                out error);

            Assert.IsFalse(result);
            Assert.IsNotEmpty(error);
            Assert.IsFalse(AssetDatabase.LoadAssetAtPath<SceneAsset>(path) != null);
            Assert.IsFalse(AssetDatabase.IsValidFolder(testFolder + "/Scenes"));
            Assert.AreEqual(sceneCountBefore, SceneManager.sceneCount);
            Assert.AreEqual(activeBefore, SceneManager.GetActiveScene());
            AssertBuildScenesEqual(originalBuildScenes, EditorBuildSettings.scenes);
        }


        [Test]
        public void GenerateScene_SuccessPreservesOpenUserScenesAndRepeatedRunIsIdempotent()
        {
            Scene userScene = SceneManager.GetActiveScene();
            string firstExistingPath = testFolder + "/Build/Existing.unity";
            string disabledExistingPath = testFolder + "/Build/Disabled.unity";
            CreateSavedTestScene(firstExistingPath);
            CreateSavedTestScene(disabledExistingPath);
            Assert.IsTrue(SceneManager.SetActiveScene(userScene));
            var existingBuildScenes = new[]
            {
                new EditorBuildSettingsScene(firstExistingPath, true),
                new EditorBuildSettingsScene(disabledExistingPath, false)
            };
            EditorBuildSettings.scenes = existingBuildScenes;
            int sceneCountBefore = SceneManager.sceneCount;
            string path = testFolder + "/Generated.unity";
            Scene generated;
            string error;
            bool result = CrushXSceneGenerationSupport.GenerateScene(
                path,
                scene => FindByName(scene, "Generated marker") != null,
                (scene, assets, folders) =>
                {
                    var marker = new GameObject("Generated marker");
                    SceneManager.MoveGameObjectToScene(marker, scene);
                    return true;
                },
                out generated,
                out error);

            Assert.IsTrue(result, error);
            Assert.IsTrue(userScene.IsValid() && userScene.isLoaded);
            Assert.AreEqual(sceneCountBefore + 1, SceneManager.sceneCount);
            Assert.AreEqual(3, EditorBuildSettings.scenes.Length);
            Assert.AreEqual(existingBuildScenes[0].path, EditorBuildSettings.scenes[0].path);
            Assert.IsTrue(EditorBuildSettings.scenes[0].enabled);
            Assert.AreEqual(existingBuildScenes[1].path, EditorBuildSettings.scenes[1].path);
            Assert.IsFalse(EditorBuildSettings.scenes[1].enabled);
            Assert.AreEqual(path, EditorBuildSettings.scenes[2].path);

            bool builderCalled = false;
            Scene reused;
            result = CrushXSceneGenerationSupport.GenerateScene(
                path,
                scene => FindByName(scene, "Generated marker") != null,
                (scene, assets, folders) => { builderCalled = true; return false; },
                out reused,
                out error);

            Assert.IsTrue(result, error);
            Assert.IsFalse(builderCalled);
            Assert.AreEqual(sceneCountBefore + 1, SceneManager.sceneCount);
            Assert.AreEqual(3, EditorBuildSettings.scenes.Length);
            Assert.AreEqual(generated, reused);
            testScenes.Add(generated);
        }


        [Test]
        public void FailedGenerationPreservesUnsavedUserSceneAndActiveScene()
        {
            Scene userScene = NewTrackedScene();
            Assert.IsTrue(SceneManager.SetActiveScene(userScene));
            var unsaved = new GameObject("Unsaved user work");
            SceneManager.MoveGameObjectToScene(unsaved, userScene);
            EditorSceneManager.MarkSceneDirty(userScene);
            string path = testFolder + "/Scenes/UnsavedFailure.unity";
            Scene generated;
            string error;

            bool result = CrushXSceneGenerationSupport.GenerateScene(
                path,
                scene => false,
                (scene, assets, folders) => false,
                out generated,
                out error);

            Assert.IsFalse(result);
            Assert.IsTrue(userScene.IsValid() && userScene.isLoaded);
            Assert.IsTrue(userScene.isDirty);
            Assert.AreEqual(userScene, SceneManager.GetActiveScene());
            Assert.IsNotNull(FindByName(userScene, "Unsaved user work"));
            Assert.IsFalse(AssetDatabase.IsValidFolder(testFolder + "/Scenes"));
        }

        [Test]
        public void ExistingCustomizedScene_IsNeverOverwrittenOnValidationFailure()
        {
            string path = testFolder + "/Existing.unity";
            Scene authored = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Additive);
            testScenes.Add(authored);
            var custom = new GameObject("Owner customization survives");
            SceneManager.MoveGameObjectToScene(custom, authored);
            Assert.IsTrue(EditorSceneManager.SaveScene(authored, path));
            EditorSceneManager.CloseScene(authored, true);

            Scene generated;
            string error;
            bool builderCalled = false;
            bool result = CrushXSceneGenerationSupport.GenerateScene(
                path,
                scene => false,
                (scene, assets, folders) => { builderCalled = true; return true; },
                out generated,
                out error);

            Assert.IsFalse(result);
            Assert.IsFalse(builderCalled);
            Assert.IsNotEmpty(error);
            Scene reopened = EditorSceneManager.OpenScene(path, OpenSceneMode.Additive);
            testScenes.Add(reopened);
            Assert.IsNotNull(GameObject.Find("Owner customization survives") ?? FindByName(reopened, "Owner customization survives"));
            AssertBuildScenesEqual(originalBuildScenes, EditorBuildSettings.scenes);
        }

        [Test]
        public void ExistingValidScene_IsReusedWithoutCallingBuilderOrChangingItsContents()
        {
            string path = testFolder + "/Reusable.unity";
            Scene authored = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Additive);
            testScenes.Add(authored);
            var marker = new GameObject("Existing valid content");
            SceneManager.MoveGameObjectToScene(marker, authored);
            Assert.IsTrue(EditorSceneManager.SaveScene(authored, path));
            EditorSceneManager.CloseScene(authored, true);

            Scene generated;
            string error;
            bool builderCalled = false;
            bool result = CrushXSceneGenerationSupport.GenerateScene(
                path,
                scene => FindByName(scene, "Existing valid content") != null,
                (scene, assets, folders) => { builderCalled = true; return false; },
                out generated,
                out error);

            Assert.IsTrue(result, error);
            Assert.IsFalse(builderCalled);
            Assert.IsTrue(generated.IsValid() && generated.isLoaded);
            Assert.IsNotNull(FindByName(generated, "Existing valid content"));
            Assert.AreEqual(originalActiveScene, SceneManager.GetActiveScene());
            Assert.AreEqual(path, EditorBuildSettings.scenes[EditorBuildSettings.scenes.Length - 1].path);
            testScenes.Add(generated);
        }

        [Test]
        public void MissingARPackageNamesAreReportedWithoutThrowing()
        {
            string[] missing = CrushXSceneGenerationSupport.MissingAssemblies(
                new[] { "Unity.XR.ARFoundation", "Unity.XR.CoreUtils" },
                new[] { "Unity.XR.ARFoundation" });
            CollectionAssert.AreEqual(new[] { "Unity.XR.CoreUtils" }, missing);
        }

        [Test]
        public void MissingRequiredAssetIsDetectedAndTraversalIsRejected()
        {
            Shader shader;
            Assert.IsFalse(CrushXSceneGenerationSupport.TryLoadRequiredAsset(
                testFolder + "/Missing.shader", out shader));
            Assert.IsFalse(CrushXSceneGenerationSupport.TryLoadRequiredAsset(
                "Assets/../Packages/Missing.shader", out shader));
        }

        [Test]
        public void XROriginDiscovery_IsComponentBasedAndSupportsRenamedObjects()
        {
            Scene scene = NewTrackedScene();
            var renamed = new GameObject("Owner renamed this root");
            SceneManager.MoveGameObjectToScene(renamed, scene);
            renamed.AddComponent<XROrigin>();

            XROrigin[] origins = CrushXSceneGenerationSupport.FindComponentsInScene<XROrigin>(scene);
            Assert.AreEqual(1, origins.Length);
            Assert.AreEqual("Owner renamed this root", origins[0].gameObject.name);
        }

        [Test]
        public void XROriginDiscovery_ReportsMissingAndDuplicateOriginsWithinTargetSceneOnly()
        {
            Scene target = NewTrackedScene();
            Scene unrelated = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Additive);
            testScenes.Add(unrelated);
            var externalRoot = new GameObject("Other scene origin");
            SceneManager.MoveGameObjectToScene(externalRoot, unrelated);
            externalRoot.AddComponent<XROrigin>();

            Assert.AreEqual(0, CrushXSceneGenerationSupport.FindComponentsInScene<XROrigin>(target).Length);
            AddOrigin(target, "first-root");
            AddOrigin(target, "second-root");
            Assert.AreEqual(2, CrushXSceneGenerationSupport.FindComponentsInScene<XROrigin>(target).Length);
            Assert.AreEqual(1, CrushXSceneGenerationSupport.FindComponentsInScene<XROrigin>(unrelated).Length);
        }

        private void CreateSavedTestScene(string path)
        {
            string folder = System.IO.Path.GetDirectoryName(path).Replace('\\', '/');
            CrushXSceneGenerationSupport.EnsureAssetFolder(folder);
            Scene scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Additive);
            testScenes.Add(scene);
            var marker = new GameObject("Valid build scene");
            SceneManager.MoveGameObjectToScene(marker, scene);
            Assert.IsTrue(EditorSceneManager.SaveScene(scene, path));
            EditorSceneManager.MarkSceneClean(scene);
            EditorSceneManager.CloseScene(scene, true);
        }

        private Scene NewTrackedScene()
        {
            Scene scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Additive);
            testScenes.Add(scene);
            return scene;
        }

        private static void AddOrigin(Scene scene, string name)
        {
            var root = new GameObject(name);
            SceneManager.MoveGameObjectToScene(root, scene);
            root.AddComponent<XROrigin>();
        }

        private static GameObject FindByName(Scene scene, string name)
        {
            if (!scene.IsValid() || !scene.isLoaded) return null;
            GameObject[] roots = scene.GetRootGameObjects();
            for (int i = 0; i < roots.Length; i++)
            {
                if (roots[i].name == name) return roots[i];
                Transform[] children = roots[i].GetComponentsInChildren<Transform>(true);
                for (int j = 0; j < children.Length; j++)
                    if (children[j].name == name) return children[j].gameObject;
            }
            return null;
        }

        private static void AssertBuildScenesEqual(EditorBuildSettingsScene[] expected, EditorBuildSettingsScene[] actual)
        {
            Assert.AreEqual(expected.Length, actual.Length);
            for (int i = 0; i < expected.Length; i++)
            {
                Assert.AreEqual(expected[i].path, actual[i].path, "path at index " + i);
                Assert.AreEqual(expected[i].enabled, actual[i].enabled, "enabled at index " + i);
            }
        }
    }
}
#endif

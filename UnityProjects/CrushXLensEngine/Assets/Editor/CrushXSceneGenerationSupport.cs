#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace CrushX.LensEngine.Editor
{
    /// <summary>Non-destructive helpers shared by the Crush.X scene generators.</summary>
    public static class CrushXSceneGenerationSupport
    {
        public static bool TryNormalizeScenePath(string path, out string normalized)
        {
            normalized = null;
            if (string.IsNullOrWhiteSpace(path)) return false;

            string candidate = path.Trim().Replace('\\', '/');
            while (candidate.StartsWith("./", StringComparison.Ordinal)) candidate = candidate.Substring(2);
            while (candidate.Contains("//")) candidate = candidate.Replace("//", "/");
            if (candidate.StartsWith("/", StringComparison.Ordinal) ||
                candidate.IndexOf(':') >= 0 ||
                !candidate.StartsWith("Assets/", StringComparison.Ordinal) ||
                !candidate.EndsWith(".unity", StringComparison.OrdinalIgnoreCase)) return false;

            string[] segments = candidate.Split('/');
            for (int i = 0; i < segments.Length; i++)
            {
                if (string.IsNullOrWhiteSpace(segments[i]) || segments[i] == "." || segments[i] == "..") return false;
            }

            normalized = candidate;
            return true;
        }

        /// <summary>
        /// Keeps the first occurrence and original enabled state of every existing scene,
        /// normalizes separators, and appends a new generated scene exactly once.
        /// </summary>
        public static EditorBuildSettingsScene[] MergeBuildScenes(
            EditorBuildSettingsScene[] existing,
            string generatedPath,
            bool enableNewScene = true)
        {
            string normalizedGeneratedPath;
            if (!TryNormalizeScenePath(generatedPath, out normalizedGeneratedPath))
                throw new ArgumentException("Generated scene path must be a project-relative Assets/*.unity path.", "generatedPath");

            var result = new List<EditorBuildSettingsScene>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (existing != null)
            {
                for (int i = 0; i < existing.Length; i++)
                {
                    EditorBuildSettingsScene item = existing[i];
                    if (item == null) continue;
                    string path = (item.path ?? string.Empty).Trim().Replace('\\', '/');
                    string key = path;
                    string validNormalized;
                    if (TryNormalizeScenePath(path, out validNormalized))
                    {
                        path = validNormalized;
                        key = validNormalized;
                    }
                    if (!seen.Add(key)) continue;
                    result.Add(new EditorBuildSettingsScene(path, item.enabled));
                }
            }

            if (seen.Add(normalizedGeneratedPath))
                result.Add(new EditorBuildSettingsScene(normalizedGeneratedPath, enableNewScene));

            return result.ToArray();
        }

        public static string[] MissingAssemblies(IEnumerable<string> required, IEnumerable<string> loaded)
        {
            var loadedNames = new HashSet<string>(loaded ?? new string[0], StringComparer.Ordinal);
            var missing = new List<string>();
            if (required == null) return missing.ToArray();
            foreach (string name in required)
                if (!string.IsNullOrWhiteSpace(name) && !loadedNames.Contains(name)) missing.Add(name);
            return missing.ToArray();
        }

        public static string[] GetLoadedAssemblyNames()
        {
            Assembly[] assemblies = AppDomain.CurrentDomain.GetAssemblies();
            var names = new string[assemblies.Length];
            for (int i = 0; i < assemblies.Length; i++) names[i] = assemblies[i].GetName().Name;
            return names;
        }

        public static bool TryLoadRequiredAsset<T>(string assetPath, out T asset) where T : UnityEngine.Object
        {
            asset = null;
            if (string.IsNullOrWhiteSpace(assetPath)) return false;
            string normalized = assetPath.Trim().Replace('\\', '/');
            if (!normalized.StartsWith("Assets/", StringComparison.Ordinal)) return false;
            string[] segments = normalized.Split('/');
            for (int i = 0; i < segments.Length; i++)
                if (segments[i] == "." || segments[i] == "..") return false;
            asset = AssetDatabase.LoadAssetAtPath<T>(normalized);
            return asset != null;
        }

        public static T[] FindComponentsInScene<T>(Scene scene) where T : Component
        {
            var matches = new List<T>();
            if (!scene.IsValid() || !scene.isLoaded) return matches.ToArray();
            T[] all = Resources.FindObjectsOfTypeAll<T>();
            for (int i = 0; i < all.Length; i++)
            {
                T component = all[i];
                if (component != null && component.gameObject.scene == scene) matches.Add(component);
            }
            return matches.ToArray();
        }

        public static void EnsureAssetFolder(string folderPath)
        {
            EnsureAssetFolder(folderPath, null);
        }

        public static void EnsureAssetFolder(string folderPath, List<string> createdFolders)
        {
            if (string.IsNullOrWhiteSpace(folderPath))
                throw new ArgumentException("Asset folders must be under Assets.", "folderPath");

            string path = folderPath.Replace('\\', '/').TrimEnd('/');
            if (path == "Assets") return;
            string[] segments = path.Split('/');
            if (segments.Length == 0 || segments[0] != "Assets")
                throw new ArgumentException("Asset folders must be under Assets.", "folderPath");
            string current = "Assets";
            for (int i = 1; i < segments.Length; i++)
            {
                if (segments[i] == ".." || segments[i] == "." || string.IsNullOrWhiteSpace(segments[i]))
                    throw new ArgumentException("Asset folder path contains an invalid segment.", "folderPath");
                string next = current + "/" + segments[i];
                if (!AssetDatabase.IsValidFolder(next))
                {
                    string guid = AssetDatabase.CreateFolder(current, segments[i]);
                    if (string.IsNullOrEmpty(guid) || !AssetDatabase.IsValidFolder(next))
                        throw new IOException("Unity could not create asset folder: " + next);
                    if (createdFolders != null) createdFolders.Add(next);
                }
                current = next;
            }
        }

        /// <summary>
        /// Runs generation in an additive scene. Existing scenes stay open and untouched;
        /// failed work is closed and newly-created assets are removed. Existing valid output
        /// is reused without saving over user customizations.
        /// </summary>
        public static bool GenerateScene(
            string scenePath,
            Func<Scene, bool> validateScene,
            Func<Scene, List<string>, List<string>, bool> buildScene,
            out Scene generatedScene,
            out string error)
        {
            generatedScene = default(Scene);
            error = null;
            string normalizedPath;
            if (!TryNormalizeScenePath(scenePath, out normalizedPath))
            {
                error = "Invalid scene path. Use a project-relative path such as Assets/Scenes/CrushXScene.unity.";
                return false;
            }
            if (validateScene == null || buildScene == null)
            {
                error = "Scene generation requires build and validation callbacks.";
                return false;
            }

            Scene originalActive = SceneManager.GetActiveScene();
            EditorBuildSettingsScene[] originalBuildScenes = EditorBuildSettings.scenes;
            Scene workingScene = SceneManager.GetSceneByPath(normalizedPath);
            bool openedExistingHere = false;
            bool createdWorkingScene = false;
            bool buildSettingsChanged = false;
            bool savedNewScene = false;
            var createdAssets = new List<string>();
            var createdFolders = new List<string>();

            try
            {
                string folder = Path.GetDirectoryName(normalizedPath).Replace('\\', '/');
                EnsureAssetFolder(folder, createdFolders);

                if (!workingScene.IsValid() || !workingScene.isLoaded)
                {
                    if (AssetDatabase.LoadAssetAtPath<SceneAsset>(normalizedPath) != null || AssetPathExists(normalizedPath))
                    {
                        try
                        {
                            workingScene = EditorSceneManager.OpenScene(normalizedPath, OpenSceneMode.Additive);
                            openedExistingHere = true;
                        }
                        catch (Exception openError)
                        {
                            throw new InvalidOperationException("A scene already exists at " + normalizedPath + " but Unity could not open it. It was not overwritten.", openError);
                        }
                    }
                }

                if (workingScene.IsValid() && workingScene.isLoaded)
                {
                    if (!validateScene(workingScene))
                        throw new InvalidOperationException("A customized scene already exists at " + normalizedPath + " and does not meet the generated-scene requirements. It was left unchanged; choose another path or repair it manually.");
                    buildSettingsChanged = true;
                    ApplyBuildSettings(normalizedPath);
                    generatedScene = workingScene;
                    return true;
                }

                workingScene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Additive);
                createdWorkingScene = true;
                if (!workingScene.IsValid() || !workingScene.isLoaded)
                    throw new InvalidOperationException("Unity could not create the isolated additive scene.");
                if (!SceneManager.SetActiveScene(workingScene))
                    throw new InvalidOperationException("Unity could not activate the isolated generation scene.");

                if (!buildScene(workingScene, createdAssets, createdFolders))
                    throw new InvalidOperationException("The scene generator reported a failure before saving.");
                if (!validateScene(workingScene))
                    throw new InvalidOperationException("Generated scene validation failed. The scene was rolled back.");
                if (AssetDatabase.LoadAssetAtPath<SceneAsset>(normalizedPath) != null || AssetPathExists(normalizedPath))
                    throw new InvalidOperationException("A scene appeared at the output path during generation. It was not overwritten.");
                if (!EditorSceneManager.SaveScene(workingScene, normalizedPath))
                    throw new IOException("Unity could not save the generated scene to " + normalizedPath + ".");
                savedNewScene = true;

                buildSettingsChanged = true;
                ApplyBuildSettings(normalizedPath);
                generatedScene = workingScene;
                return true;
            }
            catch (Exception exception)
            {
                error = exception.Message;
                if (buildSettingsChanged)
                {
                    try
                    {
                        EditorBuildSettings.scenes = originalBuildScenes;
                    }
                    catch (Exception rollbackError)
                    {
                        Debug.LogException(rollbackError);
                    }
                }
                if ((createdWorkingScene || openedExistingHere) && workingScene.IsValid() && workingScene.isLoaded)
                    TryRollback(() => EditorSceneManager.CloseScene(workingScene, true));
                if (savedNewScene)
                    TryRollback(() => AssetDatabase.DeleteAsset(normalizedPath));
                for (int i = createdAssets.Count - 1; i >= 0; i--)
                {
                    string assetPath = createdAssets[i];
                    if (!string.IsNullOrWhiteSpace(assetPath)) TryRollback(() => AssetDatabase.DeleteAsset(assetPath));
                }
                for (int i = createdFolders.Count - 1; i >= 0; i--)
                {
                    string folderPath = createdFolders[i];
                    if (AssetDatabase.IsValidFolder(folderPath)) TryRollback(() => AssetDatabase.DeleteAsset(folderPath));
                }
                TryRollback(() => AssetDatabase.Refresh());
                if (originalActive.IsValid() && originalActive.isLoaded)
                    TryRollback(() => SceneManager.SetActiveScene(originalActive));
                generatedScene = default(Scene);
                return false;
            }
            finally
            {
                if (openedExistingHere && workingScene.IsValid() && workingScene.isLoaded &&
                    originalActive.IsValid() && originalActive.isLoaded)
                    SceneManager.SetActiveScene(originalActive);
            }
        }

        private static void TryRollback(Action rollback)
        {
            try { rollback(); }
            catch (Exception rollbackError) { Debug.LogException(rollbackError); }
        }

        public static bool AssetPathExists(string assetPath)
        {
            if (string.IsNullOrWhiteSpace(assetPath) || !assetPath.StartsWith("Assets/", StringComparison.Ordinal))
                return false;
            string projectRoot = Directory.GetParent(Application.dataPath).FullName;
            string absolutePath = Path.Combine(projectRoot, assetPath.Replace('/', Path.DirectorySeparatorChar));
            return File.Exists(absolutePath);
        }

        private static void ApplyBuildSettings(string scenePath)
        {
            EditorBuildSettings.scenes = MergeBuildScenes(EditorBuildSettings.scenes, scenePath);
        }
    }
}
#endif

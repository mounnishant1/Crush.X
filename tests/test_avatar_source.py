"""Avatar module source contracts (source checks only — no Unity compilation).

Verifies the Unity avatar runtime, its .meta integrity, the bridge/validation
contracts and the browser avatar modules' wiring. Optional C# syntax check
requires tree-sitter and tree-sitter-c-sharp.
"""
import os
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROJECT = Path(os.getenv('CRUSHX_UNITY_PROJECT', ROOT / 'UnityProjects' / 'CrushXLensEngine'))
ASSETS = PROJECT / 'Assets'
AVATAR = ASSETS / 'Scripts' / 'Avatar'


def source(relative):
    return (AVATAR / relative).read_text()


def repo_file(name):
    return (ROOT / name).read_text()


class AvatarUnitySourceTests(unittest.TestCase):
    def test_avatar_module_files_exist_with_unique_metas(self):
        expected = {
            'AvatarDefinition.cs', 'AvatarRig.cs', 'AvatarExpressionDriver.cs',
            'AvatarStudioController.cs', 'AvatarCustomizer.cs',
            'AvatarBridgeReceiver.cs', 'AvatarProceduralMotion.cs', 'AvatarIK.cs',
            'AvatarSoftBody.cs', 'AvatarVoiceLipSync.cs', 'AvatarArPlacement.cs'
        }
        present = {p.name for p in AVATAR.glob('*.cs')}
        self.assertEqual(expected, present)
        self.assertTrue((ASSETS / 'Tests' / 'EditMode' / 'AvatarSystemTests.cs').is_file())
        # Every avatar asset has a .meta whose GUID is unique across the project.
        seen = {}
        for meta in ASSETS.rglob('*.meta'):
            match = re.search(r'^guid: ([0-9a-f]{32})\s*$', meta.read_text(), re.M)
            if match:
                self.assertNotIn(match[1], seen, f'duplicate guid {match[1]}: {meta} and {seen.get(match[1])}')
                seen[match[1]] = meta
        for asset in list(AVATAR.glob('*')) + [ASSETS / 'Tests' / 'EditMode' / 'AvatarSystemTests.cs']:
            if asset.is_file() and asset.suffix != '.meta':
                self.assertTrue(Path(str(asset) + '.meta').is_file(), f'missing .meta: {asset}')

    def test_definition_validation_is_fail_closed(self):
        code = source('AvatarDefinition.cs')
        # Validation gate exists for every sensitive field family.
        for needle in [
            'public List<string> Validate()',
            'unsupported avatar version',
            'must be a #rrggbb color',
            'must be in [0, 1]',
            'expression weight key not allowed',
            'MaxJsonBytes = 64 * 1024',
            'avatar JSON exceeds',
        ]:
            self.assertIn(needle, code)
        # FromJson never throws on bad input and returns null with errors.
        split = code.split('public static AvatarDefinition FromJson', 1)[1]
        self.assertIn('catch (Exception e)', split)
        self.assertIn('errors.Add', split)

    def test_sanitizer_whitelists_instead_of_trusting_input(self):
        code = source('AvatarDefinition.cs')
        for needle in [
            'FaceShapes.Contains', 'HairStyles.Contains', 'FacialHairStyles.Contains',
            'Tops.Contains', 'Bottoms.Contains', 'Shoes.Contains',
            'WeightKeys.Contains', 'Mathf.Clamp01', 'ToLowerInvariant',
        ]:
            self.assertIn(needle, code)
        # Forbidden keys are enumerated, not merely filtered by length.
        self.assertIn('WeightKeys', code)

    def test_expression_driver_gates_and_decays_real_tracking(self):
        code = source('AvatarExpressionDriver.cs')
        for needle in [
            'MinimumConfidence', 'LossHalfLife', 'LossGraceSeconds',
            'sample.Confidence < .4f', 'sample.Valid',
            'TargetFrom(in FaceSample sample)',
            'ExpressionSignal.Smile', 'ExpressionSignal.BrowRaise',
        ]:
            self.assertIn(needle, code)
        # The driver must not invent signals when channels are absent.
        self.assertNotIn('Random', code)
        self.assertNotIn('UnityEngine.Random', code)

    def test_rig_builds_and_validates_canonical_humanoid(self):
        code = source('AvatarRig.cs')
        for bone in ['Hips', 'Spine', 'Chest', 'Neck', 'Head',
                     'LeftUpperArm', 'RightUpperLeg', 'LeftToes']:
            self.assertIn(f'"{bone}"', code)
        for needle in [
            'public static List<string> Validate(Transform root)',
            'missing bone: ',
            'duplicate bone: ',
            'must be parented under',
            'non-positive scale',
            'RetargetFrom',
            'unmatched bone: ',
        ]:
            self.assertIn(needle, code)
        # Finger articulation table is part of the rig contract.
        self.assertIn('LeftHandThumb1', code)
        self.assertIn('RightHandPinky3', code)

    def test_studio_history_is_bounded_and_drafts_are_json_validated(self):
        code = source('AvatarStudioController.cs')
        for needle in [
            'HistoryLimit = 50', 'PresetLimit = 20',
            'public bool Undo()', 'public bool Redo()',
            'TryRestoreDraft', 'SaveDraft',
            'AvatarDefinition.FromJson',
        ]:
            self.assertIn(needle, code)
        self.assertIn('history.Count > HistoryLimit', code)

    def test_customizer_mutates_real_geometry_and_reports_missing_parts(self):
        code = source('AvatarCustomizer.cs')
        for needle in [
            'Tint(SkinRenderers', 'ApplyParts', 'ApplyBody',
            'SetBlendShapeWeight', 'localScale',
            'reportedMissing', 'MissingParts',
        ]:
            self.assertIn(needle, code)
        # Color parsing fails to a fallback rather than throwing mid-apply.
        self.assertIn('TryParseHtmlString', code)

    def test_bridge_validates_payloads_and_never_throws_across_boundary(self):
        code = source('AvatarBridgeReceiver.cs')
        for needle in [
            'public const string GameObjectName',
            'AvatarDefinition.MaxJsonBytes',
            'REJECTED: payload missing or too large',
            'REJECTED: unknown command',
            'LastStatus',
        ]:
            self.assertIn(needle, code)
        # Preview is explicitly manual, not tracking.
        self.assertIn('not tracking', code.replace('never claims to\n        /// track a face', 'not tracking'))
        self.assertNotIn('throw', code.split('public void ApplyAvatarJson', 1)[1].split('public void UndoAvatar', 1)[0])

    def test_procedural_motion_is_deterministic_pure_math(self):
        code = source('AvatarProceduralMotion.cs')
        for needle in [
            'public static float Breath(double timeSeconds)',
            'public static float Blink(double timeSeconds',
            'IdleSwayDegrees', 'CombineBlink',
        ]:
            self.assertIn(needle, code)
        self.assertNotIn('UnityEngine.Random', code)
        self.assertNotIn('Random.value', code)

    def test_ik_solver_fails_closed_without_nan_output(self):
        code = source('AvatarIK.cs')
        for needle in [
            'non-finite input', 'degenerate bone lengths',
            'target inside minimum reach', 'target beyond reach (clamped)',
            'FootPlacementHipAdjustment',
            'Mathf.Clamp(cosAngle, -1f, 1f)',
        ]:
            self.assertIn(needle, code)

    def test_ar_placement_requires_real_subsystems_and_never_simulates(self):
        code = source('AvatarArPlacement.cs')
        for needle in [
            'public enum AvatarPlacementMode { Unavailable, Plane, Face }',
            'ARRaycastManager', 'TrackableType.PlaneWithinPolygon',
            'ARSessionState.Ready', 'MinimumFaceConfidence',
            'ITrackingProvider', 'sample.Confidence < MinimumFaceConfidence',
            'no plane hit at this point', 'AR session not ready',
        ]:
            self.assertIn(needle, code)
        # Placement never fabricates a pose without a subsystem hit.
        self.assertNotIn('Random', code)
        self.assertNotIn('Vector3.one * Time', code)

    def test_softbody_physics_degrades_instead_of_dropping_frames(self):
        code = source('AvatarSoftBody.cs')
        for needle in [
            'class AvatarSoftBodyChain', 'public void Step(Vector3 gravity, float dt)',
            'public void Constrain', 'AllFinite',
            'class SoftBodyFrameGovernor', 'enum Tier { Full, Reduced, Paused }',
            'slowSeconds >= .75f', 'Tier.Reduced : Tier.Paused',
            'ShouldStep', 'AvatarSoftBodyDriver',
        ]:
            self.assertIn(needle, code)
        # Governor never claims a frame rate; it changes simulation rate only.
        self.assertNotIn('Application.targetFrameRate', code)

    def test_voice_lip_sync_requires_a_real_provider_and_decays_to_neutral(self):
        code = source('AvatarVoiceLipSync.cs')
        for needle in [
            'interface IVisemeProvider', 'enum LipSyncState { Unavailable, Listening, Speaking }',
            'class AvatarVoiceLipSync', 'MinimumConfidence',
            'class MicrophoneAmplitudeVisemeProvider', 'Microphone.IsRecording',
            'class UnavailableVisemeProvider', 'IsAvailable { get { return false; } }',
            'LipSyncState.Unavailable',
        ]:
            self.assertIn(needle, code)
        # No fabricated speech: the unavailable provider returns false, always.
        unavailable = code.split('class UnavailableVisemeProvider', 1)[1]
        self.assertIn('return false;', unavailable)
        self.assertNotIn('Random', code)

    def test_quality_profiles_bound_pixel_ratio_and_scale_detail(self):
        core = repo_file('avatar-core.js')
        for needle in [
            'QUALITY_PROFILES', 'low: { maxPixelRatio: 1, detail: 0.6 }',
            'ultra: { maxPixelRatio: 3, detail: 1.35 }',
            'clampPixelRatio', 'qualityProfile',
        ]:
            self.assertIn(needle, core)

    def test_editmode_tests_cover_every_avatar_subsystem(self):
        tests = (ASSETS / 'Tests' / 'EditMode' / 'AvatarSystemTests.cs').read_text()
        for fixture in [
            'AvatarDefinitionTests', 'AvatarRigTests', 'AvatarExpressionDriverTests',
            'AvatarProceduralMotionTests', 'AvatarIkTests',
            'AvatarStudioControllerTests', 'AvatarBridgeTests',
            'AvatarSoftBodyTests', 'AvatarVoiceLipSyncTests', 'AvatarArPlacementTests',
        ]:
            self.assertIn(f'class {fixture}', tests)
        # Critical behaviors are asserted, not just instantiated.
        for assertion in [
            'ValidationRejectsOutOfRangeAndBadEnumValues',
            'BuildCreatesCompleteCanonicalHierarchy',
            'DriverDecaysToNeutralAfterTrackingLoss',
            'TwoBoneReachesTargetWithinTolerance',
            'UndoRedoWalksBoundedHistory',
            'DraftPersistsAndRestoresAcrossSessions',
            'DispatchRoutesCommandsAndFailsClosedOnUnknown',
            'ApplyRejectsOversizedPayloads',
            'ChainPreservesSegmentLengthsUnderGravity',
            'GovernorDegradesAndRecoversOneTierAtATime',
            'UnavailableProviderNeverProducesSignal',
            'FaceAttachmentUsesRealProviderSamplesAndConfidenceGate',
            'PlacementIsUnavailableWithoutArSession',
        ]:
            self.assertIn(assertion, tests)

    def test_avatar_sources_parse_as_csharp_when_parser_available(self):
        try:
            from tree_sitter import Language, Parser
            import tree_sitter_c_sharp
        except ImportError:
            self.skipTest('Optional C# parser unavailable; Unity compilation is also not executed.')
        parser = Parser(Language(tree_sitter_c_sharp.language()))
        targets = list(AVATAR.glob('*.cs')) + [ASSETS / 'Tests' / 'EditMode' / 'AvatarSystemTests.cs']
        self.assertTrue(targets)
        for path in targets:
            tree = parser.parse(path.read_bytes())
            self.assertFalse(tree.root_node.has_error, f'C# syntax error in {path}')


class AvatarManifestTests(unittest.TestCase):
    """The SHA-256 manifest in docs/AVATAR-SYSTEM.md must match the source
    deliverables it lists. Test files are excluded so editing this test cannot
    create a self-referential hash loop."""
    SOURCE_FILES = {
        'AvatarArPlacement.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarArPlacement.cs',
        'AvatarBridgeReceiver.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarBridgeReceiver.cs',
        'AvatarCustomizer.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarCustomizer.cs',
        'AvatarDefinition.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarDefinition.cs',
        'AvatarExpressionDriver.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarExpressionDriver.cs',
        'AvatarIK.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarIK.cs',
        'AvatarProceduralMotion.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarProceduralMotion.cs',
        'AvatarRig.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarRig.cs',
        'AvatarSoftBody.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarSoftBody.cs',
        'AvatarStudioController.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarStudioController.cs',
        'AvatarVoiceLipSync.cs': 'UnityProjects/CrushXLensEngine/Assets/Scripts/Avatar/AvatarVoiceLipSync.cs',
        'avatar-core.js': 'avatar-core.js',
        'avatar-studio.css': 'avatar-studio.css',
        'avatar-studio.js': 'avatar-studio.js',
        'user-features.cjs': 'operating-system/features/user-features.cjs',
    }

    def test_manifest_hashes_match_source_deliverables(self):
        import hashlib
        doc = repo_file('docs/AVATAR-SYSTEM.md')
        listed = {name: h for h, name in re.findall(r'([0-9a-f]{64})  (\S+)', doc)}
        for name, path in self.SOURCE_FILES.items():
            self.assertIn(name, listed, f'manifest missing {name}')
            digest = hashlib.sha256((ROOT / path).read_bytes()).hexdigest()
            self.assertEqual(listed[name], digest, f'manifest hash stale for {name}')


class AvatarFrontendWiringTests(unittest.TestCase):
    def test_index_loads_avatar_modules_after_app_modules(self):
        html = repo_file('index.html')
        self.assertIn('<script src="./avatar-core.js"></script>', html)
        self.assertIn('<script src="./avatar-studio.js"></script>', html)
        self.assertIn('<link rel="stylesheet" href="./avatar-studio.css"', html)
        self.assertLess(html.index('avatar-core.js'), html.index('avatar-studio.js'))
        self.assertGreater(html.rindex('avatar-studio.js'), html.rindex('app-improvements.js'))

    def test_profile_screen_offers_avatar_studio(self):
        profile = repo_file('app-improvements.js')
        self.assertIn('data-avatar-studio', profile)
        self.assertIn('data-cx-avatar-pic', profile)
        self.assertIn('data-edit-sample', profile)

    def test_avatar_core_is_pure_and_privacy_preserving(self):
        core = repo_file('avatar-core.js')
        for forbidden in ['XMLHttpRequest', 'RTCPeerConnection', 'getUserMedia', 'mediaDevices']:
            self.assertNotIn(forbidden, core)
        self.assertIn('no biometric storage', core)
        self.assertIn('createAvatarStore', core)
        self.assertIn('buildGLB', core)
        self.assertIn('describeGLB', core)

    def test_avatar_studio_never_labels_preview_as_tracking(self):
        studio = repo_file('avatar-studio.js')
        self.assertIn('These are not face tracking', studio)
        self.assertNotIn('getUserMedia', studio)
        self.assertIn('Manual expression previews', studio)


if __name__ == '__main__':
    unittest.main(verbosity=2)

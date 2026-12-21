using System.Collections.Generic;
using CrushX.Avatar;
using NUnit.Framework;
using UnityEngine;

namespace CrushX.LensEngine.Tests
{
    public sealed class AvatarDefinitionTests
    {
        [Test]
        public void DefaultDefinitionIsValid()
        {
            var definition = new AvatarDefinition();
            Assert.IsEmpty(definition.Validate());
        }

        [Test]
        public void ValidationRejectsOutOfRangeAndBadEnumValues()
        {
            var definition = new AvatarDefinition();
            definition.face.width = 5f;
            definition.skin.tone = "red";
            definition.hair.style = "mohawk";
            definition.name = "";
            List<string> errors = definition.Validate();
            Assert.IsTrue(errors.Exists(e => e.Contains("face.width")));
            Assert.IsTrue(errors.Exists(e => e.Contains("skin.tone")));
            Assert.IsTrue(errors.Exists(e => e.Contains("hair.style")));
            Assert.IsTrue(errors.Exists(e => e.Contains("name")));
        }

        [Test]
        public void ValidationRejectsForbiddenExpressionKeysAndBadWeights()
        {
            var definition = new AvatarDefinition();
            definition.expression.weights.Add(new ExpressionWeight { key = "__proto__", value = 1f });
            definition.expression.weights.Add(new ExpressionWeight { key = "smile", value = 9f });
            List<string> errors = definition.Validate();
            Assert.IsTrue(errors.Exists(e => e.Contains("__proto__")));
            Assert.IsTrue(errors.Exists(e => e.Contains("smile")));
        }

        [Test]
        public void SanitizeClampsAndDropsUnknownValues()
        {
            var dirty = new AvatarDefinition
            {
                name = "  Clipped  ",
                face = new AvatarFace { shape = "round", width = 9f, jaw = -3f, chin = .4f, cheekbone = .5f, forehead = .5f },
                skin = new AvatarSkin { tone = "#AABBCC" }
            };
            AvatarDefinition clean = AvatarDefinition.Sanitize(dirty);
            Assert.AreEqual(1f, clean.face.width);
            Assert.AreEqual(0f, clean.face.jaw);
            Assert.AreEqual("#aabbcc", clean.skin.tone);
            Assert.AreEqual("Clipped", clean.name);
            Assert.IsEmpty(clean.Validate());
        }

        [Test]
        public void JsonRoundTripPreservesValues()
        {
            var definition = new AvatarDefinition { name = "RoundTrip" };
            definition.face.width = .73f;
            definition.accessories.glasses = true;
            definition.expression.weights.Add(new ExpressionWeight { key = "smile", value = .8f });
            string json = definition.ToJson();
            AvatarDefinition parsed = AvatarDefinition.FromJson(json, out List<string> errors);
            Assert.IsEmpty(errors);
            Assert.IsNotNull(parsed);
            Assert.AreEqual("RoundTrip", parsed.name);
            Assert.AreEqual(.73f, parsed.face.width);
            Assert.IsTrue(parsed.accessories.glasses);
            Assert.AreEqual(.8f, parsed.GetWeight("smile"));
        }

        [Test]
        public void FromJsonFailsClosedOnJunkAndOversizedPayloads()
        {
            Assert.IsNull(AvatarDefinition.FromJson(null, out List<string> e1));
            Assert.IsNotEmpty(e1);
            Assert.IsNull(AvatarDefinition.FromJson("{not json", out List<string> e2));
            Assert.IsNotEmpty(e2);
            Assert.IsNull(AvatarDefinition.FromJson(new string('x', AvatarDefinition.MaxJsonBytes + 1), out List<string> e3));
            Assert.IsTrue(e3.Exists(x => x.Contains("exceeds")));
            string hostile = "{\"version\":1,\"face\":{\"width\":99}}";
            Assert.IsNull(AvatarDefinition.FromJson(hostile, out List<string> e4));
            Assert.IsNotEmpty(e4);
        }
    }

    public sealed class AvatarRigTests
    {
        [Test]
        public void BuildCreatesCompleteCanonicalHierarchy()
        {
            var root = new GameObject("RigRoot");
            try
            {
                Transform hips = AvatarRig.Build(root.transform);
                Assert.IsNotNull(hips);
                Assert.AreEqual("Hips", hips.name);
                List<string> errors = AvatarRig.Validate(root.transform);
                Assert.IsEmpty(errors, string.Join("; ", errors));
                foreach (string bone in AvatarRig.RequiredBones)
                    Assert.IsNotNull(AvatarRig.FindDeep(root.transform, bone), "missing " + bone);
                foreach (string finger in AvatarRig.FingerBones)
                    Assert.IsNotNull(AvatarRig.FindDeep(root.transform, finger), "missing " + finger);
            }
            finally { Object.DestroyImmediate(root); }
        }

        [Test]
        public void ValidateReportsMissingBonesAndBadParents()
        {
            var root = new GameObject("RigRoot");
            try
            {
                AvatarRig.Build(root.transform);
                Transform head = AvatarRig.FindDeep(root.transform, "Head");
                Object.DestroyImmediate(head.gameObject);
                List<string> errors = AvatarRig.Validate(root.transform);
                Assert.IsTrue(errors.Exists(e => e.Contains("missing bone: Head")));

                // Re-parent Neck directly under Hips: parent contract must fail.
                Transform neck = AvatarRig.FindDeep(root.transform, "Neck");
                neck.SetParent(root.transform.Find("Hips"), false);
                List<string> parentErrors = AvatarRig.Validate(root.transform);
                Assert.IsTrue(parentErrors.Exists(e => e.Contains("Neck must be parented under Chest")));
            }
            finally { Object.DestroyImmediate(root); }
        }

        [Test]
        public void ValidateRejectsNonPositiveScale()
        {
            var root = new GameObject("RigRoot");
            try
            {
                AvatarRig.Build(root.transform);
                Transform chest = AvatarRig.FindDeep(root.transform, "Chest");
                chest.localScale = new Vector3(0f, 1f, 1f);
                List<string> errors = AvatarRig.Validate(root.transform);
                Assert.IsTrue(errors.Exists(e => e.Contains("non-positive scale")));
            }
            finally { Object.DestroyImmediate(root); }
        }

        [Test]
        public void RetargetCopiesRotationsAndReportsUnmatchedBones()
        {
            var source = new GameObject("Source");
            var target = new GameObject("Target");
            try
            {
                AvatarRig.Build(source.transform);
                AvatarRig.Build(target.transform);
                Transform sourceHead = AvatarRig.FindDeep(source.transform, "Head");
                sourceHead.localRotation = Quaternion.Euler(10f, 20f, 30f);
                List<string> report = AvatarRig.RetargetFrom(source.transform, target.transform);
                Assert.IsEmpty(report.FindAll(r => r.StartsWith("unmatched")));
                Transform targetHead = AvatarRig.FindDeep(target.transform, "Head");
                Assert.AreEqual(sourceHead.localRotation.eulerAngles.y, targetHead.localRotation.eulerAngles.y, 1e-3f);

                Object.DestroyImmediate(AvatarRig.FindDeep(target.transform, "LeftHand").gameObject);
                List<string> broken = AvatarRig.RetargetFrom(source.transform, target.transform);
                Assert.IsTrue(broken.Exists(r => r.Contains("LeftHand")));
            }
            finally
            {
                Object.DestroyImmediate(source);
                Object.DestroyImmediate(target);
            }
        }
    }

    public sealed class AvatarExpressionDriverTests
    {
        private static CrushX.LensEngine.FaceSample Sample(bool valid, float confidence, float mouth, float blink)
        {
            return new CrushX.LensEngine.FaceSample
            {
                Valid = valid,
                Confidence = confidence,
                MouthOpen = mouth,
                Blink = blink
            };
        }

        [Test]
        public void DriverApproachesConfidentTargetWithSmoothing()
        {
            var driver = new AvatarExpressionDriver();
            double now = 0;
            float value = 0f;
            for (int i = 0; i < 60; i++)
            {
                now += .05;
                driver.Step(Sample(true, .95f, 1f, 0f), now, .05f);
                value = driver.Get("jawOpen");
            }
            Assert.Greater(value, .9f, "expected approach to target, got " + value);
        }

        [Test]
        public void DriverDecaysToNeutralAfterTrackingLoss()
        {
            var driver = new AvatarExpressionDriver();
            double now = 0;
            for (int i = 0; i < 40; i++)
            {
                now += .05;
                driver.Step(Sample(true, .95f, 1f, 0f), now, .05f);
            }
            Assert.Greater(driver.Get("jawOpen"), .9f);

            // Grace window holds, then loss half-life decays to neutral.
            for (int i = 0; i < 120; i++)
            {
                now += .05;
                driver.Step(Sample(false, 0f, 0f, 0f), now, .05f);
            }
            Assert.Less(driver.Get("jawOpen"), .05f, "must decay after loss");
        }

        [Test]
        public void DriverGatesLowConfidenceAndNonFiniteInputs()
        {
            var driver = new AvatarExpressionDriver();
            driver.Step(Sample(true, .2f, 1f, 1f), 1, .016f);
            Assert.AreEqual(0f, driver.Get("jawOpen"));
            var nan = Sample(true, .9f, float.NaN, 0f);
            driver.Step(nan, 1.1, .016f);
            Assert.IsFalse(float.IsNaN(driver.Get("jawOpen")));
        }

        [Test]
        public void DriverRecoveryStartsFromCurrentNeverSnaps()
        {
            var driver = new AvatarExpressionDriver();
            double now = 0;
            for (int i = 0; i < 80; i++) { now += .05; driver.Step(Sample(false, 0f, 0f, 0f), now, .05f); }
            float before = driver.Get("jawOpen");
            now += .05;
            driver.Step(Sample(true, .95f, 1f, 0f), now, .05f);
            float after = driver.Get("jawOpen");
            Assert.GreaterOrEqual(after, before);
            for (int i = 0; i < 40; i++) { now += .05; driver.Step(Sample(true, .95f, 1f, 0f), now, .05f); }
            Assert.Greater(driver.Get("jawOpen"), .9f);
        }

        [Test]
        public void DriverResetClearsState()
        {
            var driver = new AvatarExpressionDriver();
            double now = 0;
            for (int i = 0; i < 40; i++) { now += .05; driver.Step(Sample(true, .95f, 1f, 0f), now, .05f); }
            Assert.Greater(driver.Current.Count, 0);
            driver.Reset();
            Assert.AreEqual(0, driver.Current.Count);
            Assert.AreEqual(0f, driver.Get("jawOpen"));
        }
    }

    public sealed class AvatarProceduralMotionTests
    {
        [Test]
        public void BreathIsBoundedAndPeriodic()
        {
            float first = AvatarProceduralMotion.Breath(0);
            for (double t = 0; t < 40; t += .033)
            {
                float value = AvatarProceduralMotion.Breath(t);
                Assert.GreaterOrEqual(value, 0f);
                Assert.LessOrEqual(value, 1f);
            }
            Assert.AreEqual(first, AvatarProceduralMotion.Breath(4.2), 1e-4f);
        }

        [Test]
        public void BlinkIsImpulsiveAndDeterministic()
        {
            Assert.AreEqual(0f, AvatarProceduralMotion.Blink(1.0), 1e-4f);
            float peak = AvatarProceduralMotion.Blink(.06);
            Assert.Greater(peak, .9f);
            Assert.AreEqual(peak, AvatarProceduralMotion.Blink(.06, 0), 1e-6f, "must be deterministic");
            Assert.AreEqual(peak, AvatarProceduralMotion.Blink(.06 + 3.4), 1e-4f, "must repeat on period");
        }

        [Test]
        public void CombineBlinkNeverBelowTrackedValue()
        {
            Assert.AreEqual(.7f, AvatarProceduralMotion.CombineBlink(.7f, 1.0, true), 1e-4f);
            Assert.AreEqual(0f, AvatarProceduralMotion.CombineBlink(0f, 1.0, false), 1e-4f);
            float idle = AvatarProceduralMotion.CombineBlink(0f, .06, true);
            Assert.Greater(idle, .9f);
        }

        [Test]
        public void SwayStaysWithinDocumentedAmplitude()
        {
            for (double t = 0; t < 60; t += .05)
            {
                float sway = AvatarProceduralMotion.IdleSwayDegrees(t);
                Assert.LessOrEqual(Mathf.Abs(sway), .81f);
            }
        }
    }

    public sealed class AvatarIkTests
    {
        [Test]
        public void TwoBoneReachesTargetWithinTolerance()
        {
            Vector3 root = new Vector3(0f, 1.4f, 0f);
            Vector3 mid = new Vector3(.3f, 1.4f, 0f);
            Vector3 end = new Vector3(.6f, 1.4f, 0f);
            Vector3 target = new Vector3(.45f, .9f, .2f);
            var solution = AvatarIK.SolveTwoBone(root, mid, end, target, Vector3.back);
            Assert.IsTrue(solution.Reached, solution.Error);
            Assert.Less(Vector3.Distance(solution.EndPosition, target), .01f);
            // Bone lengths preserved.
            Assert.AreEqual(Vector3.Distance(root, mid), Vector3.Distance(solution.RootPosition, solution.MidPosition), 1e-3f);
            Assert.AreEqual(Vector3.Distance(mid, end), Vector3.Distance(solution.MidPosition, solution.EndPosition), 1e-3f);
        }

        [Test]
        public void TwoBoneClampsBeyondReachWithoutNaN()
        {
            var solution = AvatarIK.SolveTwoBone(
                Vector3.zero, Vector3.right, Vector3.right * 2f,
                Vector3.right * 100f, Vector3.back);
            Assert.IsFalse(solution.Reached);
            Assert.IsNotNull(solution.Error);
            Assert.IsFalse(float.IsNaN(solution.EndPosition.x));
            float reach = Vector3.Distance(solution.RootPosition, solution.EndPosition);
            Assert.LessOrEqual(reach, 2f + 1e-3f);
        }

        [Test]
        public void TwoBoneRejectsDegenerateAndNonFiniteInputs()
        {
            var degenerate = AvatarIK.SolveTwoBone(Vector3.zero, Vector3.zero, Vector3.zero, Vector3.one, Vector3.back);
            Assert.IsNotNull(degenerate.Error);
            var nan = AvatarIK.SolveTwoBone(
                new Vector3(float.NaN, 0f, 0f), Vector3.right, Vector3.right * 2f, Vector3.one, Vector3.back);
            Assert.AreEqual("non-finite input", nan.Error);
            Assert.IsFalse(float.IsNaN(nan.MidPosition.x));
        }

        [Test]
        public void TwoBoneInsideDeadZoneReportsError()
        {
            var solution = AvatarIK.SolveTwoBone(
                Vector3.zero, Vector3.right * .5f, Vector3.right,
                Vector3.zero, Vector3.back);
            Assert.IsNotNull(solution.Error);
            Assert.IsFalse(solution.Reached);
        }

        [Test]
        public void FootPlacementReturnsBoundedAdjustment()
        {
            float adjustment = AvatarIK.FootPlacementHipAdjustment(
                0.1f, 0.15f, 0.08f, 0.08f, 0f, .3f);
            Assert.LessOrEqual(Mathf.Abs(adjustment), .3f);
            Assert.AreEqual(0f, AvatarIK.FootPlacementHipAdjustment(
                float.NaN, 0f, 0f, 0f, 0f, .3f), 1e-6f, "NaN inputs must neutralize");
        }

        [Test]
        public void PoleVectorControlsBendSide()
        {
            Vector3 root = Vector3.zero;
            Vector3 mid = Vector3.up;
            Vector3 end = Vector3.up * 2f;
            Vector3 target = Vector3.right * 1.5f;
            var back = AvatarIK.SolveTwoBone(root, mid, end, target, Vector3.back);
            var front = AvatarIK.SolveTwoBone(root, mid, end, target, Vector3.forward);
            Assert.IsTrue(back.Reached && front.Reached);
            Assert.Less(back.MidPosition.z, 0f, "pole back must bend toward -z");
            Assert.Greater(front.MidPosition.z, 0f, "pole forward must bend toward +z");
        }
    }

    public sealed class AvatarStudioControllerTests
    {
        private string tempRoot;

        [SetUp]
        public void SetUp()
        {
            tempRoot = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "crushx-avatar-test-" + System.Guid.NewGuid().ToString("N"));
            System.IO.Directory.CreateDirectory(tempRoot);
        }

        [TearDown]
        public void TearDown()
        {
            try { System.IO.Directory.Delete(tempRoot, true); } catch { }
        }

        [Test]
        public void UndoRedoWalksBoundedHistory()
        {
            var studio = new AvatarStudioController(tempRoot);
            Assert.IsFalse(studio.CanUndo);
            var a = new AvatarDefinition { name = "Two" };
            var b = new AvatarDefinition { name = "Three" };
            Assert.IsTrue(studio.Apply(a));
            Assert.IsTrue(studio.Apply(b));
            Assert.AreEqual("Three", studio.Current.name);
            Assert.IsTrue(studio.Undo());
            Assert.AreEqual("Two", studio.Current.name);
            Assert.IsTrue(studio.Redo());
            Assert.AreEqual("Three", studio.Current.name);

            for (int i = 0; i < 80; i++)
                Assert.IsTrue(studio.Apply(new AvatarDefinition { name = "N" + i }));
            Assert.LessOrEqual(studio.HistoryCount, AvatarStudioController.HistoryLimit);
            int guard = 0;
            while (studio.Undo() && guard++ < 200) { }
            Assert.IsFalse(studio.CanUndo);
        }

        [Test]
        public void ApplyJsonRejectsInvalidPayloadsWithReason()
        {
            var studio = new AvatarStudioController(tempRoot);
            Assert.IsFalse(studio.ApplyJson("{broken", out string error1));
            Assert.IsNotEmpty(error1);
            Assert.IsFalse(studio.ApplyJson("{\"version\":99}", out string error2));
            Assert.IsNotEmpty(error2);
            Assert.IsTrue(studio.ApplyJson(new AvatarDefinition { name = "Bridge" }.ToJson(), out string error3));
            Assert.IsNull(error3);
            Assert.AreEqual("Bridge", studio.Current.name);
        }

        [Test]
        public void DraftPersistsAndRestoresAcrossSessions()
        {
            var studio = new AvatarStudioController(tempRoot);
            var definition = new AvatarDefinition { name = "Drafty" };
            definition.face.width = .9f;
            Assert.IsTrue(studio.Apply(definition));

            var reopened = new AvatarStudioController(tempRoot);
            Assert.IsTrue(reopened.TryRestoreDraft());
            Assert.AreEqual("Drafty", reopened.Current.name);
            Assert.AreEqual(.9f, reopened.Current.face.width);

            reopened.ClearDraft();
            var third = new AvatarStudioController(tempRoot);
            Assert.IsFalse(third.TryRestoreDraft());
        }

        [Test]
        public void PresetsSaveLoadDeleteWithBoundedListAndValidatedNames()
        {
            var studio = new AvatarStudioController(tempRoot);
            Assert.IsFalse(studio.SavePreset("", out string badName));
            Assert.AreEqual("INVALID_PRESET_NAME", badName);
            Assert.IsTrue(studio.SavePreset("Hero", out _));
            Assert.AreEqual(1, studio.ListPresets().Count);

            var other = new AvatarDefinition { name = "Alternate" };
            studio.Apply(other);
            Assert.IsTrue(studio.LoadPreset("Hero", out _));
            Assert.AreEqual("Hero", studio.Current.name);

            for (int i = 0; i < 30; i++) studio.SavePreset("P" + i, out _);
            Assert.LessOrEqual(studio.ListPresets().Count, AvatarStudioController.PresetLimit);

            Assert.IsTrue(studio.DeletePreset("P0"));
            Assert.IsFalse(studio.ListPresets().Contains("P0"));
            Assert.IsFalse(studio.LoadPreset("Ghost", out string missing));
            Assert.IsTrue(missing.Contains("not found"));
        }

        [Test]
        public void InvalidApplyIsRejectedWithoutStateChange()
        {
            var studio = new AvatarStudioController(tempRoot);
            string before = studio.Current.name;
            var invalid = new AvatarDefinition();
            invalid.skin.tone = "not-a-color";
            Assert.IsFalse(studio.Apply(invalid));
            Assert.AreEqual(before, studio.Current.name);
        }
    }

    public sealed class AvatarSoftBodyTests
    {
        [Test]
        public void ChainPreservesSegmentLengthsUnderGravity()
        {
            var rest = new List<Vector3>
            {
                Vector3.zero, Vector3.down * .05f, Vector3.down * .10f, Vector3.down * .15f
            };
            var chain = new AvatarSoftBodyChain(rest);
            for (int i = 0; i < 120; i++)
            {
                chain.Step(new Vector3(0f, -9.81f, 0f), 1f / 60f);
                chain.Constrain(4);
            }
            Assert.IsTrue(chain.AllFinite(), "simulation must stay finite");
            for (int i = 0; i < chain.SegmentLengths.Length; i++)
            {
                float distance = Vector3.Distance(chain.Positions[i], chain.Positions[i + 1]);
                Assert.AreEqual(chain.SegmentLengths[i], distance, .01f,
                    "segment " + i + " must keep its rest length");
            }
        }

        [Test]
        public void PinnedRootFollowsAndStrandSwings()
        {
            var rest = new List<Vector3> { Vector3.zero, Vector3.down * .05f, Vector3.down * .10f };
            var chain = new AvatarSoftBodyChain(rest);
            chain.Pin(0, Vector3.right);
            for (int i = 0; i < 60; i++)
            {
                chain.Step(new Vector3(0f, -9.81f, 0f), 1f / 60f);
                chain.Constrain(3);
            }
            Assert.AreEqual(Vector3.right, chain.Positions[0], 1e-5f, "root must stay pinned");
            Assert.Greater(chain.Positions[2].y, -0.11f, "tip must swing, not teleport");
            Assert.IsTrue(chain.AllFinite());
        }

        [Test]
        public void ChainRejectsDegenerateConstructionAndResetsSafely()
        {
            Assert.Throws<System.ArgumentException>(() => new AvatarSoftBodyChain(new List<Vector3> { Vector3.zero }));
            Assert.Throws<System.ArgumentOutOfRangeException>(() =>
                new AvatarSoftBodyChain(new List<Vector3> { Vector3.zero, Vector3.one }, 5));
            var chain = new AvatarSoftBodyChain(new List<Vector3> { Vector3.zero, Vector3.down * .05f });
            chain.Reset(new List<Vector3> { Vector3.zero, Vector3.up, Vector3.one }); // length mismatch ignored
            Assert.AreEqual(Vector3.zero, chain.Positions[0]);
            Assert.AreEqual(Vector3.down * .05f, chain.Positions[1]);
            chain.Reset(new List<Vector3> { Vector3.zero, Vector3.up });
            Assert.AreEqual(Vector3.up, chain.Positions[1]);
        }

        [Test]
        public void GovernorDegradesAndRecoversOneTierAtATime()
        {
            var governor = new SoftBodyFrameGovernor();
            Assert.AreEqual(SoftBodyFrameGovernor.Tier.Full, governor.Current);
            Assert.AreEqual(60, governor.StepsPerSecond);

            // Brief spike does not degrade.
            for (int i = 0; i < 5; i++) governor.Observe(40f);
            Assert.AreEqual(SoftBodyFrameGovernor.Tier.Full, governor.Current);

            // Sustained overload drops Full -> Reduced after 0.75 s of credit.
            for (int i = 0; i < 25; i++) governor.Observe(40f);
            Assert.AreEqual(SoftBodyFrameGovernor.Tier.Reduced, governor.Current);
            Assert.Less(governor.StepsPerSecond, 60);

            // Continued overload drops Reduced -> Paused.
            for (int i = 0; i < 25; i++) governor.Observe(40f);
            Assert.AreEqual(SoftBodyFrameGovernor.Tier.Paused, governor.Current);
            Assert.AreEqual(0, governor.StepsPerSecond);

            // Sustained fast frames recover one tier per 0.75 s of credit.
            for (int i = 0; i < 100; i++) governor.Observe(8f);
            Assert.AreEqual(SoftBodyFrameGovernor.Tier.Reduced, governor.Current);
            for (int i = 0; i < 100; i++) governor.Observe(8f);
            Assert.AreEqual(SoftBodyFrameGovernor.Tier.Full, governor.Current);

            // Explicit reset works from any tier.
            for (int i = 0; i < 60; i++) governor.Observe(40f);
            Assert.AreNotEqual(SoftBodyFrameGovernor.Tier.Full, governor.Current);
            governor.Reset();
            Assert.AreEqual(SoftBodyFrameGovernor.Tier.Full, governor.Current);
        }

        [Test]
        public void GovernorStepAccumulatorRespectsTierInterval()
        {
            var governor = new SoftBodyFrameGovernor(fullSteps: 60, reducedSteps: 20);
            float accumulator = 0f;
            int steps = 0;
            for (int i = 0; i < 60; i++) if (governor.ShouldStep(1f / 60f, ref accumulator)) steps++;
            Assert.That(steps, Is.InRange(55, 60), "full tier should step nearly every frame");
            // Sustained 40 ms frames for >0.75 s reach the Reduced tier.
            for (int i = 0; i < 25; i++) governor.Observe(40f);
            Assert.AreEqual(SoftBodyFrameGovernor.Tier.Reduced, governor.Current);
            steps = 0;
            for (int i = 0; i < 60; i++) if (governor.ShouldStep(1f / 60f, ref accumulator)) steps++;
            Assert.That(steps, Is.InRange(10, 25), "reduced tier steps at ~20 Hz");
        }

        [Test]
        public void NonFiniteObservationsAreIgnored()
        {
            var governor = new SoftBodyFrameGovernor();
            governor.Observe(float.NaN);
            governor.Observe(float.PositiveInfinity);
            governor.Observe(-5f);
            Assert.AreEqual(SoftBodyFrameGovernor.Tier.Full, governor.Current);
        }
    }

    public sealed class AvatarVoiceLipSyncTests
    {
        private sealed class FakeProvider : IVisemeProvider
        {
            public string ProviderName { get { return "fake"; } }
            public bool IsAvailable { get; set; } = true;
            public float Jaw;
            public float Confidence = 1f;
            public bool Signal = true;
            public bool TryGetJawOpen(out float jawOpen, out float confidence)
            {
                jawOpen = Jaw;
                confidence = Confidence;
                return Signal;
            }
        }

        [Test]
        public void UnavailableProviderNeverProducesSignal()
        {
            var provider = new UnavailableVisemeProvider();
            Assert.IsFalse(provider.IsAvailable);
            Assert.IsFalse(provider.TryGetJawOpen(out float jaw, out float confidence));
            Assert.AreEqual(0f, jaw);
            Assert.AreEqual(0f, confidence);
        }

        [Test]
        public void LipSyncComponentStartsUnavailableAndNeutral()
        {
            var host = new GameObject("LipSyncTest");
            try
            {
                var lipSync = host.AddComponent<AvatarVoiceLipSync>();
                Assert.AreEqual(LipSyncState.Unavailable, lipSync.State);
                Assert.AreEqual(0f, lipSync.CurrentJawOpen);
                Assert.AreEqual("none", lipSync.ProviderName);
                lipSync.SetProvider(new UnavailableVisemeProvider());
                Assert.AreEqual(LipSyncState.Unavailable, lipSync.State);
                Assert.AreEqual("unconfigured", lipSync.ProviderName);
            }
            finally { Object.DestroyImmediate(host); }
        }

        [Test]
        public void MicrophoneProviderReportsUnavailableWithoutClip()
        {
            var provider = new MicrophoneAmplitudeVisemeProvider(() => null, () => 0);
            Assert.IsFalse(provider.IsAvailable);
            Assert.IsFalse(provider.TryGetJawOpen(out _, out _));
        }

        [Test]
        public void MicrophoneProviderRejectsInsufficientHistoryAndOutOfRangePositions()
        {
            var clip = AudioClip.Create("test", 1024, 1, 44100, false);
            try
            {
                var provider = new MicrophoneAmplitudeVisemeProvider(() => clip, () => 100, 256);
                // Microphone.IsRecording is false in EditMode: unavailable path.
                Assert.IsFalse(provider.IsAvailable);
                Assert.IsFalse(provider.TryGetJawOpen(out _, out _));

                var withRecording = new MicrophoneAmplitudeVisemeProvider(
                    () => clip, () => 999999, 256);
                Assert.IsFalse(withRecording.TryGetJawOpen(out _, out _),
                    "position beyond clip length must be rejected");
            }
            finally { Object.DestroyImmediate(clip); }
        }

        [Test]
        public void ConfidenceGateRejectsWeakSignals()
        {
            var provider = new FakeProvider { Jaw = .9f, Confidence = .1f };
            // Component contract: MinimumConfidence defaults above .1, so this
            // provider would not drive the jaw; assert the gate value directly.
            var host = new GameObject("LipSyncGate");
            try
            {
                var lipSync = host.AddComponent<AvatarVoiceLipSync>();
                Assert.Greater(lipSync.MinimumConfidence, .1f);
                lipSync.SetProvider(provider);
                Assert.AreEqual(LipSyncState.Unavailable, lipSync.State);
                provider.IsAvailable = false;
                lipSync.SetProvider(provider);
                Assert.AreEqual(LipSyncState.Unavailable, lipSync.State);
            }
            finally { Object.DestroyImmediate(host); }
        }
    }

    public sealed class AvatarArPlacementTests
    {
        private sealed class FakeFaceProvider : MonoBehaviour, CrushX.LensEngine.ITrackingProvider
        {
            public CrushX.LensEngine.FaceSample Sample;
            public bool HasSample = true;
            public string ProviderName { get { return "fake-face"; } }
            public bool TryGetFace(out CrushX.LensEngine.FaceSample face)
            {
                face = Sample;
                return HasSample;
            }
        }

        [Test]
        public void PlacementIsUnavailableWithoutArSession()
        {
            var host = new GameObject("ArPlacementTest");
            var avatar = new GameObject("Avatar");
            try
            {
                var placement = host.AddComponent<AvatarArPlacement>();
                placement.AvatarRoot = avatar.transform;
                // EditMode has no running AR session: plane placement must fail closed.
                Assert.IsFalse(placement.TryPlaceOnPlane(new Vector2(100f, 100f)));
                Assert.AreEqual(AvatarPlacementMode.Unavailable, placement.Mode);
                StringAssert.Contains("AR session not ready", placement.LastStatus);
                Assert.IsFalse(placement.TryAttachToFace());
            }
            finally
            {
                Object.DestroyImmediate(avatar);
                Object.DestroyImmediate(host);
            }
        }

        [Test]
        public void PlacementRequiresAvatarRoot()
        {
            var host = new GameObject("ArPlacementNoRoot");
            try
            {
                var placement = host.AddComponent<AvatarArPlacement>();
                Assert.IsFalse(placement.TryPlaceOnPlane(Vector2.zero));
                StringAssert.Contains("avatar root not assigned", placement.LastStatus);
                Assert.IsFalse(placement.TryAttachToFace());
            }
            finally { Object.DestroyImmediate(host); }
        }

        [Test]
        public void FaceAttachmentUsesRealProviderSamplesAndConfidenceGate()
        {
            var host = new GameObject("ArPlacementFace");
            var avatar = new GameObject("Avatar");
            try
            {
                var placement = host.AddComponent<AvatarArPlacement>();
                var provider = host.AddComponent<FakeFaceProvider>();
                placement.AvatarRoot = avatar.transform;
                placement.TrackingProviderComponent = provider;
                placement.AttachToFace = true;

                // No sample: not placed.
                provider.HasSample = false;
                Assert.IsFalse(placement.TryAttachToFace());
                Assert.AreEqual(AvatarPlacementMode.Unavailable, placement.Mode);

                // Low confidence: rejected, avatar unmoved.
                provider.HasSample = true;
                provider.Sample = new CrushX.LensEngine.FaceSample
                {
                    Valid = true, Confidence = .2f,
                    Position = new Vector3(1f, 2f, 3f), Rotation = Quaternion.identity
                };
                Assert.IsFalse(placement.TryAttachToFace());
                StringAssert.Contains("below confidence", placement.LastStatus);
                Assert.AreEqual(Vector3.zero, avatar.transform.position);

                // Confident real sample: avatar takes the provider pose.
                provider.Sample.Confidence = .9f;
                Assert.IsTrue(placement.TryAttachToFace());
                Assert.AreEqual(AvatarPlacementMode.Face, placement.Mode);
                Assert.AreEqual(new Vector3(1f, 2f, 3f), avatar.transform.position);
                StringAssert.Contains("attached to tracked face", placement.LastStatus);
            }
            finally
            {
                Object.DestroyImmediate(avatar);
                Object.DestroyImmediate(host);
            }
        }

        [Test]
        public void DisablingPlacementResetsState()
        {
            var host = new GameObject("ArPlacementDisable");
            try
            {
                var placement = host.AddComponent<AvatarArPlacement>();
                placement.enabled = false;
                Assert.AreEqual(AvatarPlacementMode.Unavailable, placement.Mode);
                StringAssert.Contains("placement disabled", placement.LastStatus);
            }
            finally { Object.DestroyImmediate(host); }
        }
    }

    public sealed class AvatarBridgeTests
    {
        [Test]
        public void DispatchRoutesCommandsAndFailsClosedOnUnknown()
        {
            var host = new GameObject("BridgeTest");
            try
            {
                var studioHost = host.AddComponent<AvatarStudioHost>();
                var receiver = host.AddComponent<AvatarBridgeReceiver>();
                receiver.Studio = studioHost;

                Assert.AreEqual("OK", receiver.Dispatch("apply", new AvatarDefinition { name = "Bridged" }.ToJson()));
                Assert.AreEqual("Bridged", studioHost.Controller.Current.name);
                Assert.AreEqual("OK", receiver.Dispatch("undo", null));
                Assert.AreEqual("OK", receiver.Dispatch("redo", null));
                Assert.AreEqual("OK", receiver.Dispatch("savePreset", "  Named  "));
                Assert.AreEqual(1, studioHost.Controller.ListPresets().Count);
                Assert.AreEqual("REJECTED: unknown command", receiver.Dispatch("teleport", null));
                StringAssert.StartsWith("REJECTED", receiver.Dispatch("apply", "{broken"));
            }
            finally { Object.DestroyImmediate(host); }
        }

        [Test]
        public void ApplyRejectsOversizedPayloads()
        {
            var host = new GameObject("BridgeTest2");
            try
            {
                var studioHost = host.AddComponent<AvatarStudioHost>();
                var receiver = host.AddComponent<AvatarBridgeReceiver>();
                receiver.Studio = studioHost;
                string oversized = "{\"json\":\"" + new string('a', AvatarDefinition.MaxJsonBytes + 2048) + "\"}";
                StringAssert.StartsWith("REJECTED", receiver.Dispatch("apply", oversized));
                Assert.AreEqual("My Avatar", studioHost.Controller.Current.name);
            }
            finally { Object.DestroyImmediate(host); }
        }

        [Test]
        public void ExpressionPreviewAcceptsKnownPresetsOnly()
        {
            var host = new GameObject("BridgeTest3");
            try
            {
                var player = host.AddComponent<AvatarExpressionPlayer>();
                var receiver = host.AddComponent<AvatarBridgeReceiver>();
                receiver.ExpressionPlayer = player;
                Assert.AreEqual("OK", receiver.Dispatch("preview", "smile"));
                Assert.AreEqual("OK", receiver.Dispatch("preview", "neutral"));
                StringAssert.StartsWith("REJECTED", receiver.Dispatch("preview", "not-a-preset"));
            }
            finally { Object.DestroyImmediate(host); }
        }
    }

}

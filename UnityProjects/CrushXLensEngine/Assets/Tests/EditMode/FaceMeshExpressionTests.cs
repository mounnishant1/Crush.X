using System.Collections.Generic;
using NUnit.Framework;
using UnityEngine;

namespace CrushX.LensEngine.Tests
{
    /// <summary>
    /// Tests for the mesh expression estimator.
    ///
    /// These are property tests, not golden numbers: the point is that the estimate
    /// is scale-free (walking closer must not open the mouth), monotonic (a wider
    /// mouth reads as more open) and safe on a bad mesh (no NaN, no exception).
    /// </summary>
    public class FaceMeshExpressionTests
    {
        private const int VertexCount = 1220; // ARKit face mesh

        private static Vector3[] Mesh(float lipHalfGap, float eyeHalfSpan = 0.06f, float scale = 1f)
        {
            var vertices = new Vector3[VertexCount];
            for (int i = 0; i < vertices.Length; i++) vertices[i] = new Vector3(0, 0.5f, 0.4f);
            vertices[FaceMeshExpressionEstimator.EyeLeftOuter] = new Vector3(-eyeHalfSpan, 0.02f, 0);
            vertices[FaceMeshExpressionEstimator.EyeLeftInner] = new Vector3(-eyeHalfSpan * .4f, 0.02f, 0);
            vertices[FaceMeshExpressionEstimator.EyeRightOuter] = new Vector3(eyeHalfSpan, 0.02f, 0);
            vertices[FaceMeshExpressionEstimator.EyeRightInner] = new Vector3(eyeHalfSpan * .4f, 0.02f, 0);
            vertices[FaceMeshExpressionEstimator.LipUpperInner] = new Vector3(0, lipHalfGap, 0);
            vertices[FaceMeshExpressionEstimator.LipLowerInner] = new Vector3(0, -lipHalfGap, 0);
            if (scale != 1f)
            {
                for (int i = 0; i < vertices.Length; i++) vertices[i] *= scale;
            }
            return vertices;
        }

        [Test]
        public void ShortOrMissingMesh_IsRejected()
        {
            Assert.IsFalse(FaceMeshExpressionEstimator.CanEstimate(null));
            Assert.IsFalse(FaceMeshExpressionEstimator.CanEstimate(new List<Vector3>()));
            Assert.IsFalse(FaceMeshExpressionEstimator.CanEstimate(new Vector3[100]));
            Assert.IsTrue(FaceMeshExpressionEstimator.CanEstimate(new Vector3[VertexCount]));
            Assert.IsFalse(FaceMeshExpressionEstimator.TryEstimate(new Vector3[100], out float ignored));
            Assert.AreEqual(0f, ignored);
        }

        [Test]
        public void WiderMouth_ReadsAsMoreOpen()
        {
            Assert.IsTrue(FaceMeshExpressionEstimator.TryEstimate(Mesh(0.005f), out float closed));
            Assert.IsTrue(FaceMeshExpressionEstimator.TryEstimate(Mesh(0.015f), out float halfOpen));
            Assert.IsTrue(FaceMeshExpressionEstimator.TryEstimate(Mesh(0.035f), out float wideOpen));
            Assert.Less(closed, halfOpen, "a wider mouth must not read as closed");
            Assert.Less(halfOpen, wideOpen);
            Assert.GreaterOrEqual(wideOpen, .5f);
            Assert.LessOrEqual(wideOpen, 1f);
        }

        [Test]
        public void MovingCloserToTheCamera_DoesNotChangeTheExpression()
        {
            // Same mouth, face 1.5x larger in frame: the estimate must not move.
            Assert.IsTrue(FaceMeshExpressionEstimator.TryEstimate(Mesh(0.02f), out float near1));
            Assert.IsTrue(FaceMeshExpressionEstimator.TryEstimate(Mesh(0.02f, 0.06f, 1.5f), out float far));
            Assert.AreEqual(near1, far, 1e-3f);
        }

        [Test]
        public void DegenerateMesh_IsRefusedInsteadOfDividingByZero()
        {
            var collapsed = new Vector3[VertexCount]; // every vertex at the origin
            Assert.IsFalse(FaceMeshExpressionEstimator.TryEstimate(collapsed, out float value));
            Assert.AreEqual(0f, value);
            Assert.IsFalse(float.IsNaN(value));
        }

        [Test]
        public void TrackingNoise_StaysInsideTheDeadZone()
        {
            Assert.IsTrue(FaceMeshExpressionEstimator.TryEstimate(Mesh(0.0035f), out float tiny));
            Assert.AreEqual(0f, tiny, "sub-millimetre lip motion must not animate the lens");
        }
    }
}

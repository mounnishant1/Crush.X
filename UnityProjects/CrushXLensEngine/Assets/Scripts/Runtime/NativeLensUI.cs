using UnityEngine;

namespace CrushX.LensEngine
{
    /// <summary>Full-screen native scene controls: swipe horizontally to browse; buttons work without WebView.</summary>
    public sealed class NativeLensUI : MonoBehaviour
    {
        private LensEngineBootstrap engine;
        private Vector2 pointerDown;
        private bool touching;
        private bool adjustingIntensity;
        private float intensityAtGrab;
        private GUIStyle header, status, button;
        private Texture2D dark;

        private void Start() { engine = FindFirstObjectByType<LensEngineBootstrap>(); }

        private void Update()
        {
            if (engine == null) return;
            if (Input.GetKeyDown(KeyCode.Escape)) { NativeLensLifecycle.ExitToCrushX(); return; }
            if (Input.touchCount != 1) { touching = false; return; }
            Touch t = Input.GetTouch(0);
            if (t.phase == TouchPhase.Began)
            {
                pointerDown = t.position;
                touching = true;
                // The right edge is the intensity strip: a vertical drag there must not
                // be mistaken for a horizontal carousel swipe.
                adjustingIntensity = t.position.x > Screen.width * .82f;
                if (adjustingIntensity) intensityAtGrab = engine.Intensity;
            }
            if (touching && adjustingIntensity && (t.phase == TouchPhase.Moved || t.phase == TouchPhase.Stationary))
            {
                float drag = (intensityAtGrab + (pointerDown.y - t.position.y) / (Screen.height * .5f));
                engine.SetIntensity(drag);
                return;
            }
            if (touching && t.phase == TouchPhase.Ended)
            {
                Vector2 delta = t.position - pointerDown;
                if (!adjustingIntensity && Mathf.Abs(delta.x) > Screen.width * .16f && Mathf.Abs(delta.y) < Mathf.Abs(delta.x) * .7f)
                    engine.Step(delta.x < 0 ? 1 : -1);
                touching = false;
                adjustingIntensity = false;
            }
        }

        private void EnsureStyles()
        {
            if (button != null) return;
            dark = new Texture2D(1,1); dark.SetPixel(0,0,new Color(.02f,.035f,.08f,.8f)); dark.Apply();
            button = new GUIStyle(GUI.skin.button) { fontSize=22, fontStyle=FontStyle.Bold };
            button.normal.background = dark;
            button.normal.textColor = Color.white;
            header = new GUIStyle(GUI.skin.label) { fontSize=25, fontStyle=FontStyle.Bold, alignment=TextAnchor.MiddleCenter };
            header.normal.textColor = Color.white;
            status = new GUIStyle(header) { fontSize=18, fontStyle=FontStyle.Normal };
        }

        private void OnGUI()
        {
            if (engine == null) return;
            EnsureStyles();
            float u = Mathf.Max(.6f, Mathf.Min(Screen.width/440f, Screen.height/900f));
            Matrix4x4 old = GUI.matrix;
            GUI.matrix = Matrix4x4.Scale(Vector3.one*u);
            float w=Screen.width/u, h=Screen.height/u;
            GUI.Label(new Rect(w*.2f, 20, w*.6f,45), "Crush.X   3D AR", header);
            if (GUI.Button(new Rect(14,20,78,48), "←", button)) NativeLensLifecycle.ExitToCrushX();
            GUI.Label(new Rect(20,74,w-40,34), engine.TrackingActive ? "Face tracking active" : "Face tracking unavailable", status);
            if (GUI.Button(new Rect(16,h-138,82,68), "‹",button)) engine.Step(-1);
            if (GUI.Button(new Rect(w-98,h-138,82,68), "›",button)) engine.Step(1);
            if (GUI.Button(new Rect(w/2-120,h-144,96,80), "♡",button)) engine.ToggleFavorite();
            if (GUI.Button(new Rect(w/2+24,h-144,96,80), "●",button)) CaptureManager.SavePhoto(engine);
            var selected=LensCatalog.Find(engine.ActiveId);
            GUI.Label(new Rect(18,h-68,w-36,40),selected.HasValue?selected.Value.DisplayName:"Original",header);
            GUI.matrix=old;
        }

        private void OnDestroy() { if (dark != null) Destroy(dark); }
    }
}

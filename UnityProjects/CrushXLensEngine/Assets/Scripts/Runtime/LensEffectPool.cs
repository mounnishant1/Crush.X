using System;
using System.Collections.Generic;
using UnityEngine;

namespace CrushX.LensEngine
{
    /// <summary>
    /// Keeps built lenses alive so switching is activation, not construction.
    ///
    /// Building a lens allocates primitives, meshes and materials; doing that on
    /// every carousel step is what makes lens switching feel heavy on a phone. The
    /// pool builds each lens once, keeps the most recently used ones and destroys
    /// the rest, so memory stays bounded while the common case (stepping back and
    /// forth through a handful of lenses) costs nothing.
    ///
    /// Inactive instances are deactivated, not hidden by moving them: a deactivated
    /// GameObject costs no render or animation work.
    /// </summary>
    public sealed class LensEffectPool
    {
        /// <summary>Builds one lens under the given parent. Injected so the pool is testable.</summary>
        public delegate LensEffect Factory(string id, Transform parent);

        private readonly Transform parent;
        private readonly Factory factory;
        private readonly Action<LensEffect> destroy;
        private readonly int maxPooled;
        private readonly Dictionary<string, LensEffect> live = new Dictionary<string, LensEffect>();
        private readonly List<string> order = new List<string>(); // least recent first
        private string activeId;

        public LensEffectPool(Transform parent, Factory factory, int maxPooled = 4, Action<LensEffect> destroy = null)
        {
            if (factory == null) throw new ArgumentNullException("factory");
            this.parent = parent;
            this.factory = factory;
            this.maxPooled = Mathf.Max(1, maxPooled);
            this.destroy = destroy ?? (effect => { if (effect != null) UnityEngine.Object.Destroy(effect.gameObject); });
        }

        public int Count { get { return live.Count; } }
        public int Builds { get; private set; }
        public int Failures { get; private set; }
        public int Evictions { get; private set; }
        public int Switches { get; private set; }
        public string ActiveId { get { return activeId; } }

        /// <summary>Activate a lens, building it only if it is not already pooled.</summary>
        public LensEffect Show(string id)
        {
            if (string.IsNullOrEmpty(id)) return null;
            LensEffect next;
            if (!live.TryGetValue(id, out next) || next == null)
            {
                try
                {
                    next = factory(id, parent);
                }
                catch (Exception error)
                {
                    // A lens that fails to build must not poison the cache or leave a
                    // half-constructed object rendering: report and carry on.
                    Failures += 1;
                    Debug.LogError("LensEffectPool: building '" + id + "' failed: " + error);
                    return null;
                }
                Builds += 1;
                if (next == null) return null;
                live[id] = next;
                order.Remove(id);
                order.Add(id);
                Trim();
            }
            else
            {
                order.Remove(id);
                order.Add(id);
            }

            if (activeId != null && activeId != id && live.TryGetValue(activeId, out LensEffect previous) && previous != null)
            {
                previous.gameObject.SetActive(false);
            }
            next.gameObject.SetActive(true);
            activeId = id;
            Switches += 1;
            return next;
        }

        /// <summary>Drop the least recently used lens, then the one before it, until bounded.</summary>
        private void Trim()
        {
            while (order.Count > maxPooled)
            {
                string oldest = order[0];
                order.RemoveAt(0);
                LensEffect effect;
                if (live.TryGetValue(oldest, out effect))
                {
                    live.Remove(oldest);
                    if (effect != null) destroy(effect);
                    Evictions += 1;
                }
            }
        }

        /// <summary>Release everything. Safe to call twice.</summary>
        public void Clear()
        {
            foreach (LensEffect effect in live.Values)
            {
                if (effect != null) destroy(effect);
            }
            live.Clear();
            order.Clear();
            activeId = null;
        }
    }
}

# Lens X inventory (audited from source)

Generated 2026-12-21T12:15:00.221Z by `tools/lens-audit.mjs` from
`LensCatalog.cs`, `LensEffects.cs` and the EditMode tests. **No Unity compiler is
present in this environment**, so this is a source audit, not a build.

## Counts

| Status | Lenses |
|---|---|
| qualified | 10 |
| weak | 0 |
| broken | 0 |
| **total** | **10** |

## Per lens

| Id | Name | Category | Status | Declared expressions | Reads face | Primitives | Optional() sites | Findings |
|---|---|---|---|---|---|---|---|---|
| `cat-ears` | Animated Cat | animals | qualified | yes | yes | 4 | 1 | — |
| `puppy` | Playful Puppy | animals | qualified | yes | yes | 5 | 0 | — |
| `cyber-visor` | Cyber Visor | scifi | qualified | no | no | 4 | 1 | — |
| `fox` | Fox Spirit | animals | qualified | no | no | 5 | 2 | — |
| `holo-crown` | Holographic Crown | fantasy | qualified | no | no | 2 | 1 | — |
| `butterfly` | Butterfly Wings | beauty | qualified | no | no | 3 | 0 | — |
| `robo-helmet` | Robo Helmet | scifi | qualified | yes | yes | 7 | 2 | — |
| `celestial-halo` | Celestial Halo | aesthetic | qualified | no | no | 2 | 1 | — |
| `neon-mask` | Neon Glow Mask | scifi | qualified | no | no | 4 | 2 | — |
| `dragon` | Dragon Breath | fantasy | qualified | yes | yes | 5 | 2 | — |

## Findings

- none

## Notes (do not affect status)

- `puppy` — no_optional_layers: no Optional() registration: the layer budget cannot reduce this lens
- `butterfly` — no_optional_layers: no Optional() registration: the layer budget cannot reduce this lens

`Optional()` sites are where a lens registers detail parts the quality tier may
switch off; the base effect always renders. A site inside a loop registers several
parts, so this is a static count - the runtime numbers are pinned by
`LensLayerBudgetTests` in the EditMode suite. `no_optional_layers` is
informational: such a lens cannot degrade, which is fine for a single-piece lens.

## Build scenes

- `Assets/CrushXStartup.unity` — present

## What this means for discovery

The web manifest (`web/lenses/manifest.json`) is generated from this audit:
a lens that is `broken` is written as `status: "draft"` there, and
`LensCatalog.active()` refuses it. Weak lenses stay discoverable but carry their
findings, so the product can label them rather than pretending they are finished.

## How these numbers are kept honest

- Regenerate with `npm run audit:lens` after touching any Unity lens source.
- `tests/lens-audit.test.mjs` re-runs the audit and compares it with the
  committed `artifacts/lens/inventory.json`; a source edit without a
  regeneration fails the suite.
- `tests/web/lens.test.mjs` proves the web manifest exposes exactly the lenses
  this audit qualified, and that the expression flags match the effect code.
- `npm run check:csharp` refuses structurally malformed C# (this environment has
  no C# compiler). Passing it does **not** mean the code compiles; the Unity
  editor run on Windows is still the only authority.

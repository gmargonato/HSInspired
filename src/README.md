# Where to find the code

Start with the screen or behavior you want to change.

```text
src/
├── scenes/              Each screen and its complete workflow
├── visual-components/   Reusable graphics, controls, animation, and assets
├── game-rules/          Game content, deck rules, and match simulation
├── application/         Startup, navigation, and service connections
├── dev-tools/           Inspectors, visual labs, and debugging tools
└── desktop/             Windows, native menus, persistence, and the desktop bridge
```

| Change                                                    | Start here                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------ |
| Main-menu chest and buttons                               | `scenes/main-menu`                                           |
| Collection browsing and deck editing                      | `scenes/collection`                                          |
| Deck creation, including the separate New Deck route      | `scenes/collection/deck-builder`                             |
| Enlarged collection card preview and upgrade controls     | `scenes/collection/card-preview`                             |
| Deck selection, Arena, tavern brawl, settings             | The corresponding folder in `scenes`                         |
| Match board, heroes, minions, weapons, and powers         | `scenes/match/board`                                         |
| Hand placement and dragging                               | `scenes/match/hand`                                          |
| Targeting and attack gestures                             | `scenes/match/targeting`                                     |
| Combat motion and damage/heal feedback                    | `scenes/match/combat`                                        |
| AI decisions and workers used during a match              | `scenes/match/ai`                                            |
| Draw/play/reveal animation and event sequencing           | `scenes/match/presentation`                                  |
| Match loading, HUD, history, results                      | The corresponding folder in `scenes/match`                   |
| Opening hand and mulligan                                 | `scenes/match/game-mulligan-view.ts`                         |
| Card appearance across screens                            | `visual-components/cards`                                    |
| Textures, asset bundles, layout, common controls, effects | The corresponding folder in `visual-components`              |
| Card definitions, deck validation, and match rules        | `game-rules/content`, `game-rules/decks`, `game-rules/match` |
| Startup and concrete renderer services                    | `application/main.ts`, `application/services.ts`             |
| Routes, scene construction, and navigation                | `application/navigation`                                     |
| Injected service interfaces                               | `application/contracts`                                      |
| Session seed generation                                   | `application/match-seed.ts`                                  |
| Inspectors, labs, development runtime adapters            | `dev-tools`                                                  |
| Window lifecycle, native menus, files, desktop services   | `desktop/main`                                               |
| The bridge exposed to the game window                     | `desktop/preload`                                            |
| Message schemas shared by the desktop processes           | `desktop/contracts`                                          |

## Match layers and inspection

The match's end-turn control and two hero powers use original Unity meshes and
animation curves through `scenes/match/board/match-controls-3d.ts`. One match-owned
Three renderer draws a small transparent atlas, which ordinary Pixi sprites place
inside the existing layers. Pixi still owns input, outlines, occlusion and fixed
hero-power shadows; the Three renderer has no shadows. Cameras are orthographic;
hero powers remain directly overhead and end turn tilts 10 degrees toward the
bottom edge. `match-controls-3d-layout.ts` owns this angle and the lighting/material
tuning. The atlas preserves sRGB colors without tone mapping; known-color probes
verify the Three-to-Pixi transfer. Ambient/fill illumination and restrained frame
highlights brighten the original textures without a global brightness filter.
Material animation updates at most 30 times per second while visible. Standard
exhausted powers stop updating; golden backs retain their slow reflection motion.

The `game-controls` asset bundle contains `assets/models/match/match-controls.json`
and the named diffuse textures under the existing match/heroes image domains.
`scripts/export-match-controls.py` reproduces these assets from the local original
installation; runtime and packaged builds require only the exported files. The
standalone experiment has separate exports and is not a production dependency.
Model metadata records original bundle/path IDs, texture hashes and curve tangents.
Golden powers switch to `HeroPowerV2_Golden`, including its leaf geometry, while
retaining the same animation hierarchy. `match-controls-3d-materials.ts` adapts
Unity's `DiffuseReflection` and `DiffuseAlphaMaskScroller` effects to Three using
the exported reflection/specular maps, gem alpha mask, scrolling clouds and active
shader parameters. Serialized legacy gloss fields are not used by these Unity
shaders and must not be treated as extra Phong highlights. These are Three shader
adaptations, not Unity shader binaries or an exact recreation of its scene lighting.
Artwork retains the existing three-second saturation animation. Full-card power previews keep their
existing composition. The optional renderer argument on board views preserves
their use in isolated CPU tests and existing inspectors.

`node scripts/check-match-controls.cjs` exercises the production renderer in an
isolated Electron window and captures standard/golden faces, backs, extra turns,
replacement and dynamic costs under `.tmp/match-controls-check`. It loads every
catalog artwork mapping in both finishes and checks press cancellation, idle atlas
updates and disposal. It does not modify player saves or run the standalone demo.

Match tables use `assets/images/table/board.png`, native-size local/remote golden
frames, and transparent 1920 x 1080 `corner-*.png` overlays. The asset registry
discovers corners at development startup/build and sorts their filename suffixes
numerically; there is no fixed theme count. Restart development or rebuild a
release after adding/removing files. The `game-table` bundle loads and uploads all
themes during match warm-up so the Pause menu can switch them immediately.
Each match starts with a random theme; Pause selections last for that match only.
With no corner files, the base still renders and the selector is hidden.
`scenes/match/board/table-view.ts` shares the composition between loading and play;
`table-layout.ts` owns cropped gold-frame placement. Gold follows the existing
500 class-win local unlock, including refresh when the match crosses the threshold.
Remote gold has a separate layer but remains disabled without opponent eligibility.

Match-wide stacking is declared in `scenes/match/match-layers.ts` and assigned by
`GameBoardView.mountMatchLayers`. Board/HUD/history thumbnails sit below transit
and combat, followed by indicators, passive previews and reveals, hands, pending
card selections, targeting arrows, and modal choices. Loading, settings and results
cover the match. Targeting arrows sit above selected minions and landing effects.
Mulligan transport temporarily sits above its dimmer until the opening completes.
The hand also stays above the dimmer during its opening slide and the dimmer fade.
Internal card/component z-indices only order siblings inside their own layer.
Outgoing choice controls use a dedicated modal-exit layer below hands.
Outgoing mulligan controls use a separate exit layer above the mulligan dimmer
and transport, but below new modal choices.

History keeps a fixed rail parent/depth when inspected. Hover desaturation applies
to gameplay layers without promoting the rail. The match's passive-inspection
predicate blocks history, deck details and board previews during card, attack and
hero-power gestures, including return animations. Delayed previews check the same
predicate before activation; modal choices can explicitly expose board inspection.

Local AI attention samples provisional search candidates as brief, single-object
inspection gestures. Hand plays move only the considered card back downward,
preserving the fan's stacking order; board gestures highlight either the source
or a target, never both. After a 350 ms initial delay, gestures last 600-1000 ms
with 2-4 seconds of quiet between them. Consecutive gestures on the same object
are spaced at least 8 seconds apart. Cosmetic randomness does not use the match
or search RNG. Quiet gaps persist across decisions. Completion clears attention
immediately without delaying play. Timing lives in
`scenes/match/ai/ai-attention-controller.ts`; the downward hand offset lives in
`GAME_BOARD_LAYOUT.remoteHand.attentionDrop`. Both difficulty presets use the same
attention updates. Opponent backs retain card-instance associations internally
through draw, play, discard, and return presentation; faces remain concealed.

Committed opponent attacks independently highlight their actual defender in white
during wind-up and lunge, clearing at impact or interruption. This combat cue
applies to all opponent modes and never delays the attack. With the current
`BOARD_TIMING` values it lasts about 0.26 seconds.

## Card appearance tuning

Authored visual JSON belongs beside its owner: `cards/card-class-colors.json` and
`effects/outline-tunings.json` / `effects/vfx-templates.json` under
`visual-components`. Development editors save to these same source files. Keep
visual data colocated rather than introducing a root configuration folder.


Outlined runtime text uses `visual-components/text-style.ts`. Board and UI numeric
outlines use 10% of font size; compact list counters have a minimum width of one
local design pixel. Complete-card numbers use the `card-number` preset at 8%,
including mana, attack, health, armor, and durability. This preset applies in the
hand, collection, and previews and stays the same through hovering and dragging.
Words and titles use 7/47 of font size. Resolve
the style after any font-size override, including each title-fitting candidate.
Container and viewport scaling then scale letters and outlines together.
Rules ink, fatigue messages, and sleeping Zs have named presets preserving their
original treatment. Fill colors and geometry remain owned by each component.
Pixi labels and the Three hero-power canvas share the same policy; no per-frame
stroke correction or physical-pixel clamp is applied. Artwork lettering and
unoutlined text are independent of this policy.

`npm run test:typography` renders production board views, 2D/3D powers, and
standard/premium cards in a hidden isolated Electron window. It checks fitted
titles, cached card output, stat updates and each presentation's outline preset.
It also renders Cruel Taskmaster at resting and hovered hand sizes, including
buffed/damaged values, and writes 720p/1080p/1440p captures at resolutions 1 and 2
to `.tmp/typography-check`.
It uses temporary profile data and does not start the game or a server.

`visual-components/cards/card-layout.ts` owns positions, sizes, typography, curves,
and layer order. `CARD_PROFILES` groups the settings by minion, spell, weapon, and
hero; differing finishes have adjacent `standard` and `premium` entries.

Coordinates use the 620 x 900 card canvas. Positive Y moves down. Name and rarity
children are relative to their assembly's `position`: move that position to move
the whole assembly, or change a child's placement to move only that element.
For example, `CARD_PROFILES.minion.rarity.premium.gem` adjusts the golden minion
gem, and `slot` adjusts its surround. Premium hero slots are built into the frame.

The asset registry owns authored image dimensions. Display-size adjustments stay
in the layout. `card-render-builder.ts` selects assets and constructs the semantic
render tree; it contains no visual calibration values. Restart the development
session to apply source changes.

Tradeable banners use `CARD_TRADEABLE_LAYOUT` at native size. In a match, the
banner's green outline indicates a legal trade independently of the card's play
outline, including during dragging. App startup and match loading retain the
banner's outline field and warm its shader before interaction.
`cards/tradeable-aura.ts` shares a card-width silhouette so the banner glow matches
the frame aura's thickness. The aura samples the current cost icon's alpha to
stay behind mana/health symbols without splitting the cached card face; the same
mask follows the card's perspective during dragging.

## Startup

Menu startup and match loading share `visual-components/cards/card-render-warmup.ts`
to draw representative complete cards in standard and premium finishes before use.
Match loading also uploads healing textures and exercises healing/projectile shader
passes through `scenes/match/loading/spell-vfx-warmup.ts`. These offscreen samples
release their temporary visuals and render targets while retaining shared programs.

Normal startup shows the HTML `app-start.png` splash while application-owned
menu resources load and upload to the GPU. `application/prepare-menu-resources.ts`
holds their asset scope and GPU residency for the renderer lifetime, including
shared card frames but excluding individual card artwork and match-only bundles.
Only selectable hero portraits belong to `deck-presentation`; transformation
portraits load with `game` and are combined with the menu portraits for matches.
Hero artwork and the shared frame are assembled during bundle acquisition, before
GPU uploads. `visual-components/hero-portrait-layout.ts` preserves the former
358 x 410 canvas and each artwork crop. The former outer-shadow margin stays
transparent; the supplied frame retains its inner shadow. `hero-artwork-mask.png`
clips art to the frame opening. Live `HeroPortrait` containers keep art and frame
together; complete composed textures serve history thumbnails, outlines and
shadow silhouettes. Bundle ownership releases generated textures after the final
scene releases them. Whole-portrait filters target the container; premium saturation
breathes only on the artwork. Both frame variants load before use. At least 500
class wins unlock the premium portrait and hero power for the local player only.
Menus use the displayed hero's class; matches retain the starting class's unlock
through hero/power replacements. The winning match refreshes its presentation when
it crosses the threshold. Deck-button artwork uses the same saturation unlock.
The deck-frame, nine New Deck portraits, Play-button, and Collection expansion-toggle
outline fields stay cached so silhouette generation happens during startup instead
of on menu visits.
Fonts, cached menu data, and texture loading overlap, with asset bundles decoded
in pairs and GPU uploads processed sequentially. Decks, player statistics, and
progression fill their renderer caches; preferences prime the main-process cache
while later reads still see current values. Failed data preloads remain retryable
by the menus instead of preventing the application from starting.
Menu shader paths are warmed offscreen before the first menu frame; the splash
then fades out over 1000 ms before input and queued navigation are enabled.
Development direct-start routes keep their existing preparation path.

## Folder depth

Use one organizational level below each scene or subsystem as the default:
`scenes/match/board/*.ts`, `application/navigation/*.ts`, and
`visual-components/effects/*.ts`. Files with a common prefix stay together;
board heroes, minions, weapons, powers, and shadows are all directly in `board`.
The [board shadow guide](scenes/match/board/board-shadows.md) explains shadow tuning.
The [deck card motion guide](../docs/card-motion.md) inventories local/remote paths,
source evidence, rigid projection rules and the isolated screenshot/playback tool
(`npm run test:card-motion`).

A folder earns its place by helping you find a group of related files. Usually
keep single-file helpers directly with their owner or in an existing related
group: the match seed is in `application`, deck-entry buttons are in `controls`,
and experimental outline directions are in `dev-tools/outline-lab`. Navigation
and contracts have several related files and remain useful groups.

Count depth from the owner, rather than from `src`. A collection workflow can
have `card-preview` and `deck-builder`; a match can have `hand` and `targeting`.
Keep these existing exceptions because their names describe distinct ownership
or required data conventions:

- `desktop/main`, `desktop/preload`, and `desktop/contracts` separate Electron
  processes and their message schemas. Main services and contract IPC schemas
  have one organizational level beneath those owners. Preload's implementation
  and type declaration stay together even though the folder is small.
- `game-rules/content` groups distinct catalogs. The card catalog keeps its
  expansion modules and JSON records together in `cards/sets`.
- `game-rules/match/__snapshots__` follows the test runner's snapshot convention.

Create folders for existing code. Review and document any new deeper nesting
here; do not add folders just to anticipate future work.

Keep a screen's scene adapter, views, controllers, layouts, and animations together.
A separately navigable screen can still belong to a larger workflow: collection
owns both deck creation and the full card-preview screen. The match's hover preview
belongs to match.

Reusable visual components belong in `visual-components`; scene-specific visuals
stay with their scene. Developer inspectors reusing a match component do not make
that component shared. Service contracts and route definitions belong to
`application`, rather than the visual component library. Visual lifecycle bases
may depend on injected contracts, but never on application service implementations.

`game-rules` runs without Electron, PixiJS, DOM, or Node APIs. `desktop/main` owns
platform services; `desktop/preload` exposes their narrow bridge. These process
boundaries remain enforced even though scenes now live directly under `src`.

Route IDs (including `game` and `new-deck`), class names, saved data, asset keys,
and layout/tuning values are independent of folder names. Binary assets remain at
the repository's root `assets` folder. Build output retains Electron's
`out/main`, `out/preload`, and `out/renderer` conventions.

See [AGENTS.md](../AGENTS.md) for ownership rules and
[the source-layout tracker](../docs/source-layout.md) for the move inventory,
validation results, and remaining adjacent issues.

AI difficulty is persisted as `aiDifficulty: auto | easy | expert`. Auto is the
default when no difficulty is saved. In Constructed, Auto adds two seconds to the
opponent's turn budget per rank from 10 seconds at Rank 25 to 58 seconds at Rank 1
and 60 seconds in Legend. In Arena and Tavern Brawl, Auto uses the Expert budget.
Easy and Expert use fixed budgets of 10 and 60 seconds.
The game creates its decision engine in `scenes/match`, without an Electron AI bridge.
The desktop bridge still owns preferences, saved decks, match logs and other native
services. Legacy preferences migrate `hardware` to Easy and `hardware-v2`/`api` to
Expert. Provider configuration and credential loading are retired; obsolete repository key
files have been removed. Preference migration does not delete external user files. The shared decision types and historical match-log readers
remain available to local AI and diagnostics.

New match recordings contain exactly two files: `match.txt` is the concise gameplay
log, and `ai-decisions.md` presents each AI search once with its position, evaluated
options, chosen/executed actions, and compact diagnostic details. The Markdown file
also contains a versioned recording-status header so interrupted sessions can be
marked incomplete without a separate summary file. No raw JSON or conversation
transcript is generated, including when `HSINSPIRED_AI_FULL_TRANSCRIPT` is set.
Existing `ai.json` / `ai-conversation.txt` recordings are kept, with legacy
interruption recovery unchanged.

The `analyze:ai-corpus` command and `scripts/summarize-ai-telemetry.cjs` analyze
historical `ai.json` telemetry. They report `excludedMarkdownMatches` and warn when
newer recordings are excluded; their counts do not represent those matches.
Inspect `ai-decisions.md` for current search choices, durations and fallbacks.
`scripts/extract-expert-replay-contexts.cjs` (and its recorded-replay runner) still
requires a legacy JSON/conversation pair and reports a clear error for new logs.
The readable Markdown summary is not a full replay checkpoint or raw provider
telemetry source; these scripts do not invent missing events, tokens or state.

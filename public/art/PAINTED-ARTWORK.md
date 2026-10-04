# Painted battlefield assets — October 2026

Generated with the built-in image_gen tool. Existing pixel-art assets are retained.

- `troops-painted-v1.png`: 1536×1024, 3×2 transparent atlas; blue/red musketeer, rider, cannon and crew. Runtime extracts each cell at 256×256.
- `troops-painted-motion-v1.png`: matching reload/gallop/service poses.
- `battlefield-painted-v1.png`: quiet meadow texture.

Troops retain constant figure sizes, including the far rank. Ground uses a straight, shallow perspective with a 10% narrower far edge. Drawing and input use the same projection. Soft directional ground shadows are projected from each sprite’s alpha mask; no oval shadow patches are used.

## Troop atlas prompt

Use case: historical-scene. Asset type: production game sprite atlas, transparent PNG. Primary request: higher-resolution realistic hand-painted miniature sprites for an Imperial Age gunpowder tactical game, around 1700-1750. Entire image exactly 1536 by 1024 pixels, exact regular 3 columns by 2 rows of equal 512x512 cells, NO borders, no text. Each sprite centered within its cell with generous transparent padding (all opaque content within central 80% of each cell). Row 1 blue uniforms, Row 2 red uniforms. Column 1 exactly ONE standing musketeer aiming long flintlock left, tricorn hat, coat, white crossbelts, realistic human proportions. Column 2 exactly ONE cavalry rider mounted on one chestnut horse, sabre raised, horse standing ready and facing left. Column 3 ONE bronze field cannon on dark wooden wheeled carriage, barrel pointing left, with ONE small standing gunner on its right. View every subject from identical elevated three-quarter orthographic angle, camera 35 degrees above ground, see front and right side of figures, all units facing screen-left. Realistic historical miniature painting, finely controlled clean edges, restrained navy/crimson/ivory/brass palette, natural materials and anatomically believable proportions, no chunky pixelation, no cartoon outlines, no tiny ornamental noise. Gentle warm daylight from upper left. Same exact poses, scale and materials in both rows, only uniform blue/red differs. Musketeer full height about 340px, horse+rider overall height about 365px; cannon width about 360px. No background, no ground tile, no frame, no labels, no scenery, no baked checkerboard. Genuinely transparent background with clean alpha edges.

## Animation frame prompt

Use case: precise-object-edit. Edit target: provided troop sprite atlas. Create its alternate animation frame. Preserve EXACT 1536x1024 dimensions and the 3 column x 2 row 512x512 cell layout, identical figures, uniforms, palette, scale, camera and centering from input. Change column 1 musketeers in BOTH rows to reloading their flintlock: musket angled upward close to body, using ramrod. Change column 2 horses to a galloping pose, rider leaning forward, keeping whole sprite strictly inside same cell, same scale and central anchor. Change column 3 to cannon slightly recoiled and gunner leaning forward to service breech. No muzzle flash or smoke. Everything else remains consistent for an animation frame. Genuine transparent background, keep clean sprite alpha, no background scenery or checkerboard.

## Terrain prompt

Use case: historical-scene. Asset type: quiet ground texture for a tactical battlefield game, 1536x1536 square. Entire image is a straight-down orthographic aerial view of a continuous flat European meadow, no horizon, no perspective vanishing point. Realistic hand-painted strategy-game terrain: muted sage and olive grass with subtle warm dry patches, sparse low wild grass tufts, very faint old cart tracks. Soft overcast daylight, consistent subtle texture, restrained contrast, readable under miniature troops. No people, no buildings, no trees, no rocks, no roads cutting large lines, no water, no grid, no text, no borders, no vignetting. Same natural detail and scale across the whole texture. Finely painted, slightly stylized realism rather than coarse pixel art or noisy photograph. Seamless-looking edges.


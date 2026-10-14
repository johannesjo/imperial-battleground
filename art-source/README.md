# Art sources (not shipped)

Original artwork and imagegen prompts. Nothing here is copied into the build; the app loads the WebP files in `public/art/`.

- `troops-painted-*.png`: originals of the in-use sprite atlases. Shipped downscaled as lossy WebP (quality 85, lossless alpha), because the game draws every figure from a 256 px sprite cache (`src/art.ts`):
  - `troops-painted-v1`: 3/4 scale (1152×768, 384 px cells), since the main menu shows two of its cells at up to ~370 device px.
  - `troops-painted-motion-v1`: 1/2 scale (768×512, 256 px cells, exactly the cache size).
  - `troops-painted-march-v1`, `troops-painted-directions*-v1`: 116/181 scale (696×928), about the 0.64 the cache draws them at. Their crop regions in `src/art.ts` stay in original 1086 px atlas units and are scaled by the loaded image's width.
- `battlefield-painted-v2.png`: original of the in-use ground texture. Shipped as lossy WebP (quality 85, full size).
- Everything else: earlier, unused art versions.

Regenerate the shipped files after editing an original (Pillow; resize premultiplied so edges get no dark halo):

```sh
python3 - <<'PY'
from PIL import Image
for name, scale in [('troops-painted-v1', 3/4), ('troops-painted-motion-v1', 1/2), ('troops-painted-march-v1', 116/181),
                    ('troops-painted-directions-v1', 116/181), ('troops-painted-directions-march-v1', 116/181),
                    ('troops-painted-directions-passing-v1', 116/181)]:
    im = Image.open(f'art-source/{name}.png').convert('RGBA')
    size = (round(im.width * scale), round(im.height * scale))
    im = im.convert('RGBa').resize(size, Image.LANCZOS).convert('RGBA')
    im.save(f'public/art/{name}.webp', 'WEBP', quality=85, alpha_quality=100, method=6)
Image.open('art-source/battlefield-painted-v2.png').convert('RGB').save('public/art/battlefield-painted-v2.webp', 'WEBP', quality=85, method=6)
PY
```

ImageMagick 6 `convert` ignores `-quality` for WebP on some builds, so use Pillow.

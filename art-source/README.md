# Art sources (not shipped)

Original artwork and imagegen prompts. Nothing here is copied into the build; the app loads the WebP files in `public/art/`.

- `troops-painted-*.png`: originals of the in-use sprite atlases. Shipped as lossless WebP (same dimensions, exact alpha), so atlas coordinates and shadow silhouettes are unchanged.
- `battlefield-painted-v2.png`: original of the in-use ground texture. Shipped as lossy WebP (quality 90).
- Everything else: earlier, unused art versions.

Regenerate a shipped file after editing an original (Pillow):

```sh
python3 -c "from PIL import Image; Image.open('art-source/troops-painted-v1.png').save('public/art/troops-painted-v1.webp', 'WEBP', lossless=True, method=6, quality=100)"
python3 -c "from PIL import Image; Image.open('art-source/battlefield-painted-v2.png').save('public/art/battlefield-painted-v2.webp', 'WEBP', quality=90, method=6)"
```

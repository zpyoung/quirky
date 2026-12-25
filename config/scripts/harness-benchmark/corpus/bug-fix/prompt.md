Some JPEG screenshots cannot be pasted. `readRasterImageDimensions` in `src/shared/raster-image-dimensions.ts` returns `null` for them, although every image viewer opens them.

The failing files have a few stray bytes between the start-of-image marker and the first real segment. JPEG decoders skip bytes until the next `0xff` marker, and this reader should do the same.

Fix the reader. Files with no valid frame must still return `null`. `checks/public.mjs` shows one failing file. Change only files under `src/`.

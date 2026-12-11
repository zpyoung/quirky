import { nativeImage, type NativeImage } from 'electron'
import {
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit
} from '../../shared/clipboard-image'
import { readRasterImageDimensions } from '../../shared/raster-image-dimensions'
import { clipboardFormatReader } from './clipboard-formats'

/**
 * The clipboard image as a NativeImage, or an empty image when none decodes.
 * Throws when the source bytes or decoded dimensions exceed the clipboard image limits.
 */
export async function readClipboardNativeImage(
  reader = clipboardFormatReader
): Promise<NativeImage> {
  const imageTypes = (await reader.availableFormats()).filter((type) => type.startsWith('image/'))
  // CleanShot can store JPEG bytes as public.png, so the raw pasteboard types are decoded by content.
  const formats = [...new Set(['image/png', ...imageTypes, 'public.png', 'public.tiff'])]
  for (const format of formats) {
    const buffer = await reader.readBuffer(format, assertClipboardImageByteLengthWithinLimit)
    if (buffer.length === 0) {
      continue
    }
    const dimensions = readRasterImageDimensions(buffer)
    if (dimensions) {
      assertClipboardImageDimensionsWithinLimit(dimensions)
    }
    const image = nativeImage.createFromBuffer(buffer)
    if (!image.isEmpty()) {
      assertClipboardImageDimensionsWithinLimit(image.getSize())
      return image
    }
  }
  return nativeImage.createEmpty()
}

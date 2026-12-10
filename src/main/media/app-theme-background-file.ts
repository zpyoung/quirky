import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  APP_THEME_BACKGROUND_LIMITS,
  type AppThemeBackgroundImage
} from '../../shared/app-theme-background'
import { readRasterImageDimensions } from '../../shared/raster-image-dimensions'
import { isRasterImagePreviewDimensions } from '../../shared/raster-image-preview-limits'
import { detectImageFileSignature } from '../image-file-signature'
import { isENOENT } from '../ipc/filesystem-path-containment'
import {
  FileTooLargeError,
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../ipc/filesystem/local-regular-file-read'

const { maxBytes, minWidth, minHeight } = APP_THEME_BACKGROUND_LIMITS

type MimeType = AppThemeBackgroundImage['mimeType']

function isStaticPng(bytes: Buffer): boolean {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    const end = offset + 12 + length
    if (end > bytes.length) {
      return false
    }
    const kind = bytes.toString('ascii', offset + 4, offset + 8)
    if (kind === 'acTL' || kind === 'fcTL' || kind === 'fdAT') {
      return false
    }
    if (kind === 'IEND') {
      return length === 0 && end === bytes.length
    }
    offset = end
  }
  return false
}

function isStaticWebp(bytes: Buffer): boolean {
  if (bytes.readUInt32LE(4) + 8 !== bytes.length) {
    return false
  }
  let offset = 12
  let frames = 0
  let hasExtendedHeader = false
  while (offset + 8 <= bytes.length) {
    const kind = bytes.toString('ascii', offset, offset + 4)
    const length = bytes.readUInt32LE(offset + 4)
    const end = offset + 8 + length + (length % 2)
    if (end > bytes.length || kind === 'ANIM' || kind === 'ANMF') {
      return false
    }
    if (kind === 'VP8X') {
      if (hasExtendedHeader || offset !== 12 || length !== 10 || bytes[offset + 8]! & 0x02) {
        return false
      }
      hasExtendedHeader = true
    }
    if (kind === 'VP8 ' || kind === 'VP8L') {
      // The outer VP8X canvas can claim smaller dimensions than the embedded frame.
      const frame = readRasterImageDimensions(
        offset === 12
          ? bytes
          : Buffer.concat([
              bytes.subarray(0, 12),
              bytes.subarray(offset, Math.min(end, offset + 18))
            ])
      )
      if (++frames !== 1 || !isRasterImagePreviewDimensions(frame)) {
        return false
      }
    }
    offset = end
  }
  return offset === bytes.length && frames === 1
}

function backgroundMimeType(bytes: Buffer): MimeType | null {
  const signature = detectImageFileSignature(bytes)
  if (!signature || signature.mimeType === 'image/gif') {
    return null
  }
  const dimensions = readRasterImageDimensions(bytes)
  if (
    !isRasterImagePreviewDimensions(dimensions) ||
    dimensions.width < minWidth ||
    dimensions.height < minHeight
  ) {
    return null
  }
  const { mimeType } = signature
  if (mimeType === 'image/png' && !isStaticPng(bytes)) {
    return null
  }
  if (mimeType === 'image/webp' && !isStaticWebp(bytes)) {
    return null
  }
  return mimeType
}

type BackgroundRaster = { bytes: Buffer; mimeType: MimeType }

export async function readAppThemeBackgroundFile(path: string): Promise<BackgroundRaster | null> {
  try {
    const handle = await open(path, LOCAL_READ_OPEN_FLAGS | constants.O_NOFOLLOW)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > maxBytes) {
        return null
      }
      const bytes = await readLocalFileBounded(handle, maxBytes, stat.size)
      const mimeType = backgroundMimeType(bytes)
      return mimeType ? { bytes, mimeType } : null
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (
      isENOENT(error) ||
      error instanceof FileTooLargeError ||
      (error instanceof Error && 'code' in error && error.code === 'ELOOP')
    ) {
      return null
    }
    throw error
  }
}

export function encodeAppThemeBackgroundImage(image: BackgroundRaster): AppThemeBackgroundImage {
  return { mimeType: image.mimeType, base64: image.bytes.toString('base64') }
}

export function createAppThemeBackgroundFile(profileDirectory: string) {
  const path = join(profileDirectory, 'app-theme-background.raster')
  return {
    async hasImage(): Promise<boolean> {
      try {
        return (await lstat(path)).isFile()
      } catch (error) {
        if (isENOENT(error)) {
          return false
        }
        throw error
      }
    },
    async read(): Promise<AppThemeBackgroundImage | null> {
      const image = await readAppThemeBackgroundFile(path)
      return image ? encodeAppThemeBackgroundImage(image) : null
    },
    async replace(bytes: Buffer): Promise<void> {
      const staging = `${path}.${randomUUID()}.tmp`
      const handle = await open(staging, 'wx', 0o600)
      try {
        try {
          await handle.writeFile(bytes)
        } finally {
          await handle.close()
        }
        await rename(staging, path)
      } finally {
        await rm(staging, { force: true })
      }
    },
    async remove(): Promise<void> {
      await rm(path, { force: true })
    }
  }
}

import { statfs } from 'node:fs/promises'
import path from 'node:path'

// Why: a macOS swapfile only grows into free space on its own volume, so a low
// memory reading is a refused allocation only when that volume is full too.
// Linux is excluded on purpose: its swap is a fixed partition, a fixed-size
// swapfile, or zram, none of which grow into root-fs free space, so the number
// would read as headroom that cannot exist.

const BYTES_PER_MB = 1024 * 1024

export type SwapVolumeFreeSpace = {
  freeMB: number
  /** Which volume was measured. */
  volume: string
}

type SwapVolumeFreeSpaceReader = (
  platform: NodeJS.Platform
) => Promise<SwapVolumeFreeSpace | undefined>

function swapVolumeAnchor(platform: NodeJS.Platform): string | undefined {
  return platform === 'darwin' ? path.sep : undefined
}

async function statfsSwapVolumeFreeSpace(
  platform: NodeJS.Platform
): Promise<SwapVolumeFreeSpace | undefined> {
  const root = swapVolumeAnchor(platform)
  if (!root) {
    return undefined
  }
  try {
    const stats = await statfs(root)
    const bytes = Number(stats.bsize) * Number(stats.bavail)
    return Number.isFinite(bytes)
      ? { freeMB: Math.round(Math.max(0, bytes) / BYTES_PER_MB), volume: root }
      : undefined
  } catch {
    return undefined
  }
}

let swapVolumeFreeSpaceReader: SwapVolumeFreeSpaceReader = statfsSwapVolumeFreeSpace

export function setSwapVolumeFreeSpaceReaderForTest(
  reader: SwapVolumeFreeSpaceReader | null
): void {
  swapVolumeFreeSpaceReader = reader ?? statfsSwapVolumeFreeSpace
}

export function readSwapVolumeFreeSpace(
  platform: NodeJS.Platform = process.platform
): Promise<SwapVolumeFreeSpace | undefined> {
  return swapVolumeFreeSpaceReader(platform)
}

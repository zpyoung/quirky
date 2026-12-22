import { rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'

/** Recursively remove a directory; a missing one is not an error. */
export function removeTreeSync(targetPath: string): void {
  rmSync(targetPath, { recursive: true, force: true })
}

/** Recursively remove a directory; a missing one is not an error. */
export async function removeTree(targetPath: string): Promise<void> {
  await rm(targetPath, { recursive: true, force: true })
}

import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { readRevertFile } from '../native-chat/turn-review/revert/revert-disk-file'
import { locateRevertFile } from '../native-chat/turn-review/revert/revert-path-guard'
import { sha256Of } from './loop-artifact-store'

export const MAX_OUTPUT_FILES = 500
export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

const OutputFileSchema = z
  .object({ path: z.string(), sha256: z.string(), mode: z.number() })
  .strict()

/** What the outputs a loop names held at one moment. `skipped` paths hold something unrecorded. */
export const OutputManifestSchema = z
  .object({
    roots: z.array(z.string()),
    files: z.array(OutputFileSchema),
    skipped: z.array(z.object({ path: z.string(), reason: z.string() }).strict())
  })
  .strict()
export type OutputManifest = z.infer<typeof OutputManifestSchema>

export function manifestDigest(manifest: OutputManifest): string {
  return sha256Of(JSON.stringify(manifest)).slice(0, 32)
}

/** Why the manifest cannot say what `path` held, or null when it can (absence included). */
export function unrecordedReason(manifest: OutputManifest, path: string): string | null {
  return (
    manifest.skipped.find((entry) => path === entry.path || path.startsWith(`${entry.path}/`))
      ?.reason ?? null
  )
}

/**
 * Reads the files under `roots`. Anything that could not be put back exactly is listed in
 * `skipped` instead: links, files over the size limit, and whatever lies past the count or total.
 */
export async function readOutputs(
  workspace: string,
  roots: readonly string[],
  onFile?: (bytes: Buffer) => Promise<unknown>
): Promise<OutputManifest> {
  const manifest: OutputManifest = { roots: [...roots].sort(), files: [], skipped: [] }
  const seen = new Set<string>()
  let total = 0
  let full = false
  const visit = async (path: string, root: string): Promise<void> => {
    if (full || seen.has(path)) {
      return
    }
    seen.add(path)
    const skip = (reason: string): void => {
      manifest.skipped.push({ path, reason })
    }
    const location = await locateRevertFile(workspace, path)
    if (!location) {
      return skip('it is reached through a link')
    }
    let entry: Awaited<ReturnType<typeof lstat>>
    try {
      entry = await lstat(location.absolute)
    } catch (error) {
      return isDefinitiveAbsence(error) ? undefined : skip('it could not be read')
    }
    if (entry.isDirectory()) {
      const names = await readdir(location.absolute).catch(() => null)
      if (!names) {
        return skip('it could not be read')
      }
      for (const name of names.sort()) {
        if (name.toLowerCase() !== '.git') {
          await visit(join(path, name), root)
        }
      }
      return
    }
    if (manifest.files.length >= MAX_OUTPUT_FILES || total + entry.size > MAX_OUTPUT_BYTES) {
      full = true
      manifest.skipped.push({ path: root, reason: 'the outputs together are over the limit' })
      return
    }
    const file = await readRevertFile(location)
    if (file.kind !== 'file') {
      return skip(file.kind === 'too-large' ? 'it is over 5 MB' : 'it is not a regular file')
    }
    total += file.bytes.length
    manifest.files.push({ path, sha256: sha256Of(file.bytes), mode: file.mode })
    await onFile?.(file.bytes)
  }
  for (const root of manifest.roots) {
    if (full) {
      manifest.skipped.push({ path: root, reason: 'the outputs together are over the limit' })
    }
    await visit(root, root)
  }
  return manifest
}

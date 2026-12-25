import { chmod, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { readRevertFile } from '../native-chat/turn-review/revert/revert-disk-file'
import { locateRevertFile } from '../native-chat/turn-review/revert/revert-path-guard'
import { sha256Of, type LoopArtifactStore } from './loop-artifact-store'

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

/** Writes one saved file under `root`; false when its copy is gone or a link leads out of there. */
async function writeOutputFile(
  root: string,
  loopId: string,
  { path, sha256, mode }: OutputManifest['files'][number],
  artifacts: Pick<LoopArtifactStore, 'read'>
): Promise<boolean> {
  const bytes = await artifacts.read(loopId, sha256)
  const target = await locateRevertFile(root, path)
  if (!bytes || !target) {
    return false
  }
  await mkdir(dirname(target.absolute), { recursive: true })
  await writeFile(target.absolute, bytes)
  await chmod(target.absolute, mode)
  return true
}

/** Copies saved outputs into a folder of Quirky's own, and names those that could not be written. */
export async function writeOutputs(
  root: string,
  loopId: string,
  manifest: OutputManifest | null,
  artifacts: Pick<LoopArtifactStore, 'read'>
): Promise<string[]> {
  const missing: string[] = []
  for (const file of manifest?.files ?? []) {
    if (!(await writeOutputFile(root, loopId, file, artifacts))) {
      missing.push(file.path)
    }
  }
  return missing
}

/** Removes what lies at the named outputs of a folder of Quirky's own but was not saved there. */
export async function removeUnsavedOutputs(root: string, manifest: OutputManifest): Promise<void> {
  const saved = new Set(manifest.files.map(({ path }) => path))
  const { files } = await readOutputs(root, manifest.roots)
  for (const { path } of files) {
    const target = saved.has(path) ? null : await locateRevertFile(root, path)
    if (target) {
      await rm(target.absolute, { force: true })
    }
  }
}

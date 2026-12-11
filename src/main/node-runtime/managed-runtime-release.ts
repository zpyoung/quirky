// The installed releases of a runtime Quirky downloads for an agent: `<root>/<version>/` holding the
// pinned members and a receipt written before the folder was renamed into place. Read-only, and
// cheap enough for every launch: a full hash is only ever taken by an install.

import { lstatSync, readFileSync, readdirSync, type Stats } from 'node:fs'
import { lstat, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'

export type ManagedRuntimeMember = { path: string; sha256: string; bytes: number }

export type ManagedRuntimePin = {
  version: string
  url: string
  archiveSha256: string
  /** The decoded archive's size. */
  archiveBytes: number
} & (
  | {
      /** `file`: the download is the single member itself, not a zip. */
      format?: 'zip' | 'file'
      /** Name at the archive's top level, sha256 and size of every executable the release holds. */
      members: readonly ManagedRuntimeMember[]
    }
  | {
      /** Only the archive's hash is published; it vouches for every file, and these must be executable. */
      format: 'tar.gz'
      executables: readonly string[]
    }
)

/** A runtime Quirky installs only when the person asks; a launch reads what is installed. */
export type ManagedRuntime = {
  /** Shown to the person, e.g. "Antigravity". */
  label: string
  /** The folder that holds only this runtime's releases. */
  root(dataDirectory: string): string
  /** This host's pinned release; null where none is published. */
  pin(): ManagedRuntimePin | null
  /** A runtime that follows a published latest release looks it up here; `pin()` answers from it. */
  refreshPin?(signal?: AbortSignal): Promise<void>
  /** Starts the server in `folder` once, without the person's sign-in, and rejects unless it
   *  answers as the pinned release; Install publishes and reuses only a copy that passes. */
  validate?(folder: string, pin: ManagedRuntimePin, signal: AbortSignal): Promise<void>
}

export const RUNTIME_RELEASE_RECEIPT = '.install-complete.json'
const RECEIPT_MAX_BYTES = 8 * 1024
const VERSION_ORDER = new Intl.Collator(undefined, { numeric: true })

const runtimeReleaseReceiptSchema = z.object({
  releaseId: z.string().regex(/^[a-f0-9]{64}$/),
  version: z.string().min(1),
  platform: z.string(),
  arch: z.string(),
  members: z.array(z.object({ path: z.string().min(1), bytes: z.number().int().positive() })).min(1)
})

export type InstalledRuntimeRelease = {
  folder: string
  version: string
  /** The pinned release itself, rather than an older one kept runnable. */
  current: boolean
}

/** What a release folder read proved: whole, definitively not (absent, mismatched or partial), or
 *  unknown because the read itself failed. */
type ReleaseRead = { releaseId: string } | 'broken' | 'unreadable'

export type InstalledRuntimeReleases = {
  /** The release a launch runs: the pinned one when installed whole, else the newest other whole
   *  one; null when none is. Staging, links and anything incomplete never count. */
  release: InstalledRuntimeRelease | null
  /** Release folders that are definitively not whole, e.g. a member deleted or truncated. */
  broken: string[]
  /** Some folder could not be read, so whether it is whole is unknown. */
  unreadable: boolean
}

export function resolveInstalledRuntimeRelease(
  root: string,
  pin: ManagedRuntimePin | null
): InstalledRuntimeReleases {
  let names: string[]
  try {
    names = readdirSync(root)
  } catch (error) {
    return { release: null, broken: [], unreadable: !isDefinitiveAbsence(error) }
  }
  const reads = names
    .filter((name) => !name.startsWith('.'))
    .map((name) => ({ name, read: readRelease(join(root, name), name) }))
  return selectInstalledRelease(root, pin, reads)
}

export async function resolveInstalledRuntimeReleaseAsync(
  root: string,
  pin: ManagedRuntimePin | null
): Promise<InstalledRuntimeReleases> {
  let names: string[]
  try {
    names = await readdir(root)
  } catch (error) {
    return { release: null, broken: [], unreadable: !isDefinitiveAbsence(error) }
  }
  const reads: { name: string; read: ReleaseRead }[] = []
  for (const name of names) {
    if (!name.startsWith('.')) {
      reads.push({ name, read: await readReleaseAsync(join(root, name), name) })
    }
  }
  return selectInstalledRelease(root, pin, reads)
}

function selectInstalledRelease(
  root: string,
  pin: ManagedRuntimePin | null,
  reads: { name: string; read: ReleaseRead }[]
): InstalledRuntimeReleases {
  const releases = reads.flatMap(({ name, read }) =>
    typeof read === 'object' ? [{ name, releaseId: read.releaseId }] : []
  )
  const pinned = releases.find(
    (release) => release.name === pin?.version && release.releaseId === pin.archiveSha256
  )
  const chosen = pinned ?? releases.sort((a, b) => VERSION_ORDER.compare(b.name, a.name))[0]
  return {
    release: chosen
      ? { folder: join(root, chosen.name), version: chosen.name, current: chosen === pinned }
      : null,
    broken: reads.filter(({ read }) => read === 'broken').map(({ name }) => name),
    unreadable: reads.some(({ read }) => read === 'unreadable')
  }
}

/** `command`'s real path when every pinned member sits beside it, as the server expects its
 *  companions; null otherwise, so a lone server file found elsewhere is never started. */
export async function copyBesidePinnedMembers(
  command: string,
  pin: ManagedRuntimePin | null
): Promise<string | null> {
  try {
    const real = await realpath(command)
    const members = pin && 'members' in pin ? pin.members : []
    for (const member of members) {
      if (!runnableFile(await stat(join(dirname(real), basename(member.path))))) {
        return null
      }
    }
    return real
  } catch {
    return null
  }
}

/** Written into a verified release before it is renamed into place: the release is whole once the
 *  rename lands, so a folder with this receipt was never published partly. */
export async function writeRuntimeReleaseReceipt(
  folder: string,
  pin: ManagedRuntimePin
): Promise<void> {
  const receipt: z.infer<typeof runtimeReleaseReceiptSchema> = {
    releaseId: pin.archiveSha256,
    version: pin.version,
    platform: process.platform,
    arch: process.arch,
    members: await receiptMembers(folder, pin)
  }
  await writeFile(join(folder, RUNTIME_RELEASE_RECEIPT), JSON.stringify(receipt), { flag: 'wx' })
}

// An archive without published member hashes records the sizes its executables extracted to.
async function receiptMembers(
  folder: string,
  pin: ManagedRuntimePin
): Promise<{ path: string; bytes: number }[]> {
  if ('members' in pin) {
    return pin.members.map(({ path, bytes }) => ({ path, bytes }))
  }
  return Promise.all(
    pin.executables.map(async (path) => ({
      path,
      bytes: (await lstat(join(folder, ...path.split('/')))).size
    }))
  )
}

/** Removes everything under `root` but the releases named in `keep` and the `spare` newest other
 *  releases, which live terminals may still run from. Safe only when the caller is the only
 *  writer. Answers the entries it could not remove. */
export async function reclaimRuntimeReleases(
  root: string,
  keep: readonly string[],
  spare = 0
): Promise<string[]> {
  const names = await readdir(root).catch((error: NodeJS.ErrnoException) =>
    error.code === 'ENOENT' ? [] : Promise.reject(error)
  )
  const others = await Promise.all(
    names
      .filter((name) => !keep.includes(name) && !name.startsWith('.'))
      .map(async (name) => ({
        name,
        modified: (await lstat(join(root, name)).catch(() => null))?.mtimeMs ?? 0
      }))
  )
  const spared = new Set(
    others
      .sort((a, b) => b.modified - a.modified || b.name.localeCompare(a.name))
      .slice(0, spare)
      .map(({ name }) => name)
  )
  const stale = names.filter((name) => !keep.includes(name) && !spared.has(name))
  const results = await Promise.allSettled(
    stale.map((name) => rm(join(root, name), { recursive: true, force: true }))
  )
  return stale.filter((_, index) => results[index]?.status === 'rejected')
}

function readRelease(folder: string, version: string): ReleaseRead {
  try {
    const receiptPath = join(folder, RUNTIME_RELEASE_RECEIPT)
    const stat = lstatSync(receiptPath)
    if (!lstatSync(folder).isDirectory() || !stat.isFile() || stat.size > RECEIPT_MAX_BYTES) {
      return 'broken'
    }
    const receipt = parseReleaseReceipt(readFileSync(receiptPath, 'utf8'), version)
    if (!receipt) {
      return 'broken'
    }
    const whole = receipt.members.every((member) => {
      const path = releaseMemberPath(folder, member.path)
      if (!path) {
        return false
      }
      const file = lstatSync(path)
      return file.size === member.bytes && runnableFile(file)
    })
    return whole ? { releaseId: receipt.releaseId } : 'broken'
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'broken' : 'unreadable'
  }
}

async function readReleaseAsync(folder: string, version: string): Promise<ReleaseRead> {
  try {
    const receiptPath = join(folder, RUNTIME_RELEASE_RECEIPT)
    const receiptStat = await lstat(receiptPath)
    if (
      !(await lstat(folder)).isDirectory() ||
      !receiptStat.isFile() ||
      receiptStat.size > RECEIPT_MAX_BYTES
    ) {
      return 'broken'
    }
    const receipt = parseReleaseReceipt(await readFile(receiptPath, 'utf8'), version)
    if (!receipt) {
      return 'broken'
    }
    for (const member of receipt.members) {
      const path = releaseMemberPath(folder, member.path)
      if (!path) {
        return 'broken'
      }
      const file = await lstat(path)
      if (file.size !== member.bytes || !runnableFile(file)) {
        return 'broken'
      }
    }
    return { releaseId: receipt.releaseId }
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'broken' : 'unreadable'
  }
}

function parseReleaseReceipt(
  text: string,
  version: string
): z.infer<typeof runtimeReleaseReceiptSchema> | null {
  const receipt = runtimeReleaseReceiptSchema.safeParse(parseJson(text))
  return receipt.success &&
    receipt.data.version === version &&
    receipt.data.platform === process.platform &&
    receipt.data.arch === process.arch
    ? receipt.data
    : null
}

function releaseMemberPath(folder: string, path: string): string | null {
  const segments = path.split('/')
  return segments.some((segment) => !segment || segment === '.' || segment === '..')
    ? null
    : join(folder, ...segments)
}

function runnableFile(file: Stats): boolean {
  return file.isFile() && (process.platform === 'win32' || (file.mode & 0o111) !== 0)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

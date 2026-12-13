// Puts one pinned release of a managed runtime on disk: reuses a whole copy, else downloads, unpacks,
// verifies and starts it in a staging folder, then publishes it by rename. The caller owns the
// lifecycle (one install at a time, cancel, status); `commit` marks the point a cancel can't undo.

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, lstat, mkdir, rename, rm, statfs } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { ManagedRuntimeOperation } from '../../shared/managed-runtime-install'
import { getMainHttpClient, type MainHttpClient } from '../network/http-client'
import {
  resolveInstalledRuntimeRelease,
  RUNTIME_RELEASE_RECEIPT,
  writeRuntimeReleaseReceipt,
  type ManagedRuntime,
  type ManagedRuntimeMember,
  type ManagedRuntimePin
} from './managed-runtime-release'
import { ManagedRuntimeVersionCheckError } from './managed-runtime-version-check'
import { verifyFileSha256 } from './pinned-runtime-materializer'
import { extractPinnedZipMembers } from './pinned-zip-members'
import {
  downloadFailureMessage,
  downloadVerifiedArchive,
  extractRuntimeArchive,
  RUNTIME_ARCHIVE_RETRY_DELAYS_MS
} from './runtime-archive-download'

const FREE_SPACE_MARGIN_BYTES = 256 * 1024 * 1024
const PROGRESS_INTERVAL_MS = 250
// Unpacked files aren't listed up front; packages unpack to about three times their download.
const TAR_UNPACKED_RATIO = 3
const TAR_EXTRACT_TIMEOUT_MS = 10 * 60_000

/** A validation refusal whose message already tells the person why nothing was installed. */
export class ManagedRuntimeValidationRefusal extends Error {}

export type RuntimeReleaseInstall = {
  /** Names the agent in log lines. */
  agent: string
  runtime: Pick<ManagedRuntime, 'label' | 'validate'>
  /** The folder that holds only this runtime's releases. */
  root: string
  pin: ManagedRuntimePin
  fetcher?: MainHttpClient['fetch']
  signal: AbortSignal
  publish: (patch: Partial<ManagedRuntimeOperation>) => void
  /** Called right after the release is in place, before any cleanup that may still fail. */
  commit: () => void
}

export async function installRuntimeRelease(input: RuntimeReleaseInstall): Promise<void> {
  const { agent, root, pin, signal, publish } = input
  const { label } = input.runtime
  const folder = join(root, pin.version)
  await mkdir(root, { recursive: true })
  if (existsSync(folder)) {
    const receiptCurrent = (): boolean =>
      resolveInstalledRuntimeRelease(root, pin).release?.current === true
    publish({ phase: 'verifying' })
    // Without member hashes, only a receipt for this exact archive proves a copy whole.
    const whole =
      'members' in pin
        ? await verifyMembers(folder, pin, label, signal).then(
            () => true,
            (error: unknown) => {
              signal.throwIfAborted()
              console.warn(`[managed-runtime] ${agent} copy is damaged; repairing:`, error)
              return false
            }
          )
        : receiptCurrent()
    if (whole) {
      await validate(input, folder)
      signal.throwIfAborted()
      if (!receiptCurrent()) {
        // Whole members without a valid receipt read as damaged; rewriting it ends that loop.
        await rm(join(folder, RUNTIME_RELEASE_RECEIPT), { force: true })
        await writeRuntimeReleaseReceipt(folder, pin)
      }
      input.commit()
      return
    }
    publish({ phase: 'downloading' })
  }
  // Bookkeeping only: a host that can't report free space still installs.
  const space = await statfs(root).catch((error: unknown) => {
    console.warn(`[managed-runtime] ${agent} free space unknown; not checked:`, error)
  })
  // A single-file release is renamed into place, so it never needs room for two copies.
  const needed =
    pin.format === 'tar.gz'
      ? pin.archiveBytes * (1 + TAR_UNPACKED_RATIO)
      : pin.format === 'file'
        ? pin.archiveBytes
        : pin.members.reduce((sum, m) => sum + m.bytes, pin.archiveBytes)
  if (space && space.bavail * space.bsize < needed + FREE_SPACE_MARGIN_BYTES) {
    const megabytes = Math.ceil((needed + FREE_SPACE_MARGIN_BYTES) / 1024 ** 2)
    throw new Error(`${label} needs ${megabytes} MB of free disk space to install.`)
  }
  const staging = join(root, `.download-${process.pid}-${randomUUID()}`)
  const release = join(staging, 'release')
  try {
    await mkdir(release, { recursive: true })
    const archive = join(staging, basename(new URL(pin.url).pathname))
    let shownAt = 0
    await downloadVerifiedArchive(
      {
        label,
        url: pin.url,
        archiveSha256: pin.archiveSha256,
        maxArchiveBytes: pin.archiveBytes
      },
      archive,
      input.fetcher ?? getMainHttpClient().fetch,
      signal,
      RUNTIME_ARCHIVE_RETRY_DELAYS_MS,
      (bytes) => {
        if (Date.now() - shownAt >= PROGRESS_INTERVAL_MS) {
          shownAt = Date.now()
          publish({ downloadedBytes: bytes })
        }
      }
    ).catch((error: unknown) => {
      if (signal.aborted) {
        throw error
      }
      console.warn(`[managed-runtime] ${agent} download failed:`, error)
      throw new Error(downloadFailureMessage(label, error), { cause: error })
    })
    publish({ phase: 'extracting', downloadedBytes: pin.archiveBytes })
    await (pin.format === 'tar.gz'
      ? extractWholeTarGz(archive, release, label, signal)
      : pin.format === 'file'
        ? rename(archive, join(release, onlyMember(pin.members).path))
        : extractPinnedZipMembers(archive, release, pin.members, label, signal))
    publish({ phase: 'verifying' })
    await verifyMembers(release, pin, label, signal)
    await validate(input, release)
    await writeRuntimeReleaseReceipt(release, pin)
    signal.throwIfAborted()
    // A damaged copy moves into staging, which is deleted below or reclaimed on the next start.
    if (existsSync(folder)) {
      await rename(folder, join(staging, 'damaged'))
    }
    await rename(release, folder)
    input.commit()
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

function onlyMember(members: readonly ManagedRuntimeMember[]): ManagedRuntimeMember {
  const [member, ...rest] = members
  if (!member || rest.length > 0 || member.path.includes('/')) {
    throw new Error(
      `A single-file release needs exactly one top-level member, not ${members.length}.`
    )
  }
  return member
}

async function extractWholeTarGz(
  archive: string,
  release: string,
  label: string,
  signal: AbortSignal
): Promise<void> {
  const result = await extractRuntimeArchive(
    { label },
    archive,
    release,
    signal,
    TAR_EXTRACT_TIMEOUT_MS
  )
  signal.throwIfAborted()
  if (result.code !== 0 || result.timedOut) {
    const detail = (result.stderr || result.stdout).trim()
    throw new Error(`Couldn't unpack the ${label} download.${detail ? ` ${detail}` : ''}`)
  }
  // The archive is no longer needed once unpacked; free its space before checking.
  await rm(archive, { force: true })
}

/** The sentence a failed install shows; `deadline` is the install's overall time limit. */
export function installFailureText(label: string, error: unknown, deadline: AbortSignal): string {
  const message = error instanceof Error ? error.message : String(error)
  if (deadline.aborted) {
    return `Installing ${label} took longer than 45 minutes. Try again.`
  }
  if (error instanceof Error && error.cause instanceof ManagedRuntimeVersionCheckError) {
    return `${label} couldn't start on this host, so this release wasn't installed. ${error.cause.message}`
  }
  return isChecksumMismatch(error)
    ? `The ${label} download did not match the SHA-256 its publisher listed for this release, so nothing was installed.`
    : message
}

function isChecksumMismatch(error: unknown): boolean {
  return error instanceof Error && /checksum mismatch/.test(error.message)
}

async function validate(input: RuntimeReleaseInstall, folder: string): Promise<void> {
  const { runtime, pin, signal } = input
  await runtime.validate?.(folder, pin, signal).catch((error: unknown) => {
    signal.throwIfAborted()
    if (error instanceof ManagedRuntimeValidationRefusal) {
      throw error
    }
    console.warn(`[managed-runtime] ${input.agent} did not start from ${folder}:`, error)
    throw new Error(
      `${runtime.label} couldn't start on this host, so it wasn't installed. This host may not support it.`,
      { cause: error }
    )
  })
}

async function verifyMembers(
  root: string,
  pin: ManagedRuntimePin,
  label: string,
  signal: AbortSignal
): Promise<void> {
  if (!('members' in pin)) {
    for (const executable of pin.executables) {
      const path = join(root, ...executable.split('/'))
      const file = await lstat(path).catch(() => null)
      if (!file?.isFile()) {
        throw new Error(`The ${label} download is missing ${executable}.`)
      }
      await chmod(path, 0o755)
    }
    return
  }
  for (const member of pin.members) {
    const path = join(root, ...member.path.split('/'))
    await verifyFileSha256(path, member.sha256, `${label} ${member.path}`, signal)
    if (process.platform !== 'win32') {
      await chmod(path, 0o755)
    }
  }
}

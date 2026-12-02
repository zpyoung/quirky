import { constants as fsConstants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  stat,
  writeFile,
  type FileHandle
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import type { IFilesystemProvider } from '../providers/filesystem-provider-contract'
import { gitExecFileAsync } from '../git/runner'
import { workstreamError } from './workstream-escalation-port'
import { fileErrorCode } from './workstream-folder'

export const MAX_WORKSTREAM_ATTACHMENT_BYTES = 10 * 1024 * 1024
const ATTACHMENT_OPEN_FLAGS =
  fsConstants.O_CREAT | fsConstants.O_WRONLY | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW
const ATTACHMENT_ESCAPE_MESSAGE = 'The workspace directory for attachments is not a plain folder.'
const ATTACHMENT_EXCLUDE_LINE = '/.quirky/workstream/'

/** Where a worker's copy lands: a workspace on the worker's host, written through that host's filesystem. */
export type AttachFileDestination = {
  workspaceRoot: string
  writeFileBase64(filePath: string, contentBase64: string): Promise<void>
  /** Keeps `.quirky/workstream/` out of the checkout's status; a workspace with no git skips it. */
  excludeFromGit(line: string): Promise<void>
}

function isInside(folder: string, candidate: string): boolean {
  const path = relative(folder, candidate)
  return path !== '' && !path.startsWith('..') && !isAbsolute(path)
}

async function resolveSource(folderPath: string, requested: string): Promise<string> {
  const lexical = resolve(folderPath, requested)
  if (!isInside(folderPath, lexical)) {
    throw workstreamError(
      'attachment_outside_workstream',
      'Only files inside the workstream folder can be attached.'
    )
  }
  let real: string
  try {
    real = await realpath(lexical)
  } catch {
    throw workstreamError('attachment_source_missing', `No file at ${requested}.`)
  }
  if (!isInside(await realpath(folderPath), real)) {
    throw workstreamError(
      'attachment_outside_workstream',
      'Only files inside the workstream folder can be attached.'
    )
  }
  return real
}

/**
 * Copies one file from the workstream folder to `<workspace root>/.quirky/workstream/<basename>`,
 * overwriting a copy already there, and returns the destination path.
 */
export async function copyFileIntoWorkspace(args: {
  folderPath: string
  path: string
  destination: AttachFileDestination
}): Promise<{ destinationPath: string }> {
  const source = await resolveSource(args.folderPath, args.path)
  const info = await stat(source)
  if (!info.isFile()) {
    throw workstreamError('attachment_source_missing', `${args.path} is not a file.`)
  }
  if (info.size > MAX_WORKSTREAM_ATTACHMENT_BYTES) {
    throw workstreamError(
      'attachment_too_large',
      `${args.path} is larger than ${MAX_WORKSTREAM_ATTACHMENT_BYTES / (1024 * 1024)} MB.`
    )
  }
  const content = await readFile(source)
  const destinationPath = posix.join(
    args.destination.workspaceRoot,
    '.quirky',
    'workstream',
    basename(source)
  )
  await args.destination.writeFileBase64(destinationPath, content.toString('base64'))
  await args.destination.excludeFromGit(ATTACHMENT_EXCLUDE_LINE)
  return { destinationPath }
}

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function excludeLocally(workspaceRoot: string, line: string): Promise<void> {
  let reported: string
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', '--git-path', 'info/exclude'], {
      cwd: workspaceRoot
    })
    reported = stdout.trim()
  } catch {
    return
  }
  if (!reported) {
    return
  }
  const excludePath = isAbsolute(reported) ? reported : join(workspaceRoot, reported)
  const updated = withExcludeLine(await readIfPresent(excludePath), line)
  if (updated === null) {
    return
  }
  await mkdir(dirname(excludePath), { recursive: true })
  await writeFile(excludePath, updated)
}

/** The exclude file's new text, or null when it already lists the line. */
function withExcludeLine(existing: string | null, line: string): string | null {
  if (existing?.split(/\r?\n/).includes(line)) {
    return null
  }
  const prefix = existing === null || existing === '' || existing.endsWith('\n') ? '' : '\n'
  return `${existing ?? ''}${prefix}${line}\n`
}

type ExcludeFilesystem = Pick<IFilesystemProvider, 'readFile' | 'writeFile' | 'stat' | 'createDir'>

async function readTextIfPresent(fs: ExcludeFilesystem, path: string): Promise<string | null> {
  try {
    await fs.stat(path)
  } catch {
    return null
  }
  return (await fs.readFile(path)).content
}

/** Where a checkout's private exclude file lives, found without git; null when it is not a checkout. */
async function findInfoExcludePath(
  fs: ExcludeFilesystem,
  workspaceRoot: string
): Promise<string | null> {
  const dotGit = posix.join(workspaceRoot, '.git')
  const info = await fs.stat(dotGit).catch(() => null)
  if (!info) {
    return null
  }
  if (info.type === 'directory') {
    return posix.join(dotGit, 'info', 'exclude')
  }
  const pointer = /^gitdir:\s*(.+)$/m.exec((await fs.readFile(dotGit)).content)
  if (!pointer) {
    return null
  }
  const gitDir = posix.resolve(workspaceRoot, pointer[1].trim())
  // a linked worktree reads info/exclude from the common directory, not its own
  const commonDir = await readTextIfPresent(fs, posix.join(gitDir, 'commondir'))
  const root = commonDir?.trim() ? posix.resolve(gitDir, commonDir.trim()) : gitDir
  return posix.join(root, 'info', 'exclude')
}

async function excludeThroughProvider(
  fs: ExcludeFilesystem,
  workspaceRoot: string,
  line: string
): Promise<void> {
  try {
    const excludePath = await findInfoExcludePath(fs, workspaceRoot)
    if (!excludePath) {
      return
    }
    const updated = withExcludeLine(await readTextIfPresent(fs, excludePath), line)
    if (updated === null) {
      return
    }
    await fs.createDir(posix.dirname(excludePath))
    await fs.writeFile(excludePath, updated)
  } catch (error) {
    console.warn(
      '[workstreams] could not exclude attachments from git status',
      workspaceRoot,
      error
    )
  }
}

function attachmentEscape(): Error {
  return workstreamError('attachment_outside_workstream', ATTACHMENT_ESCAPE_MESSAGE)
}

function segmentsBelow(root: string, directory: string): string[] {
  const path = relative(root, directory)
  if (path === '') {
    return []
  }
  if (!isInside(root, directory)) {
    throw attachmentEscape()
  }
  return path.split(sep)
}

/** Creates each directory under the root in turn, refusing any that is a symlink or resolves outside it. */
async function ensurePlainDirectoryChain(workspaceRoot: string, directory: string): Promise<void> {
  const realRoot = await realpath(workspaceRoot)
  let current = workspaceRoot
  for (const segment of segmentsBelow(workspaceRoot, directory)) {
    current = join(current, segment)
    let info = await lstat(current).catch((error: unknown) => {
      if (fileErrorCode(error) === 'ENOENT') {
        return null
      }
      throw error
    })
    if (info === null) {
      await mkdir(current).catch((error: unknown) => {
        if (fileErrorCode(error) !== 'EEXIST') {
          throw error
        }
      })
      info = await lstat(current)
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw attachmentEscape()
    }
  }
  if (current !== workspaceRoot && !isInside(realRoot, await realpath(current))) {
    throw attachmentEscape()
  }
}

async function writeWithoutFollowingLinks(filePath: string, content: Buffer): Promise<void> {
  let handle: FileHandle
  try {
    handle = await open(filePath, ATTACHMENT_OPEN_FLAGS, 0o644)
  } catch (error) {
    if (fileErrorCode(error) === 'ELOOP') {
      throw attachmentEscape()
    }
    throw error
  }
  try {
    await handle.writeFile(content)
  } finally {
    await handle.close()
  }
}

/** A workspace on this machine. */
export function createLocalAttachDestination(workspaceRoot: string): AttachFileDestination {
  return {
    workspaceRoot,
    async writeFileBase64(filePath, contentBase64) {
      await ensurePlainDirectoryChain(workspaceRoot, dirname(filePath))
      await writeWithoutFollowingLinks(filePath, Buffer.from(contentBase64, 'base64'))
    },
    excludeFromGit: (line) => excludeLocally(workspaceRoot, line)
  }
}

/**
 * A workspace reached through a filesystem provider, as an SSH target is. The provider writes by
 * path, so the symlink checks run just before the write and a swap in between is not caught.
 */
export function createProviderAttachDestination(
  workspaceRoot: string,
  provider: Pick<
    IFilesystemProvider,
    'createDir' | 'writeFileBase64' | 'realpath' | 'lstat' | 'readFile' | 'writeFile' | 'stat'
  >
): AttachFileDestination {
  async function refuseSymlink(path: string): Promise<void> {
    const info = await provider.lstat?.(path).catch(() => null)
    if (info?.type === 'symlink') {
      throw attachmentEscape()
    }
  }
  return {
    workspaceRoot,
    async writeFileBase64(filePath, contentBase64) {
      const directory = posix.dirname(filePath)
      await provider.createDir(directory)
      let current = workspaceRoot
      for (const segment of posix.relative(workspaceRoot, directory).split('/').filter(Boolean)) {
        current = posix.join(current, segment)
        await refuseSymlink(current)
      }
      const realRoot = await provider.realpath(workspaceRoot)
      const realDirectory = await provider.realpath(directory)
      if (realDirectory !== realRoot && !realDirectory.startsWith(`${realRoot}/`)) {
        throw attachmentEscape()
      }
      await refuseSymlink(filePath)
      await provider.writeFileBase64(filePath, contentBase64)
    },
    excludeFromGit: (line) => excludeThroughProvider(provider, workspaceRoot, line)
  }
}

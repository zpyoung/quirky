import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from 'node:path'
import type { IFilesystemProvider } from '../providers/filesystem-provider-contract'
import { gitExecFileAsync } from '../git/runner'
import { workstreamError } from './workstream-escalation-port'
import { fileErrorCode } from './workstream-folder'

export const MAX_WORKSTREAM_ATTACHMENT_BYTES = 10 * 1024 * 1024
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
  const existing = await readIfPresent(excludePath)
  if (existing?.split(/\r?\n/).includes(line)) {
    return
  }
  const prefix = existing === null || existing === '' || existing.endsWith('\n') ? '' : '\n'
  await mkdir(dirname(excludePath), { recursive: true })
  await writeFile(excludePath, `${existing ?? ''}${prefix}${line}\n`)
}

/** A workspace on this machine. */
export function createLocalAttachDestination(workspaceRoot: string): AttachFileDestination {
  return {
    workspaceRoot,
    async writeFileBase64(filePath, contentBase64) {
      await mkdir(dirname(filePath), { recursive: true })
      await writeFile(filePath, Buffer.from(contentBase64, 'base64'))
    },
    excludeFromGit: (line) => excludeLocally(workspaceRoot, line)
  }
}

/** A workspace reached through a filesystem provider, as an SSH target is. */
export function createProviderAttachDestination(
  workspaceRoot: string,
  provider: Pick<IFilesystemProvider, 'createDir' | 'writeFileBase64'>
): AttachFileDestination {
  return {
    workspaceRoot,
    async writeFileBase64(filePath, contentBase64) {
      await provider.createDir(posix.dirname(filePath))
      await provider.writeFileBase64(filePath, contentBase64)
    },
    // the provider has no git runner, so the copy may show in that checkout's status
    excludeFromGit: () => Promise.resolve()
  }
}

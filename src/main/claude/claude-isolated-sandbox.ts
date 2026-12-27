import type { Settings } from '@anthropic-ai/claude-agent-sdk'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/cross-platform-path'
import { findTransport, getRuntimeMetadataPath } from '../../shared/runtime-bootstrap'
import { readRepoLocation } from '../git/worktree-list-reader'
import { listWorktreeGraph } from '../git/worktree-listing'
import { readRuntimeMetadata } from '../runtime/runtime-metadata'

type Sandbox = NonNullable<Settings['sandbox']>

/** What a program found on PATH needs of the home folder: its own folder and its libraries, never a
 *  whole tool folder, which can hold keys. */
function toolFolders(pathVariable: string, home: string): string[] {
  return pathVariable
    .split(delimiter)
    .filter((folder) => isAbsolute(folder) && isPathInsideOrEqual(home, folder))
    .flatMap((folder) =>
      basename(folder) === 'bin'
        ? [
            folder,
            ...['lib', 'libexec'].map((name) => join(dirname(folder), name)).filter(existsSync)
          ]
        : [folder]
    )
}

async function resolved(paths: readonly string[]): Promise<string[]> {
  const real = await Promise.all(paths.map((path) => realpath(path).catch(() => path)))
  return [...new Set([...paths, ...real])]
}

/** Git keeps a worktree's commits in the main repository, so the agent must be able to write there. */
async function gitAccess(workspace: string) {
  const location = await readRepoLocation(workspace, workspace)
  if (!location) {
    return { read: [], write: [], denyWrite: [], otherWorktrees: [] }
  }
  const { commonDir, gitDir } = location
  const worktrees = await listWorktreeGraph(workspace)
  return {
    read: [commonDir, gitDir],
    write: [gitDir, ...['objects', 'refs', 'logs'].map((name) => join(commonDir, name))],
    denyWrite: [join(commonDir, 'hooks'), join(commonDir, 'config')],
    otherWorktrees: worktrees
      .map(({ path }) => path)
      .filter((path) => !isPathInsideOrEqual(workspace, path))
  }
}

/** What the socket for `quirky` commands needs; the agent hands its stage over through it. */
function quirkyAccess(dataDirectory: string) {
  const metadata = readRuntimeMetadata(dataDirectory)
  const socket = metadata && findTransport(metadata, 'unix')?.endpoint
  return {
    // The app itself is what runs its own command.
    read: [
      getRuntimeMetadataPath(dataDirectory),
      join(dataDirectory, 'cli'),
      dirname(dirname(process.execPath)),
      ...(socket ? [socket] : [])
    ],
    sockets: socket ? [socket] : []
  }
}

/**
 * Whether a restricted workspace cannot be trusted to hold its Git writes: its folder cannot
 * be canonicalized, it has Git data at its root that cannot be read, or the repository it sits
 * in keeps its top level or Git data outside the folder. No Git at the root is the only pass
 * besides a repository wholly inside the folder.
 */
export async function workspaceGitUnsafe(workspace: string) {
  let root: string
  try {
    root = await realpath(workspace)
  } catch {
    return true
  }
  const hasGitAtRoot = existsSync(join(root, '.git'))
  const location = await readRepoLocation(root, root)
  if (location === undefined) {
    return hasGitAtRoot
  }
  return (
    !isPathInsideOrEqual(root, location.topLevel) ||
    !isPathInsideOrEqual(root, location.commonDir) ||
    !isPathInsideOrEqual(root, location.gitDir)
  )
}

/** Holds the agent's shell commands to its workspace. */
export async function claudeIsolatedSandbox(input: {
  workspace: string
  ownFolder: string
  dataDirectory: string
  pathVariable: string
  isRestricted?: boolean
}): Promise<Sandbox> {
  const { workspace, ownFolder, dataDirectory, pathVariable, isRestricted } = input
  const home = homedir()
  const git = await gitAccess(workspace)
  // A restricted chat has no delivery route: no socket, and no reading the app or its CLI folder.
  const quirky = isRestricted ? { read: [], sockets: [] } : quirkyAccess(dataDirectory)
  const gitWrites = isRestricted
    ? git.write.filter((path) => isPathInsideOrEqual(workspace, path))
    : git.write
  // A restricted chat reopens nothing beside its copy: no Git data and no tools from the
  // person's home folder become readable again through the sandbox.
  const gitReads = isRestricted
    ? git.read.filter((path) => isPathInsideOrEqual(workspace, path))
    : git.read
  const readableTools = isRestricted ? [] : toolFolders(pathVariable, home)
  const workspaceParent = dirname(workspace)
  const isOpen = (path: string) =>
    ![home, dataDirectory].some((folder) => isPathInsideOrEqual(path, folder))
  const isHidden = (path: string) =>
    [home, dataDirectory].some((folder) => isPathInsideOrEqual(folder, path))
  return {
    enabled: true,
    // Without this, commands run outside the sandbox when it can't start.
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    // The default would let shell commands run without asking, which is the person's choice.
    autoAllowBashIfSandboxed: false,
    filesystem: {
      denyRead: await resolved([
        home,
        dataDirectory,
        // A restricted chat's siblings sit beside it; the copy itself is re-allowed below.
        ...(isRestricted && workspaceParent !== '/' ? [workspaceParent] : []),
        ...git.otherWorktrees.filter((path) => !isHidden(path))
      ]),
      allowRead: await resolved([
        workspace,
        ownFolder,
        // A folder that holds the home folder would open all of it again.
        ...[...gitReads, ...readableTools, ...quirky.read].filter(isOpen)
      ]),
      allowWrite: await resolved([workspace, ownFolder, ...gitWrites]),
      denyWrite: await resolved([
        ...git.denyWrite,
        // Claude reads these again while it runs, and their hooks run outside the sandbox.
        ...['settings.json', 'settings.local.json'].map((name) => join(workspace, '.claude', name))
      ])
    },
    network: { allowedDomains: [], strictAllowlist: true, allowUnixSockets: quirky.sockets }
  }
}

import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { getRepoExecutionHostId, parseExecutionHostId } from '../../shared/execution-host'
import { isFolderRepo } from '../../shared/repo-kind'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { operationKey } from './plugin-operation-file'
import { pluginFolderRoot } from './plugin-session-workspaces'
import type { WorkspacesPort } from './plugin-workspaces'
import { pluginWorktreeDiscard } from './plugin-worktree-discard'
import { pluginWorktreeRecords } from './plugin-worktree-records'
import type {
  WorkspaceCreateWorktreeParams,
  WorkspaceCreateWorktreeResult
} from '../../shared/plugins/workspace-operations'

const MAX_COPY_BYTES = 10 * 1024 * 1024

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

async function resolveSafePath(root: string, relativePath: string): Promise<string> {
  const canonicalRoot = await realpath(root)
  const target = resolve(canonicalRoot, relativePath)
  if (target !== canonicalRoot && !target.startsWith(`${canonicalRoot}${sep}`)) {
    throw new Error('scope_denied')
  }
  return target
}

async function runGit(
  cwd: string,
  args: string[]
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const res = await runProcess({
    program: 'git',
    args,
    cwd,
    env: process.env,
    timeoutMs: 30_000
  })
  return { ok: res.code === 0, stdout: res.stdout.trim(), stderr: res.stderr.trim() }
}

/**
 * Host-owned generic workspaces@1 implementation backed by Quirky's store, runtime, and git CLI.
 * Owned plugin folders live under `<profileDirectory>/plugin-workspaces/<pluginKey>/`.
 */
export function workspacesOwner(
  store: Store,
  runtime: QuirkyRuntimeService,
  profileDirectory: string
): WorkspacesPort {
  const ownedFolders = new Map<string, string>()
  const records = pluginWorktreeRecords(profileDirectory)
  const { worktrees, origins } = records
  const creating = new Map<string, Promise<WorkspaceCreateWorktreeResult>>()

  const folderRoot = (pluginKey: string) => pluginFolderRoot(profileDirectory, pluginKey)

  const resolveWorkspacePath = async (
    pluginKey: string,
    workspaceId: string
  ): Promise<string | null> => {
    const owned = ownedFolders.get(workspaceId)
    if (owned) {
      return owned
    }
    const rawFolderId = workspaceId.startsWith('folder:')
      ? workspaceId.slice('folder:'.length)
      : workspaceId
    const folder = store.getFolderWorkspaces().find((f) => f.id === rawFolderId)
    if (folder) {
      return folder.folderPath
    }
    const rawWorktreeId = workspaceId.startsWith('worktree:')
      ? workspaceId.slice('worktree:'.length)
      : workspaceId
    try {
      const scope = await runtime.showTerminalWorkspaceLaunchScope(`id:${rawWorktreeId}`)
      if (scope.path) {
        return scope.path
      }
    } catch {
      // Not a managed worktree id; fall through to plugin-owned folder lookup.
    }
    const candidatePrefix = `${pluginKey}:folder:`
    if (workspaceId.startsWith(candidatePrefix)) {
      const slug = workspaceId.slice(candidatePrefix.length)
      const path = join(folderRoot(pluginKey), slug)
      if (existsSync(path)) {
        ownedFolders.set(workspaceId, path)
        return path
      }
    }
    return null
  }

  const createWorktreeOnce = async (
    key: string,
    params: WorkspaceCreateWorktreeParams,
    bare: boolean
  ): Promise<WorkspaceCreateWorktreeResult> => {
    const answer = (created: {
      workspaceId: string
      path: string
    }): WorkspaceCreateWorktreeResult => ({
      status: 'created',
      workspaceId: created.workspaceId,
      hostId: params.hostId ?? 'local',
      branch: params.branch,
      path: created.path
    })
    const recorded = await worktrees.get(key)
    const origin = await origins.get(key)
    if (
      recorded &&
      (recorded.repoId !== params.repoId ||
        recorded.branch !== params.branch ||
        (origin?.bare ?? false) !== bare)
    ) {
      return {
        status: 'refused',
        code: 'creation_failed',
        reason: 'This operation id was already used for another worktree.'
      }
    }
    if (recorded?.created) {
      return answer(recorded.created)
    }
    const repo = runtime.listRepos().find((r) => r.id === params.repoId)
    if (!repo) {
      return {
        status: 'refused',
        code: 'repo_not_found',
        reason: `Repository ${params.repoId} was not found on this host.`
      }
    }
    if (parseExecutionHostId(getRepoExecutionHostId(repo))?.kind !== 'local') {
      return {
        status: 'refused',
        code: 'peer_offline',
        reason: `${repo.displayName} is on another host, so worktrees cannot be created for it here.`
      }
    }
    if (bare && isFolderRepo(repo)) {
      return {
        status: 'refused',
        code: 'creation_failed',
        reason: `${repo.displayName} is a folder, so it has no Git worktrees.`
      }
    }
    const intent = { repoId: params.repoId, branch: params.branch }
    const recordCreated = async (created: { workspaceId: string; path: string }) => {
      await worktrees.set(key, { ...intent, created })
      return answer(created)
    }
    if (recorded) {
      // The first attempt may have finished without being able to say so.
      const existing = (await runtime.listPluginWorkspaceIdentities()).find(
        (tree) =>
          tree.repoId === repo.id && tree.branch?.replace(/^refs\/heads\//, '') === params.branch
      )
      // One the person made on this branch meanwhile is not bare, nor this plugin's to discard.
      const isOurs =
        existing && store.getWorktreeMeta(existing.id)?.instanceId === origin?.instanceId
      if (existing && (isOurs || !bare)) {
        return await recordCreated({
          workspaceId: existing.id,
          path: existing.id.slice(existing.id.indexOf('::') + 2)
        })
      }
    }
    const existingRef = await runGit(repo.path, [
      'show-ref',
      '--verify',
      `refs/heads/${params.branch}`
    ])
    if (existingRef.ok) {
      return {
        status: 'refused',
        code: 'branch_exists',
        reason: `Branch ${params.branch} already exists in ${repo.displayName}.`
      }
    }
    const instanceId = randomUUID()
    await origins.set(key, { bare, instanceId })
    await worktrees.set(key, intent)
    try {
      const result = await runtime.createManagedWorktree({
        repoSelector: `id:${repo.id}`,
        name: params.branch,
        branchNameOverride: params.branch,
        baseBranch: params.baseRef,
        instanceId,
        ...(bare ? { bare } : {})
      })
      return await recordCreated({ workspaceId: result.worktree.id, path: result.worktree.path })
    } catch (error) {
      await worktrees.delete(key)
      return {
        status: 'refused',
        code: 'creation_failed',
        reason: error instanceof Error ? error.message : String(error)
      }
    }
  }

  const createWorktree = (
    pluginKey: string,
    params: WorkspaceCreateWorktreeParams,
    bare: boolean
  ): Promise<WorkspaceCreateWorktreeResult> => {
    const key = operationKey(pluginKey, params.projectKey, params.operationId)
    const active = creating.get(key)
    if (active) {
      return active
    }
    const promise = createWorktreeOnce(key, params, bare).finally(() => creating.delete(key))
    creating.set(key, promise)
    return promise
  }

  return {
    createWorktree: (pluginKey, params) => createWorktree(pluginKey, params, false),
    createBareWorktree: (pluginKey, params) => createWorktree(pluginKey, params, true),
    ...pluginWorktreeDiscard(store, runtime, profileDirectory, records),

    async removeWorktree(pluginKey, params) {
      const path = await resolveWorkspacePath(pluginKey, params.workspaceId)
      if (!path || !existsSync(path)) {
        return { status: 'refused', code: 'not_found', reason: 'Workspace not found.' }
      }
      const status = await runGit(path, ['status', '--porcelain'])
      if (status.ok && status.stdout.length > 0) {
        return {
          status: 'refused',
          code: 'dirty',
          reason: 'Refusing to remove worktree with uncommitted changes.'
        }
      }
      if (params.expectedHeadOid) {
        const head = await runGit(path, ['rev-parse', 'HEAD'])
        if (!head.ok || head.stdout !== params.expectedHeadOid) {
          return {
            status: 'refused',
            code: 'head_mismatch',
            reason: 'Worktree HEAD changed since close preview.'
          }
        }
      }
      try {
        const rawWorktreeId = params.workspaceId.startsWith('worktree:')
          ? params.workspaceId.slice('worktree:'.length)
          : params.workspaceId
        await runtime.removeManagedWorktree(`id:${rawWorktreeId}`, { force: false })
        return { status: 'removed' }
      } catch (error) {
        return {
          status: 'refused',
          code: 'removal_failed',
          reason: error instanceof Error ? error.message : String(error)
        }
      }
    },

    async createFolder(pluginKey, params) {
      const root = folderRoot(pluginKey)
      await mkdir(root, { recursive: true })
      const target = join(root, params.name)
      if (existsSync(target)) {
        return {
          status: 'refused',
          code: 'already_exists',
          reason: `Folder ${params.name} already exists.`
        }
      }
      await mkdir(target, { recursive: true })
      const createdFiles: string[] = []
      for (const file of params.seedFiles ?? []) {
        const dest = await resolveSafePath(target, file.relativePath)
        await mkdir(dirname(dest), { recursive: true })
        if (!existsSync(dest)) {
          await writeFile(dest, file.content, 'utf8')
          createdFiles.push(file.relativePath)
        }
      }
      const workspaceId = `${pluginKey}:folder:${params.name}`
      ownedFolders.set(workspaceId, target)
      return {
        status: 'created',
        workspaceId,
        hostId: 'local',
        path: target,
        createdFiles
      }
    },

    async deleteFolder(pluginKey, params) {
      if (!params.workspaceId.startsWith(`${pluginKey}:folder:`)) {
        return {
          status: 'refused',
          code: 'not_owned',
          reason: 'Only plugin-owned folders can be deleted.'
        }
      }
      const path = await resolveWorkspacePath(pluginKey, params.workspaceId)
      if (!path || !existsSync(path)) {
        return { status: 'refused', code: 'not_found', reason: 'Folder not found.' }
      }
      await rm(path, { recursive: true, force: true })
      ownedFolders.delete(params.workspaceId)
      return { status: 'deleted' }
    },

    async inspect(pluginKey, params) {
      const path = await resolveWorkspacePath(pluginKey, params.workspaceId)
      if (!path || !existsSync(path)) {
        return {
          exists: false,
          kind: 'missing',
          reachable: true,
          branch: null,
          headOid: null,
          dirty: null,
          dirtyPaths: [],
          unpushedCommits: null,
          merged: null,
          activeSessions: 0
        }
      }
      const isGit = (await runGit(path, ['rev-parse', '--is-inside-work-tree'])).ok
      if (!isGit) {
        return {
          exists: true,
          kind: 'folder',
          reachable: true,
          branch: null,
          headOid: null,
          dirty: null,
          dirtyPaths: [],
          unpushedCommits: null,
          merged: null,
          activeSessions: 0
        }
      }
      const [branchRes, headRes, statusRes, unpushedRes] = await Promise.all([
        runGit(path, ['rev-parse', '--abbrev-ref', 'HEAD']),
        runGit(path, ['rev-parse', 'HEAD']),
        runGit(path, ['status', '--porcelain']),
        runGit(path, ['rev-list', '--count', '@{u}..HEAD'])
      ])
      const dirtyPaths = statusRes.ok
        ? statusRes.stdout
            .split('\n')
            .filter(Boolean)
            .map((line) => line.slice(3).trim())
            .slice(0, 200)
        : []
      const unpushedCommits = unpushedRes.ok ? Number.parseInt(unpushedRes.stdout, 10) : null
      return {
        exists: true,
        kind: 'git',
        reachable: true,
        branch: branchRes.ok && branchRes.stdout !== 'HEAD' ? branchRes.stdout : null,
        headOid: headRes.ok ? headRes.stdout : null,
        dirty: statusRes.ok ? dirtyPaths.length > 0 : null,
        dirtyPaths,
        unpushedCommits: Number.isFinite(unpushedCommits) ? unpushedCommits : null,
        merged: null,
        activeSessions: 0
      }
    },

    async readFile(pluginKey, params) {
      const root = await resolveWorkspacePath(pluginKey, params.workspaceId)
      if (!root || !existsSync(root)) {
        return { found: false }
      }
      const file = await resolveSafePath(root, params.relativePath)
      if (!existsSync(file)) {
        return { found: false }
      }
      const content = await readFile(file, 'utf8')
      return { found: true, content, sha256: sha256Hex(content) }
    },

    async writeFile(pluginKey, params) {
      const root = await resolveWorkspacePath(pluginKey, params.workspaceId)
      if (!root || !existsSync(root)) {
        throw new Error('scope_denied')
      }
      const file = await resolveSafePath(root, params.relativePath)
      const current = existsSync(file) ? sha256Hex(await readFile(file, 'utf8')) : null
      if (params.expectedSha256 !== undefined && params.expectedSha256 !== current) {
        return { status: 'conflict', currentSha256: current }
      }
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, params.content, 'utf8')
      return { status: 'written', sha256: sha256Hex(params.content) }
    },

    async copyFile(pluginKey, params) {
      const fromRoot = await resolveWorkspacePath(pluginKey, params.fromWorkspaceId)
      const toRoot = await resolveWorkspacePath(pluginKey, params.toWorkspaceId)
      if (!fromRoot || !toRoot || !existsSync(fromRoot) || !existsSync(toRoot)) {
        return {
          status: 'refused',
          code: 'not_found',
          reason: 'Source or target workspace missing.'
        }
      }
      const src = await resolveSafePath(fromRoot, params.fromRelativePath)
      if (!existsSync(src)) {
        return { status: 'refused', code: 'not_found', reason: 'Source file not found.' }
      }
      const info = await stat(src)
      if (info.size > MAX_COPY_BYTES) {
        return { status: 'refused', code: 'too_large', reason: 'File exceeds 10 MiB copy limit.' }
      }
      const data = await readFile(src)
      const dst = await resolveSafePath(toRoot, params.toRelativePath)
      await mkdir(dirname(dst), { recursive: true })
      await writeFile(dst, data)
      return { status: 'copied', bytes: data.byteLength, sha256: sha256Hex(data) }
    }
  }
}

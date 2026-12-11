import { lstat, opendir, realpath } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { readAuthorizedDocPreviewFile } from '../../shared/doc-preview-file-access'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { isInteractiveBrainstormStage } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  WorkstreamStageInspectParams,
  WorkstreamStageInspectResult
} from '../../shared/fork-workstreams/workstream-stage-inspection-contract'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { isSameWorkspaceId, parseWorkspaceKey } from '../../shared/workspace-scope'
import { isDescendantOrEqualExact, isPathAbsentError } from '../ipc/filesystem-path-containment'
import type { OrchestrationSessionCaller } from '../runtime/orchestration/orchestration-caller-identity'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { normalizeRuntimeRelativePath } from '../runtime/runtime-relative-paths'
import { currentLocalStageBinding } from './pipeline-context'
import { workstreamError } from './workstream-escalation-port'

const MAX_ENTRIES = 200
const MAX_TEXT_BYTES = 64 * 1024

function refused() {
  return workstreamError(
    'caller_not_allowed',
    'Only the active brainstorm chat on this workstream’s owner host can inspect its local members.'
  )
}

function activeBrainstorm(workstream: Workstream, caller: OrchestrationSessionCaller) {
  const run = workstream.pipelineRun
  const stageId = run?.currentStageId
  if (
    workstream.ownerHostId !== LOCAL_EXECUTION_HOST_ID ||
    workstream.home.hostId !== LOCAL_EXECUTION_HOST_ID ||
    !isSameWorkspaceId(workstream.home.workspaceKey, caller.workspaceId) ||
    !run ||
    !stageId ||
    run.stages[stageId]?.status !== 'waiting-on-you'
  ) {
    throw refused()
  }
  const stage = run.definition.stages.find((entry) => entry.id === stageId)
  if (!stage || !isInteractiveBrainstormStage(stage)) {
    throw refused()
  }
  const binding = currentLocalStageBinding(workstream, caller.sessionId)
  if (
    binding?.hostId !== LOCAL_EXECUTION_HOST_ID ||
    binding.surface !== 'chat' ||
    binding.role !== 'work' ||
    binding.memberKey !== null ||
    binding.round !== null
  ) {
    throw refused()
  }
  return run
}

async function resolveMemberPath(root: string, relativePath: string, isFile: boolean) {
  if (relativePath.startsWith('/') || relativePath.includes('\0')) {
    throw new Error('Select a member-relative path.')
  }
  const normalized = normalizeRuntimeRelativePath(relativePath, root)
  if (isFile && !normalized) {
    throw new Error('Select a member-relative file path.')
  }
  const parts = normalized ? normalized.split('/') : []
  if (parts.some((part) => part.toLowerCase() === '.git')) {
    throw new Error('Git metadata is not available through member inspection.')
  }
  const path = join(root, ...parts)
  if ((await realpath(path)) !== path) {
    throw new Error('Member inspection does not follow symbolic links.')
  }
  // A nested Git checkout is a different worktree, even when its root is beneath this member.
  for (
    let directory = isFile ? dirname(path) : path;
    directory !== root;
    directory = dirname(directory)
  ) {
    const git = await lstat(join(directory, '.git')).catch((error: unknown) => {
      if (!isPathAbsentError(error)) {
        throw error
      }
      return null
    })
    if (git) {
      throw new Error('Select the nested worktree by its own member key.')
    }
  }
  return path
}

export async function inspectStageMembers(
  runtime: Pick<QuirkyRuntimeService, 'resolveRuntimeFileTarget' | 'listFolderWorkspaces'>,
  getWorkstream: () => Workstream,
  params: WorkstreamStageInspectParams,
  caller: OrchestrationSessionCaller | undefined
): Promise<WorkstreamStageInspectResult> {
  if (!caller) {
    throw refused()
  }
  const workstream = getWorkstream()
  const run = activeBrainstorm(workstream, caller)
  if (params.operation === 'members') {
    return {
      kind: 'members',
      members: workstream.members
        .filter((member) => member.hostId === LOCAL_EXECUTION_HOST_ID)
        .map(({ workspaceKey, branch }) => ({ workspaceKey, branch }))
    }
  }
  const assertMember = (current: Workstream) => {
    if (
      !current.members.some(
        (member) =>
          member.hostId === LOCAL_EXECUTION_HOST_ID && member.workspaceKey === params.member
      )
    ) {
      throw refused()
    }
  }
  assertMember(workstream)
  const scope = parseWorkspaceKey(params.member)
  if (!scope) {
    throw refused()
  }
  const workspaceId = scope.type === 'worktree' ? scope.worktreeId : params.member
  const target = await runtime.resolveRuntimeFileTarget(`id:${workspaceId}`)
  if (
    target.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    (target.worktree.hostId !== undefined && target.worktree.hostId !== LOCAL_EXECUTION_HOST_ID) ||
    target.worktree.removing ||
    !isSameWorkspaceId(target.worktree.id, workspaceId) ||
    !(await lstat(target.worktree.path)).isDirectory()
  ) {
    throw refused()
  }
  const root = await realpath(target.worktree.path)
  const isFile = params.operation === 'file'
  const path = await resolveMemberPath(root, params.path, isFile)
  const lexicalPath = join(target.worktree.path, relative(root, path))
  const checkScope = () => {
    const current = getWorkstream()
    const currentRun = activeBrainstorm(current, caller)
    if (currentRun.id !== run.id || currentRun.currentStageId !== run.currentStageId) {
      throw refused()
    }
    assertMember(current)
    const entersFolder = (folder: string, base: string, candidate: string) =>
      folder !== base &&
      isDescendantOrEqualExact(folder, base) &&
      isDescendantOrEqualExact(candidate, folder)
    if (
      runtime
        .listFolderWorkspaces()
        .some(
          (folder) =>
            !folder.connectionId &&
            (folder.executionHostId == null ||
              folder.executionHostId === LOCAL_EXECUTION_HOST_ID) &&
            (entersFolder(folder.folderPath, root, path) ||
              entersFolder(folder.folderPath, target.worktree.path, lexicalPath))
        )
    ) {
      throw new Error('Select the nested folder workspace by its own member key.')
    }
  }
  checkScope()
  let result: WorkstreamStageInspectResult
  if (params.operation === 'file') {
    const file = await readAuthorizedDocPreviewFile({
      boundaryPath: root,
      entryPath: path,
      targetPath: path,
      implicitRootPath: null,
      authorizedRootPaths: [],
      maxTextBytes: MAX_TEXT_BYTES,
      maxBinaryBytes: 0
    })
    if (file.isBinary) {
      throw new Error('Member inspection only reads text files.')
    }
    result = { kind: 'file', content: file.content }
  } else {
    const entries: { name: string; kind: 'directory' | 'file' }[] = []
    let truncated = false
    const dir = await opendir(path)
    let visited = 0
    for await (const entry of dir) {
      if (++visited > MAX_ENTRIES) {
        truncated = true
        break
      }
      if (entry.name.toLowerCase() !== '.git' && (entry.isDirectory() || entry.isFile())) {
        entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' })
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    result = { kind: 'directory', entries, truncated }
  }
  await resolveMemberPath(root, params.path, isFile)
  checkScope()
  return result
}

import type { StoredIteration } from './loop-database'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { isLoopFile } from './loop-iteration-evidence'
import { readOutputs } from './loop-output-files'
import { parseWorkspaceInput, workspaceInput, type InputIdentity } from './loop-workspace-input'

/** What differs between two trees besides the loop's own notes and log; null when unmeasured. */
async function changedFilesBetween(
  tools: Pick<LoopEvidenceTools, 'diffTrees'>,
  before: string,
  after: string,
  workspace: LoopTargets['workspace']
): Promise<string[] | null> {
  if (before === after) {
    return []
  }
  const diff = await tools.diffTrees(
    { treeId: before, headSha: null },
    { treeId: after, headSha: null },
    workspace
  )
  return diff && diff.files.filter((file) => !isLoopFile(file))
}

/** Identifies the workspace, treating the loop's own notes and log as no change from `known`. */
export async function readWorkspaceInput(
  tools: Pick<LoopEvidenceTools, 'snapshotTree' | 'diffTrees'>,
  {
    targets,
    outputRoots,
    folderInput,
    known
  }: {
    targets: LoopTargets | null
    outputRoots: string[] | undefined
    /** Names the state of a folder, which has no tree; read last, because it may move meanwhile. */
    folderInput(): string
    known: string | null
  }
): Promise<InputIdentity> {
  if (!targets) {
    return { id: null, changedFiles: [] }
  }
  const { workspace } = targets
  const outputs = outputRoots?.length
    ? await readOutputs(workspace.workspacePath, outputRoots)
    : null
  if (workspace.kind !== 'git' || !workspace.runGit) {
    return { id: workspaceInput({ session: folderInput() }, outputs), changedFiles: [] }
  }
  const tree = await tools.snapshotTree(workspace)
  if (!tree) {
    return { id: null, changedFiles: [] }
  }
  const id = workspaceInput({ tree: tree.treeId }, outputs)
  const before = known === null ? null : parseWorkspaceInput(known)
  if (before === null || before.tree === null) {
    return { id, changedFiles: [] }
  }
  if (before.outputs !== parseWorkspaceInput(id).outputs) {
    return { id, changedFiles: ['a named output'] }
  }
  const changedFiles = await changedFilesBetween(tools, before.tree, tree.treeId, workspace)
  return { id: changedFiles?.length === 0 ? known : id, changedFiles: changedFiles ?? [] }
}

/** Whether `input` is the workspace as `iteration` left it, as far as this host can tell. */
export async function isAsLeftBy(
  tools: Pick<LoopEvidenceTools, 'diffTrees'>,
  {
    iteration,
    input,
    targets,
    isUntouched
  }: {
    iteration: StoredIteration
    input: string | null
    targets: LoopTargets | null
    /** Whether nobody can have changed anything since, which stands in for what no tree shows. */
    isUntouched: boolean
  }
): Promise<boolean> {
  if (!targets || input === null) {
    return false
  }
  const { tree, outputs } = parseWorkspaceInput(input)
  if (tree === null || (outputs !== null && !isUntouched)) {
    return isUntouched
  }
  const changedFiles =
    iteration.treeAfter === null
      ? null
      : await changedFilesBetween(tools, iteration.treeAfter, tree, targets.workspace)
  return changedFiles?.length === 0
}

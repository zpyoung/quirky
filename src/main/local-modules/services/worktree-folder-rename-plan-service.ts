import { posix } from 'node:path'
import { z } from 'zod'
import { WORKTREE_ID_SEPARATOR } from '../../../shared/worktree/id'
import { localModuleServiceDescriptor } from '../../../shared/local-modules/services'
import { sharedWorkerRouter } from '../worker-router'
import type { ServiceDefinition } from '../service-router'

const WorktreeFolderRenameInputSchema = z.object({
  repoId: z.string(),
  oldWorktreePath: z.string(),
  worktreeIdSuffix: z.string().optional(),
  /** Destination derived by the installed path rules; a plan may only use this path. */
  newPath: z.string(),
  platform: z.string(),
  isRemote: z.boolean()
})

const WorktreeFolderRenamePlanSchema = z.object({
  oldPath: z.string(),
  newPath: z.string(),
  newWorktreeId: z.string()
})

const WorktreeFolderRenameResultSchema = z.object({
  plan: WorktreeFolderRenamePlanSchema.nullable()
})

export type WorktreeFolderRenameInput = z.infer<typeof WorktreeFolderRenameInputSchema>
export type WorktreeFolderRenameResult = z.infer<typeof WorktreeFolderRenameResultSchema>

function renameIsPermitted(input: WorktreeFolderRenameInput): boolean {
  return (
    !input.isRemote &&
    input.platform !== 'win32' &&
    input.newPath !== '' &&
    input.newPath !== input.oldWorktreePath &&
    posix.dirname(input.newPath) === posix.dirname(input.oldWorktreePath)
  )
}

function expectedWorktreeId(input: WorktreeFolderRenameInput): string {
  return `${input.repoId}${WORKTREE_ID_SEPARATOR}${input.newPath}${input.worktreeIdSuffix ?? ''}`
}

/**
 * Decides whether a worktree folder is renamed in place to the destination the installed path
 * rules derived: never for remote or Windows hosts, never when the name already matches, and
 * never when the move would change the parent folder. The caller owns the move and the id re-key.
 */
export function planWorktreeFolderRenameInstalled(
  input: WorktreeFolderRenameInput
): WorktreeFolderRenameResult {
  if (!renameIsPermitted(input)) {
    return { plan: null }
  }
  return {
    plan: {
      oldPath: input.oldWorktreePath,
      newPath: input.newPath,
      newWorktreeId: expectedWorktreeId(input)
    }
  }
}

/**
 * True when a service answer may be acted on: a skip is always safe, a rename only if it moves
 * this folder to the installed destination, under the installed rules, with the installed id.
 */
export function isAcceptableWorktreeFolderRename(
  input: WorktreeFolderRenameInput,
  result: WorktreeFolderRenameResult
): boolean {
  const { plan } = result
  return (
    plan === null ||
    (renameIsPermitted(input) &&
      plan.oldPath === input.oldWorktreePath &&
      plan.newPath === input.newPath &&
      plan.newWorktreeId === expectedWorktreeId(input))
  )
}

export const worktreeFolderRenamePlanService: ServiceDefinition<
  WorktreeFolderRenameInput,
  WorktreeFolderRenameResult
> = {
  descriptor: localModuleServiceDescriptor('worktrees.folder-rename-plan.v1'),
  input: WorktreeFolderRenameInputSchema,
  output: WorktreeFolderRenameResultSchema,
  outputLabel: 'worktree folder rename plan',
  installed: planWorktreeFolderRenameInstalled
}

/** Plans on the active worker, or the installed planner when none is staged. */
export function routeWorktreeFolderRename(
  input: WorktreeFolderRenameInput
): WorktreeFolderRenameResult | Promise<WorktreeFolderRenameResult> {
  return sharedWorkerRouter().route(worktreeFolderRenamePlanService, input)
}

/**
 * Plans on the active worker. A failed or unacceptable answer falls back once to the installed
 * planner.
 */
export async function planWorktreeFolderRenameRouted(
  input: WorktreeFolderRenameInput
): Promise<WorktreeFolderRenameResult> {
  try {
    const result = await routeWorktreeFolderRename(input)
    if (isAcceptableWorktreeFolderRename(input, result)) {
      return result
    }
  } catch {
    // the installed planner answers below
  }
  return planWorktreeFolderRenameInstalled(input)
}

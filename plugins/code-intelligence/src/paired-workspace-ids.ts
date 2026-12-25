import { digestOf } from './content-digest'
import type { OpenIndex } from './flow-provider'
import { approvalOf } from './project-approval'
import type { IndexContext } from './refresh/index-context'

const WORKTREE = 'worktree:'

/** A worktree ID ends in a path on the host. This one keeps only the folder name, for people. */
export function pairedWorkspaceId(workspaceId: string): string {
  if (!workspaceId.startsWith(WORKTREE)) {
    return workspaceId
  }
  const name = workspaceId.slice(WORKTREE.length).split('/').at(-1)
  return `${WORKTREE}${digestOf(['paired-workspace', workspaceId])}/${name}`
}

function withWorkspaceIds(value: unknown, rename: (workspaceId: string) => string): unknown {
  if (Array.isArray(value)) {
    return value.map((one) => withWorkspaceIds(one, rename))
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, child]) => {
      if (name === 'workspaceId' && typeof child === 'string') {
        return [name, rename(child)]
      }
      return name === 'workspaces' && Array.isArray(child)
        ? [name, child.map((one) => (typeof one === 'string' ? rename(one) : one))]
        : [name, withWorkspaceIds(child, rename)]
    })
  )
}

export type Answering<Caller> = (
  context: Caller,
  raw: unknown,
  open: () => Promise<OpenIndex>
) => Promise<unknown>

/**
 * Answers a paired device with workspace IDs that hold no host path, and takes them back. A device
 * can also name a workspace by the real ID, when its own app opened the panel from there.
 */
export function withPairedWorkspaceIds<Caller extends IndexContext>(
  answer: Answering<Caller>
): Answering<Caller> {
  return async (context, raw, open) => {
    const { invocation } = context
    if (invocation?.kind !== 'paired-device') {
      return answer(context, raw, open)
    }
    const approval = approvalOf(await context.projects.catalog())
    const real = new Map(
      invocation.projectKeys
        .flatMap((key) => [...(approval.get(key) ?? [])])
        .map((workspaceId) => [pairedWorkspaceId(workspaceId), workspaceId])
    )
    const asked = withWorkspaceIds(raw, (workspaceId) => real.get(workspaceId) ?? workspaceId)
    return withWorkspaceIds(await answer(context, asked, open), pairedWorkspaceId)
  }
}

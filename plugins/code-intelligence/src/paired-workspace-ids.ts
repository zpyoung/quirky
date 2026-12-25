import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withoutHostPaths } from '@quirky/plugin-sdk/paired-text'
import type { OpenIndex } from './flow-provider'
import { approvalOf } from './project-approval'
import type { IndexContext } from './refresh/index-context'

const WORKTREE = 'worktree:'

/** Kept with the index, because a panel remembers the IDs. Without it a guessed path can't be checked. */
export function pairedWorkspaceKey(directory: string): Buffer {
  mkdirSync(directory, { recursive: true })
  const file = join(directory, 'paired-workspace.key')
  if (!existsSync(file)) {
    writeFileSync(file, randomBytes(32), { mode: 0o600 })
  }
  return readFileSync(file)
}

/** A worktree ID ends in a path on the host. This one keeps only the folder name, for people. */
export function pairedWorkspaceId(workspaceId: string, key: Buffer): string {
  if (!workspaceId.startsWith(WORKTREE)) {
    return workspaceId
  }
  const name = workspaceId.slice(WORKTREE.length).split('/').at(-1)
  const digest = createHmac('sha256', key).update(workspaceId).digest('hex').slice(0, 32)
  return `${WORKTREE}${digest}/${name}`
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

const WORKSPACE_FIELDS: ReadonlySet<string> = new Set(['workspaceId', 'workspaces'])

function redacted(value: object): object {
  return Array.isArray(value)
    ? value.map(shownToDevice)
    : Object.fromEntries(
        Object.entries(value).map(([name, child]) => [
          name,
          WORKSPACE_FIELDS.has(name) ? child : shownToDevice(child)
        ])
      )
}

function shownToDevice(value: unknown): unknown {
  if (typeof value === 'string') {
    return withoutHostPaths(value)
  }
  return typeof value === 'object' && value !== null ? redacted(value) : value
}

/**
 * Leaves host paths out of words that people wrote, for a paired device. The IDs of workspaces stay
 * as they are, because `withPairedWorkspaceIds` has to find them after this.
 */
export function withoutPairedPaths({ invocation }: IndexContext, answer: object): object {
  return invocation?.kind === 'paired-device' ? redacted(answer) : answer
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
    const { path } = await context.profile.directory()
    const key = pairedWorkspaceKey(path)
    const paired = (workspaceId: string) => pairedWorkspaceId(workspaceId, key)
    const real = new Map(
      invocation.projectKeys
        .flatMap((projectKey) => [...(approval.get(projectKey) ?? [])])
        .map((workspaceId) => [paired(workspaceId), workspaceId])
    )
    const asked = withWorkspaceIds(raw, (workspaceId) => real.get(workspaceId) ?? workspaceId)
    return withWorkspaceIds(await answer(context, asked, open), paired)
  }
}

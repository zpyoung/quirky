import type { Context } from '@quirky/plugin-sdk'
import { basename } from 'node:path'
import { z } from 'zod'
import { projectIdentityFor, groupMemberKeys, resolveProjectKey } from './issue-project-resolution'
import { buildSummary } from './issues-triage'
import { receipt, openStore } from './profile.mjs'
import { readFailure } from './import/refusal.mjs'
import { WORKFLOW_STARTERS } from './workflows/workflow-starters'
import { runTool } from './tools'

function mayReview(caller: NonNullable<Context['invocation']>) {
  return (
    caller.kind === 'desktop' || (caller.kind === 'paired-device' && caller.clientKind === 'mobile')
  )
}

export async function panelProjects(context: Context) {
  const caller = context.invocation
  if (!caller || !['desktop', 'paired-device'].includes(caller.kind)) {
    throw new Error('scope_denied')
  }
  const catalog = await context.projects.catalog()
  const keys = catalog.approved.filter((key) => caller.projectKeys.includes(key))
  if (!keys.length) {
    throw new Error('scope_denied')
  }
  const visible = new Set(keys)
  const groups = catalog.groups
    .map(({ id, name }) => ({
      id,
      name,
      members: groupMemberKeys(id, catalog).filter((key) => visible.has(key))
    }))
    .filter((group) => group.members.length)
  const projects = keys.map((key) => {
    const identity = projectIdentityFor(key, catalog)
    const names = groups.filter((g) => g.members.includes(key)).map((g) => g.name)
    // Only the desktop starts work, and a workspace ID ends in a path on this host.
    const workspaces =
      caller.kind !== 'desktop'
        ? []
        : key.startsWith('folder:') && identity
          ? [key]
          : catalog.worktrees.flatMap((tree) => {
              const workspace = `worktree:${tree.id}`
              try {
                return resolveProjectKey({ workspace }, catalog) === key ? [workspace] : []
              } catch {
                return []
              }
            })
    return {
      key,
      name: identity?.displayName ?? key,
      detached: !identity,
      workspaces,
      workspaceLabels: Object.fromEntries(
        workspaces.map((workspace) => {
          const name = workspace.startsWith('folder:')
            ? (identity?.displayName ?? workspace.slice(7))
            : basename(workspace.slice(9).split('::').at(-1) ?? workspace.slice(9))
          return [workspace, name]
        })
      ),
      groups: names
    }
  })
  const { path } = await context.profile.directory()
  return {
    owner: caller.kind === 'desktop',
    reviewer: mayReview(caller),
    ready: !!receipt(path),
    importFailure: readFailure(path),
    projects,
    groups
  }
}

export async function panelBadge(context: Context, input: unknown) {
  const { projectKey } = z.strictObject({ projectKey: z.string().min(1) }).parse(input)
  const caller = context.invocation
  if (
    caller?.kind !== 'desktop' ||
    caller.projectKeys.length !== 1 ||
    caller.projectKeys[0] !== projectKey ||
    !(await context.projects.catalog()).approved.includes(projectKey)
  ) {
    throw new Error('scope_denied')
  }
  const { path } = await context.profile.directory()
  if (!receipt(path)) {
    return 0
  }
  const db = openStore(path, { readOnly: true })
  try {
    return buildSummary(db, [projectKey], Date.now(), 0).perProject[0]?.triageCount ?? 0
  } finally {
    db.close()
  }
}

const action = z.strictObject({
  projectKey: z.string().min(1),
  name: z.string().min(1),
  input: z.record(z.string(), z.json())
})
const ownerProject = new Set([
  'configure',
  'recovery.list',
  'recovery.resolve',
  'approval.list',
  'approval.decide',
  'pipeline.list',
  'start.options',
  'start.plan',
  'start.approve',
  'start.cancel',
  'start.pending',
  'agent.options',
  'workflow.options',
  'agent.start'
])
const ownerRule = new Set([
  'workflow.save',
  'workflow.setEnabled',
  'workflow.archive',
  'workflow.restore',
  'workflow.reorder',
  'workflow.restoreFile',
  'workflow.runs.start',
  'workflow.runs.release',
  'workflow.runs.continue',
  'workflow.runs.retry',
  'workflow.runs.cancel'
])
export async function panelAction(
  context: Context,
  args: unknown,
  run: (id: string, input: unknown) => Promise<unknown>
) {
  const caller = context.invocation
  const { projectKey, name, input } = action.parse(args)
  if (
    !caller ||
    caller.projectKeys.length !== 1 ||
    caller.projectKeys[0] !== projectKey ||
    !['desktop', 'paired-device'].includes(caller.kind) ||
    Object.hasOwn(input, 'target') ||
    Object.hasOwn(input, 'projectKey')
  ) {
    throw new Error('scope_denied')
  }
  if (name === 'similar') {
    return run(name, { ...input, target: { project: projectKey } })
  }
  if (name === 'notices' || name === 'inbox') {
    return run(name, { ...input, projectKey })
  }
  if (
    mayReview(caller) &&
    ['workflow.review', 'workflow.runs.approve', 'workflow.runs.dismiss'].includes(name)
  ) {
    if (caller.kind !== 'desktop' && name === 'workflow.runs.dismiss' && !input.offerId) {
      throw new Error('scope_denied')
    }
    return run(name, { ...input, target: { project: projectKey } })
  }
  if (caller.kind === 'desktop') {
    if (name === 'workflow.starters') {
      return {
        ok: true,
        value: WORKFLOW_STARTERS.map(({ id, name, yaml }) => ({ id, name, yaml }))
      }
    }
    if (ownerProject.has(name)) {
      return run(name, { ...input, projectKey })
    }
    if (ownerRule.has(name)) {
      return run(name, { ...input, target: { project: projectKey } })
    }
  }
  return runTool(
    caller,
    { method: 'call', projectKey, name: name.replaceAll('.', '_'), input },
    run
  )
}

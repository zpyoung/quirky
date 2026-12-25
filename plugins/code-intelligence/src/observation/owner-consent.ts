import type { ProjectCatalog } from '@quirky/plugin-sdk'
import type { IndexContext } from '../refresh/index-context'
import type { ObservationStore, StoredApproval } from './observation-store'
import type { RunBinding } from './run-binding'

const PREFIX = 'observations:'
/** The host keeps the newest 500 answers of a plugin. */
const PAGES = 5
const PAGE = 100

/** A headless host offers the contract but has nobody to ask. */
const hasNoInbox = (error: unknown): boolean =>
  error instanceof Error && error.message.includes('owner_approvals_unavailable')

function workspaceName(workspaceId: string, { folders }: ProjectCatalog): string {
  const folder = folders.find(({ id }) => workspaceId === `folder:${id}`)
  // A worktree ID ends in a path, and only its last part helps the owner recognize it.
  return (
    folder?.name ??
    workspaceId
      .slice(workspaceId.indexOf(':') + 1)
      .split('/')
      .at(-1) ??
    ''
  )
}

function question(binding: RunBinding, keepMs: number, catalog: ProjectCatalog): string {
  const { source, run, environment, build, member, workspaceId } = binding
  const days = Math.round(keepMs / (24 * 60 * 60 * 1000))
  return [
    `Import what "${source}" recorded in one test run?`,
    `Run ${run} in ${environment}, ${build.kind} ${build.digest.slice(0, 12)}, workspace ${workspaceName(workspaceId, catalog)}${member === null ? '' : `, member ${member}`}.`,
    `Code Intelligence keeps the structure, durations, status and line numbers of the spans and digests of their names, for ${days === 1 ? '1 day' : `${days} days`}. It keeps no names, messages, headers or payloads.`,
    'This covers every export of this run until then, or until you stop it.'
    // Needs you shows the first line as the title.
  ].join('\n')
}

/** Puts one question to the owner. Asking again shows nothing twice, and restores it after a restart. */
export async function askOwner(
  { ownerApprovals }: IndexContext,
  store: ObservationStore,
  approval: StoredApproval,
  catalog: ProjectCatalog
): Promise<boolean> {
  const { id, project_key: projectKey, binding, keep_ms: keepMs } = approval
  if (approval.state !== 'requested' || binding === null) {
    return true
  }
  try {
    await ownerApprovals.submit({
      operationId: `${PREFIX}${id}`,
      projectKey,
      correlationId: `${PREFIX}${id}`,
      question: question(binding, keepMs, catalog).slice(0, 2000),
      options: [
        { id: 'approve', label: 'Import' },
        { id: 'reject', label: "Don't import" }
      ],
      // Agents call the same tools, so only the owner in person may answer.
      floor: 'scope-change'
    })
  } catch (error) {
    if (hasNoInbox(error)) {
      return false
    }
    throw error
  }
  store.setAsked(id, true)
  return true
}

/** Applies what the owner answered since. An answer to anything that isn't open here does nothing. */
export async function applyAnswers(
  { ownerApprovals }: IndexContext,
  store: ObservationStore,
  projectKey: string
): Promise<void> {
  if (!store.approvals(projectKey).some(({ state }) => state === 'requested')) {
    return
  }
  let cursor: string | undefined
  for (let page = 0; page < PAGES; page += 1) {
    const { items, cursor: next } = await ownerApprovals.changes({
      projectKey,
      limit: PAGE,
      ...(cursor === undefined ? {} : { cursor })
    })
    for (const { state, optionId, correlationId } of items) {
      if (state === 'answered' && correlationId.startsWith(PREFIX)) {
        store.answer(projectKey, correlationId.slice(PREFIX.length), optionId === 'approve')
      }
    }
    if (items.length < PAGE || next === null) {
      return
    }
    cursor = next
  }
}

/** Takes questions back that were stopped, erased or left unanswered for too long. */
export async function withdrawQuestions(
  { ownerApprovals }: IndexContext,
  store: ObservationStore,
  projectKey: string
): Promise<void> {
  for (const { id, state, asked } of store.approvals(projectKey)) {
    if (asked === 0 || state === 'requested') {
      continue
    }
    try {
      await ownerApprovals.withdraw({ projectKey, correlationId: `${PREFIX}${id}` })
    } catch (error) {
      if (!hasNoInbox(error)) {
        throw error
      }
    }
    store.setAsked(id, false)
  }
}

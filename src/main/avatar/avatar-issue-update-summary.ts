import { z } from 'zod'
import type { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'

type RunActionParams = z.infer<typeof PluginRunActionParams>
type CatalogAction = Omit<RunActionParams, 'input'>

const CANCEL_REASONS: Record<string, string> = {
  wont_do: 'it won’t be done',
  duplicate: 'it duplicates another issue',
  already_fixed: 'it’s already fixed',
  cannot_reproduce: 'it can’t be reproduced'
}

const SHOWN_ISSUE = z.looseObject({
  ok: z.literal(true),
  value: z.looseObject({
    issue: z.looseObject({ id: z.string(), title: z.string(), status: z.string() })
  })
})

const SUMMARY_MAX = 160
const STATUS_MAX = 32
const TITLE_MIN = 8

export type IssueUpdateDescription = { change: string; title: string | null }

/**
 * Describes an issue edit for its consent card. The current status and title come from the issue
 * as its owning host reads it, never from the avatar's input; when that read fails the card says so.
 * The title is returned apart so that it can follow everything Quirky vouches for.
 */
export async function describeIssueUpdate(
  svc: AvatarGateServices,
  frame: CallFrame,
  params: RunActionParams,
  verb: string,
  actions: readonly CatalogAction[],
  readIssue: boolean
): Promise<IssueUpdateDescription> {
  const { id, status, cancelReason } = params.input
  const target = typeof status === 'string' ? status : null
  const reason =
    target === 'canceled' && typeof cancelReason === 'string'
      ? (CANCEL_REASONS[cancelReason] ?? cancelReason)
      : null
  const head = `${verb} ${String(id)}`
  const to = target === null ? '' : ` to ${target}`
  if (!readIssue) {
    return { change: `${head}${to}${reason === null ? '' : ` (${reason})`}`, title: null }
  }
  const issue = await readHostIssue(svc, frame, params, actions)
  if (issue === null) {
    const notes = [reason, 'Quirky couldn’t read this issue’s title or status'].filter(
      (note) => note !== null
    )
    return { change: `${head}${to} (${notes.join('; ')})`, title: null }
  }
  const change =
    target === null
      ? ` (${issue.status})`
      : issue.status === target
        ? to
        : ` from ${issue.status}${to}`
  return { change: `${head}${change}${reason === null ? '' : ` (${reason})`}`, title: issue.title }
}

/**
 * Ends a card summary with the issue's title, cut so the whole line fits the Needs you row; the
 * title can't close its own quote, and is left off when too little room remains.
 */
export function withIssueTitle(summary: string, title: string | null): string {
  if (title === null) {
    return summary
  }
  const room = SUMMARY_MAX - summary.length - ': “”'.length
  if (room < TITLE_MIN) {
    return summary
  }
  const quoted = title.replace(/[“”"]/g, "'")
  const shown = clip(quoted, room)
  return `${summary}: “${shown}”`
}

// the card joins its lines with newlines, so a host-read title must not be able to add one
function oneLine(text: string): string {
  return text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

async function readHostIssue(
  svc: AvatarGateServices,
  frame: CallFrame,
  params: RunActionParams,
  actions: readonly CatalogAction[]
): Promise<{ title: string; status: string } | null> {
  const show = actions.find(
    (action) =>
      action.pluginKey === params.pluginKey &&
      action.projectKey === params.projectKey &&
      action.name === 'show' &&
      action.readOnly === true
  )
  if (show === undefined) {
    return null
  }
  try {
    const result = SHOWN_ISSUE.safeParse(
      await svc.deps.rpc.call(frame.hostId, 'plugins.runAction', {
        pluginKey: show.pluginKey,
        generation: show.generation,
        projectKey: show.projectKey,
        version: show.version,
        name: show.name,
        readOnly: true,
        input: { id: params.input.id }
      })
    )
    if (!result.success || result.data.value.issue.id !== params.input.id) {
      return null
    }
    const { title, status } = result.data.value.issue
    return { title: oneLine(title), status: clip(oneLine(status), STATUS_MAX) }
  } catch {
    return null
  }
}

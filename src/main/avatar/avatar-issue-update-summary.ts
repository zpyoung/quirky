import type { z } from 'zod'
import type { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { readHostIssue, type PluginCatalogAction } from './avatar-host-issue-read'

const CANCEL_REASONS: Record<string, string> = {
  wont_do: 'it won’t be done',
  duplicate: 'it duplicates another issue',
  already_fixed: 'it’s already fixed',
  cannot_reproduce: 'it can’t be reproduced'
}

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
  params: z.infer<typeof PluginRunActionParams>,
  verb: string,
  actions: readonly PluginCatalogAction[],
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
  const issue = await readHostIssue(svc.deps.rpc, frame.hostId, actions, {
    pluginKey: params.pluginKey,
    projectKey: params.projectKey,
    id
  })
  if (issue === null || issue.title === null) {
    const notes = [reason, 'Quirky couldn’t read this issue’s title or status'].filter(
      (note) => note !== null
    )
    return { change: `${head}${to} (${notes.join('; ')})`, title: null }
  }
  const current = clip(oneLine(issue.status), STATUS_MAX)
  const change =
    target === null ? ` (${current})` : current === target ? to : ` from ${current}${to}`
  return {
    change: `${head}${change}${reason === null ? '' : ` (${reason})`}`,
    title: oneLine(issue.title)
  }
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

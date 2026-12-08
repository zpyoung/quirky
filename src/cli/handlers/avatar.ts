import type { AvatarLogEntry, AvatarRule, InboxItem } from '../../shared/avatar/avatar-types'
import type {
  AvatarLogResult,
  AvatarRulesResult,
  AvatarStateResult
} from '../../shared/rpc-contract/avatar-params'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalNonNegativeIntegerFlag, getOptionalPositiveIntegerFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime-client'

type AvatarReadMethod = 'avatar.state' | 'avatar.log' | 'avatar.rules'

const ITEM_TEXT_MAX = 120

// Why: a host without the avatar answers method_not_found, which reads as a Quirky bug.
async function callAvatar<TResult>(
  client: HandlerContext['client'],
  method: AvatarReadMethod,
  params: Record<string, unknown>
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    return await client.call<TResult>(method, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Quirky host has no avatar. It runs on a desktop host with an up-to-date Quirky.'
      )
    }
    throw error
  }
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > ITEM_TEXT_MAX ? `${flat.slice(0, ITEM_TEXT_MAX - 1)}…` : flat
}

function formatItem(item: InboxItem): string {
  const floor = item.floor === null ? '' : ` [${item.floor}]`
  return `  ${item.id}  ${item.state}  ${item.kind}${floor}  ${oneLine(item.originalText)}`
}

function formatState(result: AvatarStateResult): string {
  const { session } = result
  const status =
    session.status === 'down' && session.downReason !== null
      ? `down (${session.downReason})`
      : session.status
  const lines = [`Avatar: ${status}`, `Needs you: ${result.needsYou}`]
  if (result.items.length > 0) {
    lines.push('Open items:', ...result.items.map(formatItem))
  }
  if (result.passThrough !== undefined) {
    lines.push(...formatPassThrough(result.passThrough))
  }
  return lines.join('\n')
}

function percent(share: number | null): string {
  return share === null ? '-' : `${Math.round(share * 100)}%`
}

function formatPassThrough(passThrough: NonNullable<AvatarStateResult['passThrough']>): string[] {
  const { baseline, weekly } = passThrough
  const lines = ['Passed to you (passed / settled for you):']
  if (baseline !== null) {
    lines.push(
      `  baseline  ${percent(baseline.share)}  (${baseline.passed} / ${baseline.settled} over ${baseline.weeks} weeks)`
    )
  }
  for (const week of weekly) {
    lines.push(`  ${week.weekStart}  ${percent(week.share)}  (${week.passed} / ${week.settled})`)
  }
  return lines
}

function formatLogEntry(entry: AvatarLogEntry): string {
  const target = entry.target === null ? '' : `  ${entry.target.kind}:${entry.target.id}`
  return `${new Date(entry.at).toISOString()}  ${entry.kind}${target}  ${JSON.stringify(entry.body)}`
}

function formatLog(result: AvatarLogResult): string {
  return result.entries.length === 0
    ? 'No log entries.'
    : result.entries.map(formatLogEntry).join('\n')
}

function formatRule(rule: AvatarRule): string {
  const scope = rule.scope.id === null ? rule.scope.kind : `${rule.scope.kind}:${rule.scope.id}`
  return `  ${rule.id}  ${rule.state}  ${rule.kind}  ${scope}  ${oneLine(rule.text)}`
}

function formatRules(result: AvatarRulesResult): string {
  const lines =
    result.rules.length === 0
      ? ['No avatar rules.']
      : ['Avatar rules:', ...result.rules.map(formatRule)]
  for (const { workstreamId, rules } of result.workstreamRules) {
    lines.push(`Workstream ${workstreamId}:`, ...rules.map((rule) => `  ${oneLine(rule.text)}`))
  }
  return lines.join('\n')
}

export const AVATAR_HANDLERS: Record<string, CommandHandler> = {
  'avatar state': async (context) => {
    printResult(
      await callAvatar<AvatarStateResult>(context.client, 'avatar.state', {}),
      context.json,
      formatState
    )
  },
  'avatar log': async (context) => {
    const since = getOptionalNonNegativeIntegerFlag(context.flags, 'since')
    const limit = getOptionalPositiveIntegerFlag(context.flags, 'limit')
    printResult(
      await callAvatar<AvatarLogResult>(context.client, 'avatar.log', {
        ...(since === undefined ? {} : { since }),
        ...(limit === undefined ? {} : { limit })
      }),
      context.json,
      formatLog
    )
  },
  'avatar rules': async (context) => {
    printResult(
      await callAvatar<AvatarRulesResult>(context.client, 'avatar.rules', {}),
      context.json,
      formatRules
    )
  }
}

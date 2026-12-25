import {
  NEEDS_YOU_ORIGIN_LABELS,
  needsYouOriginNames
} from '../../shared/needs-you/needs-you-origin'
import {
  CHAT_PROMPT_QUESTION_SOURCE_KIND,
  type NeedsYouItem
} from '../../shared/needs-you/needs-you-types'
import type { NeedsYouSnapshotResult } from '../../shared/rpc-contract/needs-you-params'
import { terminalSafe } from '../../shared/terminal-safe-text'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { printResult } from '../format'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime-client'

/** Only these leave the CLI: never an item's command, context or answers. */
type NeedsYouListing = {
  id: string
  kind: string
  group: string
  floor: string | null
  title: string
  source: { place: string; agent: string | null; project: string | null }
  waitStartAt: number
}

// Why: hosts from before Needs you answer a bare method_not_found, which reads as a Quirky bug.
async function readSnapshot(
  client: HandlerContext['client']
): Promise<RuntimeRpcSuccess<NeedsYouSnapshotResult>> {
  try {
    return await client.call<NeedsYouSnapshotResult>('needsYou.snapshot', {})
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This host is too old to list what needs you.'
      )
    }
    throw error
  }
}

function oneLine(text: string): string {
  const flat = terminalSafe(text).replace(/\s+/g, ' ').trim()
  return flat.length > 120 ? `${flat.slice(0, 119)}…` : flat
}

function titleIsSafeToPrint(item: NeedsYouItem): boolean {
  if (item.command || !Object.hasOwn(NEEDS_YOU_ORIGIN_LABELS, item.kind)) {
    return false
  }
  return item.kind !== 'chat-prompt' || item.source.kind === CHAT_PROMPT_QUESTION_SOURCE_KIND
}

function toListing(item: NeedsYouItem): NeedsYouListing {
  // a newer host can name a kind this CLI has no label for
  const label = NEEDS_YOU_ORIGIN_LABELS[item.kind] ?? item.kind
  // a tool permission's title repeats its command; a chat approval's can be one with no `command`
  const title = !titleIsSafeToPrint(item)
    ? label
    : (item.title ?? (item.summary ?? item.originalText).trim().split('\n')[0])
  return {
    id: item.id,
    kind: item.kind,
    group: item.group,
    floor: item.floor,
    title: oneLine(title),
    source: needsYouOriginNames(item, label),
    waitStartAt: item.waitStartAt
  }
}

function waited(since: number): string {
  const minutes = Math.floor((Date.now() - since) / 60_000)
  if (minutes < 1) {
    return 'now'
  }
  if (minutes < 60) {
    return `${minutes}m`
  }
  return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`
}

function formatListing(item: NeedsYouListing): string {
  const { place, agent, project } = item.source
  const source = [place, agent, project].filter((part) => part !== null).map(oneLine)
  const floor = item.floor === null ? '' : ` [${item.floor}]`
  return `${item.id}  ${waited(item.waitStartAt)}  ${item.kind}${floor}  ${item.title}  (${source.join(' · ')})`
}

export const NEEDS_YOU_HANDLERS: Record<string, CommandHandler> = {
  'needs-you list': async ({ client, json }) => {
    const response = await readSnapshot(client)
    const { hostLabel, items } = response.result
    const listing = {
      hostLabel,
      items: items.map(toListing).sort((a, b) => a.waitStartAt - b.waitStartAt)
    }
    printResult({ ...response, result: listing }, json, ({ items: rows }) =>
      rows.length ? rows.map(formatListing).join('\n') : 'Nothing needs you.'
    )
  }
}

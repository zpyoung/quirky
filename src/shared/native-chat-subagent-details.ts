import type { AgentChildWorkView } from './agent-status-child-work-view'
import { namedSubagents } from './native-chat-subagent-items'
import { describeLatestToolCall } from './native-chat-tool-activity'
import { pairToolBlocks } from './native-chat-tool-pairs'
import {
  isTextBlock,
  isToolCallBlock,
  isToolResultBlock,
  type NativeChatBlock,
  type NativeChatMessage,
  type NativeChatSubagentEntry
} from './native-chat-types'

export type NativeChatSubagentDetails = {
  messages?: readonly NativeChatMessage[]
  live?: AgentChildWorkView
  entry?: NativeChatSubagentEntry
  parentId?: string
  children?: ReadonlySet<string>
}

const EMPTY: ReadonlyMap<string, NativeChatSubagentDetails> = new Map()

/** Join only on provider identity. A worker or the parent saying the same thing is not evidence. */
export function indexNativeChatSubagentDetails(
  messages: readonly NativeChatMessage[],
  children?: readonly AgentChildWorkView[]
): ReadonlyMap<string, NativeChatSubagentDetails> {
  const byId = new Map<
    string,
    {
      messages?: NativeChatMessage[]
      live?: AgentChildWorkView
      entry?: NativeChatSubagentEntry
      parentId?: string
      children?: Set<string>
    }
  >()
  for (const child of children ?? []) {
    if (child.kind === 'agent' && child.providerId !== undefined) {
      byId.set(child.providerId, { live: child })
    }
  }
  for (const message of messages) {
    if (message.agentId === undefined) {
      continue
    }
    let held = byId.get(message.agentId)
    if (!held) {
      held = {}
      byId.set(message.agentId, held)
    }
    held.parentId ??= message.parentAgentId
    const rows = (held.messages ??= [])
    rows.push(message)
    for (const block of message.blocks) {
      for (const child of namedSubagents(block)) {
        if (child.id === message.agentId) {
          continue
        }
        const nested = (held.children ??= new Set())
        nested.add(child.id)
        const known = byId.get(child.id)
        if (known) {
          known.entry ??= child
          known.parentId ??= message.agentId
        } else {
          byId.set(child.id, { entry: child, parentId: message.agentId })
        }
      }
    }
  }
  return byId.size ? byId : EMPTY
}

function modelLabel(id: string): string {
  const claude = /^claude-(opus|sonnet|haiku)-(\d+(?:-\d{1,2})?)(?:-\d{8})?$/.exec(id)
  if (claude) {
    const [, family = '', version = ''] = claude
    return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${version.replace('-', '.')}`
  }
  return id.replace(/^gpt-/, 'GPT-')
}

function plainPreview(text: string): string {
  return text
    .slice(0, 512)
    .replace(/^\s*```.*$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, '')
    .replace(/[`*~]|__/g, '')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
}

export function nativeChatSubagentPreview(
  entry: NativeChatSubagentEntry,
  details: NativeChatSubagentDetails | undefined
): { model?: string; role?: string; tool?: string; reply?: string } {
  const { messages = [], live } = details ?? {}
  const sameRun = entry.startedAt === undefined || (live?.observedAt ?? 0) >= entry.startedAt
  const working = entry.state === 'working'
  const operation = working && sameRun && live?.membership === 'live' ? live.operation : undefined
  const toolBlocks: NativeChatBlock[] = []
  let model: string | undefined
  let reply: string | undefined
  for (const message of messages) {
    if (
      entry.startedAt !== undefined &&
      message.timestamp !== null &&
      message.timestamp < entry.startedAt
    ) {
      continue
    }
    if (message.role === 'assistant') {
      model = message.model?.trim() || model
      for (const block of message.blocks) {
        if (isTextBlock(block) && block.text.trim()) {
          reply = block.text
        }
      }
    }
    if (working && !operation) {
      for (const block of message.blocks) {
        if (isToolCallBlock(block) || isToolResultBlock(block)) {
          toolBlocks.push(block)
        }
      }
    }
  }
  let tool = operation
    ? [operation.toolName.trim(), operation.input?.trim()].filter(Boolean).join(': ')
    : undefined
  if (!tool && toolBlocks.length) {
    const pairs = pairToolBlocks(toolBlocks)
    for (let i = pairs.length - 1; i >= 0; i--) {
      const { call, result } = pairs[i]!
      if (call?.state === 'running' && !result) {
        tool = describeLatestToolCall(call)
        break
      }
    }
  }
  model ??= sameRun ? live?.model?.trim() || undefined : undefined
  const role = live?.agentType?.replace(/[-_]+/g, ' ').trim()
  reply = (sameRun && live?.lastMessage?.trim()) || reply
  return {
    model: model ? modelLabel(model) : undefined,
    role: role && role !== 'default' ? role.charAt(0).toUpperCase() + role.slice(1) : undefined,
    tool,
    reply: reply ? plainPreview(reply) || undefined : undefined
  }
}

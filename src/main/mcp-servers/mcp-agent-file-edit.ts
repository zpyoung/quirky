import { applyEdits, getNodeValue, modify, parseTree, type ParseError } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'
import { isDeepStrictEqual } from 'node:util'
import type { McpAgentConfigDeliveryAgent } from '../../shared/mcp-servers/mcp-servers'
import { removeJsonMcpServer, removeTomlMcpServer } from './agent-mcp-config-remove'

type Document = { root: Record<string, unknown>; entries: Record<string, unknown> }
export type AgentFileMcpBridge = {
  command: string
  args: string[]
  env: { QUIRKY_USER_DATA_PATH: string }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function readDocument(agent: McpAgentConfigDeliveryAgent, text: string): Document | null {
  try {
    if (agent === 'grok') {
      const root = parseToml(text)
      const entries = root.mcp_servers === undefined ? {} : asRecord(root.mcp_servers)
      return entries ? { root, entries } : null
    }
    const errors: ParseError[] = []
    const tree = parseTree(text, errors, { allowTrailingComma: true })
    if (!tree || errors.length > 0 || tree.type !== 'object') {
      return null
    }
    const blocks = (tree.children ?? []).filter(
      (property) => property.children?.[0]?.value === 'mcpServers'
    )
    const block = blocks[0]?.children?.[1]
    if (blocks.length > 1 || (block && block.type !== 'object')) {
      return null
    }
    const written = (block?.children ?? []).map((property) => property.children?.[0]?.value)
    if (new Set(written).size !== written.length || written.includes('__proto__')) {
      return null
    }
    const root = asRecord(getNodeValue(tree))
    const entries = block ? asRecord(getNodeValue(block)) : {}
    return root && entries ? { root, entries } : null
  } catch {
    return null
  }
}

export function agentMcpConfigHasName(
  agent: McpAgentConfigDeliveryAgent,
  text: string,
  name: string
): boolean | null {
  const read = readDocument(agent, text)
  return read ? Object.hasOwn(read.entries, name) : null
}

export function editManagedAgentMcpFile(input: {
  agent: McpAgentConfigDeliveryAgent
  source: string
  desired: ReadonlyMap<string, { name: string; entry: AgentFileMcpBridge }>
  owns: (key: string, entry: unknown) => boolean
}): { text: string; needsReview: boolean } | null {
  const isToml = input.agent === 'grok'
  const rootKey = isToml ? 'mcp_servers' : 'mcpServers'
  const original = readDocument(input.agent, input.source)
  if (!original) {
    return null
  }
  let text = input.source
  let needsReview = false
  const expected = new Map(Object.entries(original.entries))
  for (const [key, entry] of expected) {
    const target = input.desired.get(key)
    if (
      !input.owns(key, entry) ||
      (target && !expected.has(target.name) && isDeepStrictEqual(target.entry, entry))
    ) {
      continue
    }
    const removed = isToml
      ? removeTomlMcpServer(text, key)
      : removeJsonMcpServer(text, [rootKey], key)
    if (removed === null) {
      return null
    }
    text = removed
    expected.delete(key)
  }
  const eol = input.source.includes('\r\n') ? '\r\n' : '\n'
  for (const [key, { name, entry }] of input.desired) {
    if (expected.has(key)) {
      needsReview ||= !input.owns(key, expected.get(key))
      continue
    }
    if (expected.has(name)) {
      continue
    }
    if (isToml) {
      text += `${eol}[mcp_servers.${JSON.stringify(key)}]${eol}command = ${JSON.stringify(entry.command)}${eol}args = ${JSON.stringify(entry.args)}${eol}env = { QUIRKY_USER_DATA_PATH = ${JSON.stringify(entry.env.QUIRKY_USER_DATA_PATH)} }${eol}`
    } else {
      text = applyEdits(
        text,
        modify(text, [rootKey, key], entry, {
          formattingOptions: { insertSpaces: true, tabSize: 2, eol }
        })
      )
    }
    expected.set(key, entry)
  }
  const observed = readDocument(input.agent, text)
  if (!observed || !isDeepStrictEqual(observed.entries, Object.fromEntries(expected))) {
    return null
  }
  const unrelated = (root: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(root).filter(([key]) => key !== rootKey))
  return isDeepStrictEqual(unrelated(observed.root), unrelated(original.root))
    ? { text, needsReview }
    : null
}

// What one chat may read through Quirky. Every answer comes from what its workspace is granted at
// that moment: nothing here is remembered, so nothing here can outlive a grant.

import { createHash } from 'node:crypto'
import {
  GRANTED_READ_PREFIX,
  TOOL_SELECTION_LIMITS,
  type InvokeAnswer,
  type OfferedCapability,
  type OtherTool,
  type ToolSelectionTask,
  type WithheldCapability
} from '../../../shared/harness-bridge/tool-selection-contract'
import type { LanguageHost } from '../../language-navigation/language-lease'
import type { OwnershipSource } from '../../native-chat/change-ownership/ownership-source'
import type { TraceCollectionGate } from '../../trajectory-capture/trace-collection-gate'
import { authorizedResourceSource, type AuthorizedResourceCatalog } from './authorized-resources'
import { rankByWords } from './capability-search-rank'
import type { HarnessChat } from './harness-chat'
import type { ImpactProviderSource } from './impact-provider'

export type { HarnessChat } from './harness-chat'

const CAPABILITY_BYTES = 8 * 1024
const NAME_LENGTH = 64
const SHORT_DESCRIPTION = 160

export type GrantedCapability = {
  /** Names it within its source, and nothing more: a source checks the grant again on every read. */
  id: string
  /** What it belongs to, such as a plugin, and its own name there. */
  group: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Only a declared read is ever offered. */
  access: 'read' | 'write'
}

/** `complete` is false when something that might have offered more did not answer. */
type CapabilityListing = { capabilities: GrantedCapability[]; complete: boolean }

export type HarnessCapabilitySource = {
  /** Whether anything could be listed, answered without starting a plugin. */
  findable(chat: HarnessChat): Promise<boolean>
  /** `query` is null when the caller looks for names it already has. */
  list(
    chat: HarnessChat,
    search: { query: string | null; task: ToolSelectionTask | null },
    signal: AbortSignal
  ): Promise<CapabilityListing>
  read(
    chat: HarnessChat,
    id: string,
    input: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<InvokeAnswer>
}

/** Where a host's capabilities come from. A source that isn't there offers nothing. */
import type { AgentManifestResult } from '../../../shared/harness-bridge/harness-module-contracts'

export type { AgentManifestResult } from '../../../shared/harness-bridge/harness-module-contracts'

/** Resolves the agent-facing manifest for one chat, fresh on every ask. */
export type AgentManifestSource = (chat: HarnessChat) => Promise<AgentManifestResult>

export type HarnessCapabilitySources = {
  plugins: HarnessCapabilitySource | null
  resources?: AuthorizedResourceCatalog
  /** The effective agent manifest for a chat's project. Absent means explicitly unavailable. */
  agentManifest?: AgentManifestSource
  /** The plugin that knows what depends on a change. */
  impact?: ImpactProviderSource
  /** The plugin that knows who owns what a change touches. */
  ownership?: OwnershipSource
  /** The language servers this host's plugins use too. */
  languages?: LanguageHost
  /** Says whether a chat's activity is collected. Without it none is. */
  traces?: TraceCollectionGate
}

type Named = OfferedCapability & Pick<GrantedCapability, 'access'>
type Found = {
  capabilities: OfferedCapability[]
  withheld: WithheldCapability[]
  /** Reads to ask for by name, when the words matched nothing. */
  others: OtherTool[]
  complete: boolean
}

function toolName({ group, name }: GrantedCapability, id: string, taken: boolean): string {
  const plain = `${GRANTED_READ_PREFIX}${group}__${name}`.replaceAll(/[^A-Za-z0-9_-]/g, '_')
  if (!taken && plain.length <= NAME_LENGTH) {
    return plain
  }
  const suffix = `_${createHash('sha256').update(id).digest('hex').slice(0, 8)}`
  return plain.slice(0, NAME_LENGTH - suffix.length) + suffix
}

/** Two that would share a name both get a longer one, so neither depends on which came first. */
function named(entries: readonly (GrantedCapability & { source: string })[]): Named[] {
  const uses = new Map<string, number>()
  for (const entry of entries) {
    const plain = toolName(entry, entry.id, false)
    uses.set(plain, (uses.get(plain) ?? 0) + 1)
  }
  return entries.map((entry) => {
    const { description, inputSchema, access } = entry
    const taken = (uses.get(toolName(entry, entry.id, false)) ?? 0) > 1
    return {
      id: `${entry.source}:${entry.id}`,
      name: toolName(entry, entry.id, taken),
      description,
      inputSchema,
      access
    }
  })
}

/** What fits into one answer; the rest is named rather than dropped silently. */
function offered(
  entries: readonly Named[],
  limit: number
): Pick<Found, 'capabilities' | 'withheld'> {
  const capabilities: OfferedCapability[] = []
  const withheld: WithheldCapability[] = []
  let left: number = TOOL_SELECTION_LIMITS.answerBytes
  for (const { access, ...capability } of entries) {
    const bytes = Buffer.byteLength(JSON.stringify(capability))
    if (access !== 'read') {
      withheld.push({ name: capability.name, reason: 'makes-changes' })
    } else if (bytes > CAPABILITY_BYTES || bytes > left) {
      withheld.push({ name: capability.name, reason: 'too-large' })
    } else if (capabilities.length < limit) {
      capabilities.push(capability)
      left -= bytes
    }
  }
  return { capabilities, withheld: withheld.slice(0, limit) }
}

export class ChatCapabilities {
  private readonly sources: ReadonlyMap<string, HarnessCapabilitySource>

  constructor(
    readonly chat: HarnessChat,
    { plugins, resources }: HarnessCapabilitySources,
    private readonly log: (message: string, error?: unknown) => void
  ) {
    this.sources = new Map([
      ...(plugins ? [['plugin', plugins] as const] : []),
      ...(resources ? [['resource', authorizedResourceSource(resources)] as const] : [])
    ])
  }

  async findable(): Promise<boolean> {
    const answers = await Promise.allSettled(
      [...this.sources.values()].map((source) => source.findable(this.chat))
    )
    return answers.some((answer) => answer.status === 'fulfilled' && answer.value)
  }

  async find(query: string, task: ToolSelectionTask | null, signal: AbortSignal): Promise<Found> {
    const { entries, complete } = await this.list({ query, task }, signal)
    const matches = rankByWords(query, entries)
    const others = matches.length > 0 ? [] : entries.filter(({ access }) => access === 'read')
    return {
      ...offered(matches, TOOL_SELECTION_LIMITS.found),
      others: others.slice(0, TOOL_SELECTION_LIMITS.others).map(({ name, description }) => ({
        name,
        description: description.slice(0, SHORT_DESCRIPTION)
      })),
      complete
    }
  }

  /** The ones of `names` that may still be read. One left out proves nothing unless `complete`. */
  async stillOffered(
    names: ReadonlySet<string>,
    signal: AbortSignal
  ): Promise<Pick<Found, 'capabilities' | 'complete'>> {
    if (names.size === 0) {
      return { capabilities: [], complete: true }
    }
    const { entries, complete } = await this.list({ query: null, task: null }, signal)
    const wanted = entries.filter(({ name }) => names.has(name))
    return { capabilities: offered(wanted, names.size).capabilities, complete }
  }

  async read(
    id: string,
    input: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<InvokeAnswer> {
    const [prefix = ''] = id.split(':', 1)
    const source = this.sources.get(prefix)
    return source
      ? source.read(this.chat, id.slice(prefix.length + 1), input, signal)
      : { kind: 'refused', reason: 'not-granted' }
  }

  private async list(
    search: Parameters<HarnessCapabilitySource['list']>[1],
    signal: AbortSignal
  ): Promise<{ entries: Named[]; complete: boolean }> {
    const answers = await Promise.allSettled(
      [...this.sources].map(async ([source, { list }]) => {
        const { capabilities, complete } = await list(this.chat, search, signal)
        return { complete, entries: capabilities.map((entry) => ({ ...entry, source })) }
      })
    )
    for (const answer of answers) {
      if (answer.status === 'rejected') {
        this.log('A source of capabilities did not answer', answer.reason)
      }
    }
    return {
      entries: named(
        answers.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value.entries : []))
      ),
      complete: answers.every((answer) => answer.status === 'fulfilled' && answer.value.complete)
    }
  }
}

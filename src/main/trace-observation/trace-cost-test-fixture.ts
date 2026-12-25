import type {
  TrajectoryBody,
  TrajectoryContext,
  TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'

type Request = NonNullable<TrajectoryContext['request']>
type Usage = Extract<TrajectoryBody, { type: 'usage' }>

export const CHAT = { project: 'project', host: 'host', session: 'chat' }
export const LISTED_MODEL = { provider: 'anthropic', id: 'claude-sonnet-4-5' }

const unknown = (reason: string) => ({ unknown: reason })

type Place = { attempt?: string; turn?: string | null; branch?: string | null; session?: string }

/** One event of a chat. `sequence` orders it, and gives it an ID and a time. */
export function costEvent(
  sequence: number,
  body: TrajectoryBody,
  { attempt = 'attempt', turn = 'turn-1', branch = null, session = CHAT.session }: Place = {},
  fields: Partial<
    Pick<TrajectoryEvent, 'id' | 'revision' | 'parentSpan' | 'span' | 'context' | 'coverage'>
  > = {}
): TrajectoryEvent {
  return {
    version: 1,
    id: `event-${sequence}`,
    revision: 1,
    source: { id: 'source', epoch: 'epoch', sequence },
    observedAt: new Date(Date.UTC(2026, 11, 25) + sequence * 1000).toISOString(),
    scope: { ...CHAT, session, objectiveRevision: null, run: session, attempt, branch, turn },
    actor: { kind: 'agent', id: null },
    span: `span-${sequence}`,
    parentSpan: null,
    provenance: { producer: 'pi-bolt', producerVersion: '1.7.2', basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] },
    ...fields,
    ...body
  }
}

/** Tokens as a ledger has them: what was sent fresh, sent back, read from and written to the cache. */
export const usageBody = (
  sequence: number,
  [fresh, output, cacheRead, cacheWrite]: [number, number, number, number],
  more: Partial<Usage> = {}
): Usage => ({
  type: 'usage',
  inference: `request-${sequence}`,
  model: LISTED_MODEL,
  retryOf: null,
  charge: 'new',
  tokens: {
    input: fresh + cacheRead + cacheWrite,
    output,
    cacheRead,
    cacheWrite,
    reasoning: unknown('not_reported')
  },
  cost: unknown('not_reported'),
  ...more
})

/** What marks a running total that a final one replaces. */
export const IN_PROGRESS = {
  coverage: { status: 'partial', missing: ['request_in_progress'] }
} satisfies Partial<TrajectoryEvent>

export const NO_USAGE: Usage['tokens'] = {
  input: unknown('not_reported'),
  output: unknown('not_reported'),
  cacheRead: unknown('not_reported'),
  cacheWrite: unknown('not_reported'),
  reasoning: unknown('not_reported')
}

export type Prompt = {
  tools?: [whole: string, set: string]
  system?: [whole: string, undated: string]
  pins?: string
  compaction?: string
  /** The conversation up to and including each message. */
  said: string[]
}

/** What an adapter says of a request that holds `prompt`, sent after one that held `before`. */
export function requestContext(prompt: Prompt, before?: Prompt, evicted: string[] = []) {
  const { tools = ['tools', 'tool-set'], system = ['system', 'system-undated'], said } = prompt
  const segments: Request['segments'] = [
    { part: 'tools', fingerprint: tools[0], loose: tools[1], characters: 4000 },
    { part: 'system', fingerprint: system[0], loose: system[1], characters: 2000 },
    ...(prompt.pins ? [{ part: 'pins', fingerprint: prompt.pins, characters: 400 } as const] : []),
    ...(prompt.compaction
      ? [{ part: 'compaction', fingerprint: prompt.compaction, characters: 800 } as const]
      : []),
    { part: 'conversation', fingerprint: said.at(-1) ?? 'nothing', characters: said.length * 100 }
  ]
  const changedAt = said.findIndex((print, at) => print !== before?.said[at])
  const messages = changedAt === -1 ? said.length : changedAt
  const context: TrajectoryContext = {
    version: 1,
    request: {
      segments,
      messages: said.length,
      shared: before
        ? { with: before.said.at(-1) ?? 'nothing', messages, characters: messages * 100 }
        : unknown('first_request'),
      evicted
    }
  }
  return { context }
}

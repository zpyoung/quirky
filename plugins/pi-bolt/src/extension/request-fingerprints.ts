// Says what stood in each model request as keyed fingerprints and sizes, in the order a provider
// reads it, so a lost cache hit can be compared with what changed. No text leaves this file.

import type { TrajectoryContext } from '@quirky/plugin-sdk/trajectory'
import { textDigest, trajectoryFingerprint } from '@quirky/plugin-sdk/trajectory-fingerprint'
import { withoutCacheMarks } from './cached-request'
import { RECALL_TOOL } from './output-shortening'
import { member, text } from './pi-event-values'
import { requestPieces } from './request-parts'
import { toolResults } from './request-tool-results'
import { textWithoutTimes } from './text-times'

type RequestContext = NonNullable<TrajectoryContext['request']>
type Segment = RequestContext['segments'][number]
/** The conversation up to and including each message. */
type Conversation = { prints: string[]; lengths: number[] }
type Pending = { conversation: Conversation; context: RequestContext }

/** Most entries in any list an event carries. */
const LISTED = 16
const PINS = /<quirky-context>[\s\S]*?<\/quirky-context>/
/** Whether a message says anything once the pins are out of it. */
const HAS_CONTENT = /"(?:text|content|data|url|image_url)":"[^"]/
const SHORTENED = new RegExp(
  `^\\[(?:Shortened|Left out): [^\\n]*${RECALL_TOOL} with operation "([a-f0-9]{16})"`
)

/** What the model is told to ask for to read an output back. `revision` is the digest of its text. */
export const outputOperation = (toolCallId: string, revision: string): string =>
  textDigest(`${toolCallId}\n${revision}`).slice(0, 16)

/** The one name of a tool's output: where it is read, where a request leaves it out, and where it is
 *  read back. */
export const outputPrint = (key: string, operation: string): string =>
  trajectoryFingerprint(key, 'output', operation)

export class PiRequestFingerprints {
  private previous: Conversation | null = null
  private pending: Pending | null = null
  private summary: string | null = null
  private readonly evicted = new Set<string>()

  constructor(private readonly key: string) {}

  /** Requests may have gone by unseen, so the next one is compared with none. */
  forget(): void {
    this.previous = null
    this.pending = null
  }

  /** The conversation Pi is about to send, where a compaction still has a role of its own. */
  conversation(messages: readonly object[]): void {
    const compaction = messages.findLast(
      (message) => member(message, 'role') === 'compactionSummary'
    )
    this.summary = compaction ? (text(member(compaction, 'summary')) ?? '') : null
  }

  sending(payload: unknown): void {
    const { instructions, tools, conversation } = requestPieces(payload, { onlyLeading: true })
    const listed = tools.map((tool) => withoutCacheMarks(tool))
    const messages = conversation.map((message) => withoutCacheMarks(message))
    const pins = PINS.exec(messages[0] ?? '')?.[0]
    if (pins !== undefined) {
      const rest = messages[0]?.replace(pins, '') ?? ''
      messages.splice(0, 1, ...(HAS_CONTENT.test(rest) ? [rest] : []))
    }
    const said = this.chained(messages)
    const segments: Segment[] = []
    const add = (part: Segment['part'], whole: string, loose?: string) => {
      segments.push({
        part,
        fingerprint: this.print(part, whole),
        ...(loose === undefined ? {} : { loose: this.print(`${part}-loose`, loose) }),
        characters: whole.length
      })
    }
    if (listed.length > 0) {
      add('tools', listed.join('\n'), listed.toSorted().join('\n'))
    }
    if (instructions.length > 0) {
      const undated = withoutCacheMarks(instructions, (part) =>
        typeof part === 'string' ? textWithoutTimes(part) : part
      )
      add('system', withoutCacheMarks(instructions), undated)
    }
    if (pins !== undefined) {
      add('pins', pins)
    }
    if (this.summary !== null) {
      add('compaction', this.summary)
    }
    const whole = said.prints.at(-1)
    if (whole !== undefined) {
      segments.push({
        part: 'conversation',
        fingerprint: whole,
        characters: said.lengths.at(-1) ?? 0
      })
    }
    this.pending = {
      conversation: said,
      context: {
        segments,
        messages: messages.length,
        shared: this.shared(said),
        evicted: this.newlyShortened(payload)
      }
    }
  }

  /** The request that the model now answers, or undefined for one that went by unseen. */
  answered(): RequestContext | undefined {
    const { pending } = this
    this.pending = null
    if (pending) {
      this.previous = pending.conversation
      pending.context.evicted.forEach((output) => this.evicted.add(output))
    }
    return pending?.context
  }

  private print(kind: string, value: string): string {
    return trajectoryFingerprint(this.key, `context-${kind}`, value)
  }

  private chained(messages: readonly string[]): Conversation {
    const prints: string[] = []
    const lengths: number[] = []
    for (const message of messages) {
      prints.push(this.print('conversation', `${prints.at(-1) ?? ''}\n${message}`))
      lengths.push((lengths.at(-1) ?? 0) + message.length)
    }
    return { prints, lengths }
  }

  private shared({ prints, lengths }: Conversation): RequestContext['shared'] {
    const whole = this.previous?.prints.at(-1)
    if (!this.previous || whole === undefined) {
      return { unknown: 'first_request' }
    }
    const { previous } = this
    const changedAt = prints.findIndex((print, at) => print !== previous.prints[at])
    const messages = changedAt === -1 ? prints.length : changedAt
    return { with: whole, messages, characters: lengths[messages - 1] ?? 0 }
  }

  private newlyShortened(payload: unknown): string[] {
    const shortened = toolResults(payload).flatMap((result) => {
      const operation = SHORTENED.exec(result.text ?? '')?.[1]
      return operation === undefined ? [] : [outputPrint(this.key, operation)]
    })
    // The rest is told with the next request.
    return [...new Set(shortened)].filter((output) => !this.evicted.has(output)).slice(0, LISTED)
  }
}

import { defineHarnessModule, type HarnessModule } from '@quirky/plugin-sdk/harness-bridge'
import { cachedParts, hasCacheMarks, worthShortening } from './cached-request'
import {
  piOutputs,
  RECALL_TOOL,
  shortenedOutputs,
  shortenedText,
  type PiOutput,
  type ShortenedOutput
} from './output-shortening'
import { member, text } from './pi-event-values'
import { recallTool } from './recall-tool'
import { outputOperation } from './request-fingerprints'
import { hasProviderCompaction, toolResults, withToolResults } from './request-tool-results'
import { sha256 } from './text-digest'

type Bridge = Parameters<HarnessModule<'shorter-output'>['start']>[0]

/** Pi waits for this, so a slow host means whole output, not a slow chat. */
const KEEP_MS = 2_000
/** Fits a message of the bridge with every other field. */
const PART_BYTES = 44 * 1024
const CHARACTERS_PER_TOKEN = 4
/** Mistral's results of failed calls start with this, and some builds trim them. */
const ERROR_PREFIX = '[tool error] '
const isSameText = (sent: string | null, text: string): boolean =>
  sent === text || [text.trim(), ERROR_PREFIX + text.trim()].includes(sent?.trim() ?? '')
/** What a provider answers to a request it can't read, but not to one that is too long. */
const REFUSED = /\b(?:400|422)\b|invalid[_ ]?(?:request|argument)/i
const TOO_LONG = /too (?:long|large|many)|context|maximum|exceed/i
/** Pi repeats a request whose error says this. The provider's own words stay in front. */
const SENT_AGAIN =
  ' (Quirky had shortened older tool output in this request, so it is sent again unchanged. You can retry your request.)'

type Reduced = {
  /** `refused` until the whole request has shown whose fault that was; `off` when it was ours. */
  state: 'on' | 'refused' | 'off'
  /** What stands in place of an output, the same in every request from the first one on. */
  texts: Map<string, { note: string; reason: ShortenedOutput['reason'] }>
  /** What the host has, with the revision it was told replaced it. */
  kept: Map<string, string | null>
  /** The last request, as a cache holds it. */
  sent: string[]
  wasShortened: boolean
  reported: string
}

type Named = ShortenedOutput & { operation: string; revision: string; at: number; message: number }

/** Cuts a text where a message of the bridge ends. */
function partsOf(whole: string): string[] {
  if (new TextEncoder().encode(JSON.stringify(whole)).byteLength <= PART_BYTES) {
    return [whole]
  }
  const middle = whole.length / 2
  const isPair = /[\uD800-\uDBFF]/.test(whole.charAt(Math.floor(middle) - 1))
  const at = Math.floor(middle) + (isPair ? 1 : 0)
  return [...partsOf(whole.slice(0, at)), ...partsOf(whole.slice(at))]
}

/** Names each output by its call and text, and finds it in the request. */
async function inRequest(payload: unknown, outputs: readonly PiOutput[]): Promise<Named[]> {
  const results = toolResults(payload)
  const planned = new Map(shortenedOutputs(outputs).map((output) => [output.toolCallId, output]))
  const found: Named[] = []
  let next = 0
  for (const output of outputs) {
    // Both lists are in order, and Pi can leave a result out of a request.
    const at = results.findIndex(
      (result, index) =>
        index >= next &&
        (result.name === null || result.name === output.tool) &&
        isSameText(result.text, output.text)
    )
    const result = results[at]
    if (!result) {
      continue
    }
    next = at + 1
    const shortened = planned.get(output.toolCallId)
    if (shortened) {
      const revision = await sha256(output.text)
      const operation = outputOperation(output.toolCallId, revision)
      found.push({ ...shortened, operation, revision, at, message: result.message })
    }
  }
  return found
}

class ShorterOutput {
  private terms = { nativeCompaction: false, signedCompaction: false }

  constructor(
    private readonly bridge: Bridge,
    private readonly reduced: Reduced
  ) {}

  async connected(): Promise<void> {
    this.showStanding()
    this.terms = await this.bridge.request('terms', {})
  }

  private showStanding(): void {
    this.bridge.showStatus(
      this.reduced.state === 'off'
        ? 'Shorter output is off: the provider refused a shortened request'
        : null
    )
  }

  /** Forgets the last request, since others were sent while the module was off. */
  forget(): void {
    this.reduced.sent = []
    this.reduced.wasShortened = false
  }

  /** The request to send in place of `payload`, or nothing to send that. */
  async request(
    payload: unknown,
    messages: readonly unknown[],
    workspace: string,
    windowTokens: number | null
  ): Promise<unknown> {
    const { reduced } = this
    const wasShortened = reduced.wasShortened
    reduced.wasShortened = false
    const isOurs =
      reduced.state === 'on' && this.isRecallable() && this.isQualified(payload, messages)
    const outputs = isOurs ? await inRequest(payload, piOutputs(messages, workspace)) : []
    const chosen = await this.keptOnHost(this.chosen(payload, outputs, windowTokens))
    const texts = new Map(chosen.map(({ at, shorter }) => [at, shorter]))
    const next = texts.size > 0 ? withToolResults(payload, texts) : null
    if (next === null) {
      reduced.sent = cachedParts(payload)
      if (wasShortened) {
        this.report(0, 0, false)
      }
      return undefined
    }
    reduced.texts = new Map(
      chosen.map(({ operation, note, said }) => [operation, { note, reason: said }])
    )
    reduced.sent = cachedParts(next)
    reduced.wasShortened = true
    this.report(
      chosen.length,
      chosen.reduce((sum, { text: whole, shorter }) => sum + whole.length - shorter.length, 0),
      false
    )
    return next
  }

  /** Whether the model can read an original back with the tool of this module. */
  private isRecallable(): boolean {
    const { bridge } = this
    return [bridge.offeredTools(), bridge.tools.getActiveTools()].every((names) =>
      names.includes(RECALL_TOOL)
    )
  }

  /** Whether this build was shown to handle the compaction a conversation has been through. */
  private isQualified(payload: unknown, messages: readonly unknown[]): boolean {
    const { nativeCompaction, signedCompaction } = this.terms
    const isCompacted = messages.some((message) => member(message, 'role') === 'compactionSummary')
    return (
      (nativeCompaction || !isCompacted) && (signedCompaction || !hasProviderCompaction(payload))
    )
  }

  /** What goes out shorter: all that already did, and what is worth its cost to the cache. */
  private chosen(payload: unknown, outputs: readonly Named[], windowTokens: number | null) {
    const { texts, sent } = this.reduced
    const results = toolResults(payload)
    const shorter = outputs.flatMap((output) => {
      const { operation, text: whole, at } = output
      const isMarked =
        results[at]?.text?.startsWith(ERROR_PREFIX) && !whole.startsWith(ERROR_PREFIX)
      const last = texts.get(operation)
      // Going back in the chat can take away the newer read that a note points to.
      const isTrue = last && (last.reason !== 'superseded' || output.reason === 'superseded')
      const note = isTrue ? last.note : shortenedText(output, output)
      const said = isTrue ? last.reason : output.reason
      return note === null
        ? []
        : [{ ...output, note, said, shorter: isMarked ? ERROR_PREFIX + note : note }]
    })
    const earlier = shorter.filter(({ operation }) => texts.has(operation))
    const base = withToolResults(
      payload,
      new Map(earlier.map(({ at, shorter: next }) => [at, next]))
    )
    const added = worthShortening(
      shorter
        .filter(({ operation }) => !texts.has(operation))
        .map((output) => ({ ...output, saved: output.text.length - output.shorter.length })),
      cachedParts(base ?? payload),
      { sent, hasMarks: hasCacheMarks(payload) },
      windowTokens && windowTokens * CHARACTERS_PER_TOKEN
    )
    return [...earlier, ...added]
  }

  /** Those of `outputs` whose original the host has, now or already. */
  private async keptOnHost<Output extends Named>(outputs: readonly Output[]): Promise<Output[]> {
    const { kept } = this.reduced
    const until = Date.now() + KEEP_MS
    for (const { operation, tool, path, revision, newer, text: whole } of outputs) {
      const supersededBy = newer && (await sha256(newer.text))
      if (kept.get(operation) === supersededBy) {
        continue
      }
      const parts = partsOf(whole)
      try {
        for (const [part, piece] of parts.entries()) {
          const { kept: isKept } = await this.bridge.request(
            'keep',
            {
              operation,
              tool,
              path: tool === 'read' ? path : null,
              revision,
              supersededBy,
              part,
              parts: parts.length,
              text: piece
            },
            { timeoutMs: Math.max(1, until - Date.now()) }
          )
          if (isKept) {
            kept.set(operation, supersededBy)
          }
        }
      } catch {
        // The host can't be reached, so what it doesn't have yet is sent whole.
        break
      }
    }
    return outputs.filter(({ operation }) => kept.has(operation))
  }

  /** What to add to the error of a reply, when the whole request deserves a try. */
  replied(message: unknown): string | null {
    const { reduced } = this
    if (member(message, 'role') !== 'assistant') {
      return null
    }
    const stopReason = member(message, 'stopReason')
    const error = text(member(message, 'errorMessage')) ?? ''
    const isRefused = stopReason === 'error' && REFUSED.test(error) && !TOO_LONG.test(error)
    if (reduced.state === 'refused') {
      if (isRefused) {
        reduced.state = 'on'
      } else if (stopReason !== 'error' && stopReason !== 'aborted') {
        reduced.state = 'off'
        this.showStanding()
        this.report(0, 0, true)
      }
      return null
    }
    if (reduced.state === 'on' && reduced.wasShortened && isRefused) {
      reduced.state = 'refused'
      return SENT_AGAIN
    }
    return null
  }

  private report(outputs: number, characters: number, stopped: boolean): void {
    const report = { outputs, characters, stopped }
    const key = JSON.stringify(report)
    if (key !== this.reduced.reported) {
      this.reduced.reported = key
      this.bridge.report('request-shortened', report)
    }
  }
}

/** Sends long logs and outdated reads shorter. Quirky keeps each original for the model to read back,
 *  and the saved conversation keeps them too: only the request changes. */
export const shorterOutput = defineHarnessModule({
  id: 'shorter-output',
  start(bridge) {
    let workspace = ''
    /** The conversation behind the request being built; null for a request that has none. */
    let building: readonly unknown[] | null = null
    const shorter = new ShorterOutput(
      bridge,
      bridge.keep<Reduced>(() => ({
        state: 'on',
        texts: new Map(),
        kept: new Map(),
        sent: [],
        wasShortened: false,
        reported: ''
      }))
    )
    bridge.offerTool(recallTool(bridge, () => workspace))
    bridge.onConnected(() => shorter.connected())
    bridge.onTurnedOff(() => {
      building = null
      shorter.forget()
    })

    bridge.hook('context', ({ messages }) => {
      building = messages
    })
    bridge.hook('before_provider_request', ({ payload }, run) => {
      workspace = run.workspace
      const messages = building
      building = null
      return messages ? shorter.request(payload, messages, workspace, run.windowTokens) : undefined
    })
    bridge.hook('message_end', ({ message }) => {
      const added = shorter.replied(message)
      return added === null
        ? undefined
        : {
            message: {
              ...message,
              errorMessage: `${text(member(message, 'errorMessage'))}${added}`
            }
          }
    })
  }
})

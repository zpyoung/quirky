import { z } from 'zod'
import {
  normalizeAttemptCommand,
  normalizeFailureOutput
} from '../../packages/plugin-sdk/attempt-history'
import {
  createProgressObserver,
  type ProgressFinding,
  type ProgressMatchEvent,
  type ProgressObserver
} from '../../packages/plugin-sdk/progress-matcher'
import { sha256 } from '../../shared/sha256'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { piRpcToolEventSchema, type PiRpcToolEvent } from './rpc-protocol'

const OPEN_LIMIT = 1024
const EVENT_LIMIT = 512
const TEXT_LIMIT = 20_000
const ARGS_LIMIT = 8_192

const resultSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() }))
})

type OpenCall = {
  ordinal: number
  kind: ProgressMatchEvent['kind']
  command: string
  input: string | null
  pathDigest: string | null
  approach: string | null
  intent: ProgressMatchEvent['intent']
}

function digest(value: string): string {
  return Array.from(sha256(new TextEncoder().encode(value)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? ''
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stable(entry)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(',')}}`
}

function argsRecord(args: unknown): Record<string, unknown> {
  return typeof args === 'object' && args !== null && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : {}
}

function textOf(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  return typeof value === 'string' && value !== '' ? value : null
}

function resultText(result: unknown): string {
  const content = resultSchema.safeParse(result)
  const text = content.success
    ? content.data.content
        .flatMap((block) => (block.text === undefined ? [] : [block.text]))
        .join('\n')
    : (JSON.stringify(result) ?? '')
  return text.slice(0, TEXT_LIMIT)
}

function kindOf(toolName: string): ProgressMatchEvent['kind'] {
  if (toolName === 'read') {
    return 'read'
  }

  if (toolName === 'edit' || toolName === 'write') {
    return 'edit'
  }

  if (toolName === 'Agent') {
    return 'delegate'
  }

  if (toolName === 'grep' || toolName === 'find' || toolName === 'ls') {
    return 'investigation'
  }

  return 'command'
}

/**
 * Observation-only stall detection over one Pi session's tool calls (FAB-53). It digests tool
 * inputs and results in passing, keeps nothing raw, and has no way to steer, stop or start the
 * agent: its only outputs are matcher findings a reader can inspect. Off unless a session opts
 * in; identical retries, unchanged rereads and overlapping delegation are visible here, while
 * shell-side edits and check outcomes are not, which the matcher reports as coverage gaps.
 */
export class PiRpcProgressObserver {
  private readonly open = new Map<string, OpenCall>()
  private readonly recent: ProgressMatchEvent[] = []
  private ordinal = 0
  private objective = 0

  constructor(
    private readonly sessionId: string,
    private readonly matcher: ProgressObserver = createProgressObserver()
  ) {}

  private scope(): string {
    return digest(`pi-progress:${this.sessionId}:${this.objective}`)
  }

  /** A new user request is a new objective window; earlier findings stay inspectable. */
  newObjective(): void {
    this.objective += 1
  }

  findings(): ProgressFinding[] {
    return this.matcher.findings()
  }

  /** The sanitized events fed to the matcher, newest last, bounded. Evidence, never raw input. */
  events(): ProgressMatchEvent[] {
    return this.recent.map((event) => ({ ...event }))
  }

  tool(frame: JsonlRpcRecord, at: number): void {
    try {
      const parsed = piRpcToolEventSchema.safeParse(frame)
      if (!parsed.success) {
        return
      }

      if (parsed.data.type === 'tool_execution_start') {
        this.started(parsed.data, at)
      } else if (parsed.data.type === 'tool_execution_end') {
        this.ended(parsed.data, at)
      }
    } catch {
      // Observation must never break the chat it watches.
    }
  }

  private emit(event: ProgressMatchEvent): void {
    this.recent.push(event)
    if (this.recent.length > EVENT_LIMIT) {
      this.recent.shift()
    }

    this.matcher.observe(event)
  }

  private gap(at: number): void {
    this.emit({
      id: `pi-gap-${++this.ordinal}`,
      kind: 'gap',
      scope: this.scope(),
      actor: 'host',
      at,
      attempt: null,
      input: null,
      command: null,
      approach: null,
      outcome: 'unknown',
      errorSignature: null,
      materialChange: null,
      checkDelta: 'unknown',
      costUsd: null,
      intent: null,
      phase: null
    })
  }

  private opened(event: PiRpcToolEvent): OpenCall {
    const args = argsRecord(event.args)
    const kind = kindOf(event.toolName)
    const stableArgs = stable(event.args).slice(0, ARGS_LIMIT)
    const path = textOf(args, 'path')
    const pathDigest = path === null ? null : digest(path)
    let command = digest(`${event.toolName}\n${stableArgs}`)
    let input: string | null = pathDigest
    if (kind === 'command' && event.toolName === 'bash') {
      const shell = textOf(args, 'command')
      if (shell !== null) {
        command = digest(normalizeAttemptCommand(shell))
      }

      const cwd = textOf(args, 'cwd')
      input = cwd === null ? null : digest(cwd)
    }
    if (kind === 'read') {
      command = digest(stable([event.toolName, path, args.offset ?? null, args.limit ?? null]))
    }
    let approach: string | null = null
    if (kind === 'edit') {
      const patch = args.edits ?? args.content ?? args.text ?? stableArgs
      approach = digest(stable(patch).slice(0, ARGS_LIMIT))
      command = digest(stable([event.toolName, pathDigest, approach]))
    }
    let intent: ProgressMatchEvent['intent'] = null
    if (kind === 'delegate') {
      const label = `${textOf(args, 'description') ?? ''} ${textOf(args, 'subagent_type') ?? ''}`
      intent = /review/i.test(label) ? 'review' : 'implementation'
      input = digest(label.trim() === '' ? stableArgs : label)
    }
    if (input === null && kind === 'command' && event.toolName !== 'bash') {
      const target = textOf(args, 'path') ?? textOf(args, 'cwd') ?? textOf(args, 'file')
      input = target === null ? null : digest(`${event.toolName}:${target}`)
    }
    return { ordinal: ++this.ordinal, kind, command, input, pathDigest, approach, intent }
  }

  private started(event: PiRpcToolEvent, at: number): void {
    if (this.open.size >= OPEN_LIMIT && !this.open.has(event.toolCallId)) {
      const oldest = this.open.keys().next().value
      if (oldest !== undefined) {
        this.open.delete(oldest)
      }

      this.gap(at)
    }
    const call = this.opened(event)
    this.open.set(event.toolCallId, call)
    if (call.kind === 'delegate') {
      this.emit({
        id: `pi-${this.objective}-${call.ordinal}`,
        kind: 'delegate',
        scope: this.scope(),
        actor: 'agent',
        at,
        attempt: `${this.objective}:${call.ordinal}`,
        input: call.input,
        command: call.command,
        approach: null,
        outcome: 'unknown',
        errorSignature: null,
        materialChange: null,
        checkDelta: 'unknown',
        costUsd: null,
        intent: call.intent,
        phase: 'start'
      })
    }
  }

  private ended(event: PiRpcToolEvent, at: number): void {
    const call = this.open.get(event.toolCallId)
    this.open.delete(event.toolCallId)
    const failed = event.isError === true
    const text = resultText(event.result)
    const base: ProgressMatchEvent = {
      id: `pi-${this.objective}-${call?.ordinal ?? ++this.ordinal}`,
      kind: call?.kind ?? kindOf(event.toolName),
      scope: this.scope(),
      actor: 'agent',
      at,
      attempt: `${this.objective}:${call?.ordinal ?? this.ordinal}`,
      input: call?.input ?? null,
      command: call?.command ?? digest(event.toolName),
      approach: call?.approach ?? null,
      outcome: failed ? 'failed' : 'succeeded',
      errorSignature: failed ? digest(normalizeFailureOutput(text)) : null,
      materialChange: null,
      checkDelta: 'unknown',
      costUsd: null,
      intent: call?.intent ?? null,
      phase: null
    }
    if (base.kind === 'delegate') {
      this.emit({ ...base, phase: 'complete', outcome: failed ? 'failed' : 'succeeded' })
      return
    }
    if (base.kind === 'read' && call) {
      const revision = digest(text)
      this.emit({
        ...base,
        input: digest(`${call.pathDigest ?? ''}:${revision}`),
        approach: revision,
        materialChange: false
      })
      return
    }
    if (base.kind === 'edit') {
      this.emit({ ...base, materialChange: !failed })
      return
    }
    this.emit({ ...base, materialChange: failed ? false : null })
  }
}

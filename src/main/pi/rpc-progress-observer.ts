import { z } from 'zod'
import {
  normalizeAttemptCommand,
  normalizeFailureOutput
} from '../../packages/plugin-sdk/attempt-history'
import {
  createProgressObserver,
  type ProgressFinding,
  type ProgressMatchEvent,
  type ProgressMatchResult,
  type ProgressObserver
} from '../../packages/plugin-sdk/progress-matcher'
import { sha256 } from '../../shared/sha256'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { piRpcToolEventSchema, type PiRpcToolEvent } from './rpc-protocol'
import { TRAJECTORY_INSPECTION_TOOLS } from './rpc-progress-summary'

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
export type PiRpcProgressObserverOptions = {
  /** Called after each observed event, so a reader can publish the current summary. Text only. */
  onEvent?: () => void
  /** The session workspace: where a bash call runs when it names no cwd. Null when truly unknown. */
  workspacePath?: string | null
  matcher?: ProgressObserver
  /** Says a finding in plain words on the existing activity surface. Text only; it cannot steer. */
  announce?: (text: string) => void
  /**
   * Read before every frame: while it says off, nothing is digested or retained, and turning
   * back on starts from an empty window instead of stale history. Absent means always on.
   */
  enabled?: () => boolean
  /** Called on every revoke re-read, so guidance-mode changes invalidate reservations. */
  onModeChanged?: () => void
  /**
   * Elapsed ms without a verified gain before the matcher reports time-without-gain.
   * Absent or null keeps that pattern off: cost is not measured per tool call on this path,
   * so a hit stays low-confidence with cost and check-delta named missing, display only.
   */
  unverifiedMs?: number | null
}

const STALL_TEXT: Record<ProgressFinding['pattern'], string> = {
  'identical-failure-retry':
    'Observation: the same command keeps failing the same way. No action taken.',
  'unchanged-read':
    'Observation: the same content was read again without changes. No action taken.',
  alternation:
    'Observation: work keeps switching back and forth between approaches. No action taken.',
  'spend-without-gain':
    'Observation: time or spend is growing without a verified gain. No action taken.',
  'overlapping-delegation':
    'Observation: overlapping delegations are running on the same input. No action taken.',
  regression: 'Observation: the result got worse after a gain. No action taken.'
}

function normalizeDir(dir: string): string {
  return dir.length > 1 ? dir.replace(/\/+$/, '') : dir
}

export class PiRpcProgressObserver {
  private readonly open = new Map<string, OpenCall>()
  private readonly recent: ProgressMatchEvent[] = []
  private readonly announced = new Set<string>()
  private readonly onEvent: (() => void) | undefined
  private readonly onModeChanged: (() => void) | undefined
  private readonly matcher: ProgressObserver
  private readonly workspacePath: string | null
  private readonly announce: ((text: string) => void) | undefined
  private readonly enabledFn: (() => boolean) | undefined
  private wasEnabled: boolean
  /** Retained evidence was revoked and nothing new has been observed since. */
  private revokedEmpty = false
  private checkpointReference: string | null = null
  private ordinal = 0
  private objective = 0

  constructor(
    private readonly sessionId: string,
    options: PiRpcProgressObserverOptions = {}
  ) {
    this.onEvent = options.onEvent
    this.onModeChanged = options.onModeChanged
    this.matcher =
      options.matcher ?? createProgressObserver({ maxUnverifiedMs: options.unverifiedMs ?? null })
    this.workspacePath = options.workspacePath ?? null
    this.announce = options.announce
    this.enabledFn = options.enabled
    this.wasEnabled = options.enabled?.() ?? true
  }

  /** Drops every digest, finding and announcement kept so far; the objective counter stays. */
  private clearRetained(): void {
    this.checkpointReference = null
    this.revokedEmpty = true
    this.open.clear()
    this.recent.length = 0
    this.announced.clear()
    this.matcher.reset()
  }

  /** Whether observation is on now; the moment it goes off, retained evidence goes with it. */
  private syncEnabled(): boolean {
    const on = this.enabledFn?.() ?? true
    if (!on && this.wasEnabled) {
      this.clearRetained()
    }
    this.wasEnabled = on
    return on
  }

  private scope(): string {
    return digest(`pi-progress:${this.sessionId}:${this.objective}`)
  }

  /** A new user request is a new objective window; earlier findings stay inspectable. */
  newObjective(): void {
    this.checkpointReference = null
    if (this.syncEnabled()) {
      this.objective += 1
    }
  }

  /**
   * Marks a known turn-boundary idle (the agent settled and is waiting): elapsed time and
   * retry runs do not accumulate across ordinary user idle or known waits. Emits nothing
   * while observation is off.
   */
  idle(at: number): void {
    if (!this.syncEnabled()) {
      return
    }
    this.emit({
      id: `pi-wait-${++this.ordinal}`,
      kind: 'wait',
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

  /**
   * Ingests one host-verified checkpoint delta at a boundary, never per frame. Deduped by
   * verified reference within this objective; an empty reference or a disabled observer
   * emits nothing, so unknown evidence is preserved rather than fabricated into a gain.
   * Returns whether a note was emitted.
   */
  noteCheckpointDelta(
    delta: 'improved' | 'unchanged' | 'worse',
    reference: string,
    at: number
  ): boolean {
    if (!this.syncEnabled() || reference === '' || this.checkpointReference === reference) {
      return false
    }
    this.checkpointReference = reference
    const verified = digest(`checkpoint:${reference}`)
    this.emit({
      id: `pi-checkpoint-${++this.ordinal}`,
      kind: 'check',
      scope: this.scope(),
      actor: 'host',
      at,
      attempt: `${this.objective}:checkpoint`,
      input: verified,
      command: verified,
      approach: null,
      outcome: delta === 'worse' ? 'failed' : 'succeeded',
      errorSignature: null,
      materialChange: null,
      checkDelta: delta,
      costUsd: null,
      intent: null,
      phase: null
    })
    return true
  }

  /** Says one observation in plain words on the existing surface; silent while off. Text only. */
  announceText(text: string): void {
    if (!this.syncEnabled()) {
      return
    }
    this.announce?.(text)
  }

  /** The current objective window's scope; findings from earlier windows stay listed but stale. */
  objectiveScope(): string {
    return this.scope()
  }

  /** Tool calls started but not ended; recovery must wait while any are still running. */
  openCalls(): number {
    return this.syncEnabled() ? this.open.size : 0
  }

  findings(): ProgressFinding[] {
    return this.syncEnabled() ? this.matcher.findings() : []
  }

  /** The sanitized events fed to the matcher, newest last, bounded. Evidence, never raw input. */
  events(): ProgressMatchEvent[] {
    return this.syncEnabled() ? this.recent.map((event) => ({ ...event })) : []
  }

  tool(frame: JsonlRpcRecord, at: number): void {
    try {
      if (!this.syncEnabled()) {
        return
      }
      const parsed = piRpcToolEventSchema.safeParse(frame)
      if (!parsed.success) {
        return
      }
      // Self-inspection is read-only and charged like any call; it must not feed retry detectors.
      if (Object.hasOwn(TRAJECTORY_INSPECTION_TOOLS, parsed.data.toolName)) {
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
    this.revokedEmpty = false
    this.recent.push(event)
    if (this.recent.length > EVENT_LIMIT) {
      this.recent.shift()
    }
    for (const finding of this.matcher.observe(event)) {
      this.announceFinding(finding)
    }
    this.onEvent?.()
  }

  private announceFinding(finding: ProgressFinding): void {
    if (this.announce === undefined) {
      return
    }
    const key = `${finding.pattern}:${finding.scope}:${finding.firstIndex}`
    if (finding.status === 'recovered') {
      if (this.announced.delete(key)) {
        this.announce(`Observation: progress recovered (${finding.pattern}). No action taken.`)
      }
      return
    }
    if (this.announced.has(key)) {
      return
    }
    if (this.announced.size >= 512) {
      this.announced.clear()
    }
    this.announced.add(key)
    this.announce(STALL_TEXT[finding.pattern])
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

      // No cwd means the session workspace, a known default; null is only truly unknown.
      const dir = textOf(args, 'cwd') ?? this.workspacePath
      input = dir === null ? null : digest(normalizeDir(dir))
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
  /** Whether summaries may be read now; absent a gate this observer only exists while on. */
  isEnabled(): boolean {
    return this.syncEnabled()
  }

  result(): ProgressMatchResult {
    return this.matcher.result('running')
  }

  /** Re-reads the gate now: mode changes invalidate advice; when off, evidence goes too. */
  revoke(): void {
    this.onModeChanged?.()
    if (this.syncEnabled()) {
      return
    }
    this.onEvent?.()
  }

  /** True after a revocation cleared retained evidence and nothing new was observed since. */
  isRevokedEmpty(): boolean {
    return this.revokedEmpty
  }

  objectiveIndex(): number {
    return this.objective
  }

  /** Immutable publication identity for one derived summary and its evidence pages. */
  generation(): string {
    return `${this.objective}:${this.ordinal}`
  }
}

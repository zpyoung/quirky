// The children a subagents extension runs for Pi. Pi itself doesn't know them: there is an `Agent`
// call, and for one left running, a later notification or a read of its result.

import type { Known, TrajectoryOutcome } from '@quirky/plugin-sdk/trajectory'
import { list, member, text } from './pi-event-values'
import type { PiToolEnding } from './pi-tool-endings'
import type { TraceWork } from './pi-trace-facts'

export const CHILD_TOOL = 'Agent'
const RESULT_TOOL = 'get_subagent_result'
const NOTIFICATION = 'subagent-notification'
const RUNNING_CHILDREN = 256
const CHILD = { type: 'child', child: { unknown: 'child_session_not_reported' } } as const

// Statuses as opensec-pi-subagents 0.21.1 writes them.
const OUTCOMES = new Map<string, TrajectoryOutcome>([
  ['completed', 'success'],
  ['steered', 'success'],
  ['error', 'failure'],
  ['aborted', 'failure'],
  ['stopped', 'cancellation']
])

type Emit = (
  work: TraceWork,
  name: string,
  span: string,
  body: Record<string, unknown>,
  observedAt?: string
) => void

export class PiSubagentWork {
  /** Children still running after their call returned, by the extension's own ID. */
  private readonly running = new Map<string, TraceWork>()

  constructor(private readonly emit: Emit) {}

  /** Known only once the call runs, which began `at` the start of the call. */
  started(work: TraceWork, at: string): void {
    const body = { ...CHILD, phase: 'started' }
    this.emit(work, `child-start:${work.call}`, spanOf(work), body, at)
  }

  /** The `Agent` call returned, which ends the child unless it was left running. */
  returned(work: TraceWork, result: unknown, { outcome, errorClass }: PiToolEnding): void {
    const details = member(result, 'details')
    const status = text(member(details, 'status'))
    const id = text(member(details, 'agentId'))
    if (outcome === 'success' && status === 'background' && id !== undefined) {
      this.running.set(id, work)
      const [oldest] = this.running.keys()
      if (this.running.size > RUNNING_CHILDREN && oldest !== undefined) {
        this.running.delete(oldest)
      }
      return
    }
    const failed = errorClass === 'cancelled' ? 'cancellation' : outcome
    this.end(work, outcome === 'success' ? outcomeOf(status) : failed)
  }

  /** Reading a child's result takes its notification's place. */
  read(toolName: string, result: unknown): void {
    if (toolName !== RESULT_TOOL) {
      return
    }
    const details = member(result, 'details')
    const header = text(member(list(member(result, 'content'))[0], 'text'))?.slice(0, 512) ?? ''
    const [, id, status] = /^Agent: (\S+)\nType: [^\n]*\| Status: (\w+)/.exec(header) ?? []
    this.settle(text(member(details, 'agentId')) ?? id, text(member(details, 'status')) ?? status)
  }

  notified(message: unknown): void {
    if (member(message, 'customType') !== NOTIFICATION) {
      return
    }
    const details = member(message, 'details')
    for (const notice of [details, ...list(member(details, 'others'))]) {
      this.settle(text(member(notice, 'id')), text(member(notice, 'status')))
    }
  }

  private settle(id: string | undefined, status: string | undefined): void {
    const work = id === undefined ? undefined : this.running.get(id)
    if (id !== undefined && work && status !== undefined && OUTCOMES.has(status)) {
      this.running.delete(id)
      this.end(work, outcomeOf(status))
    }
  }

  private end(work: TraceWork, outcome: Known<TrajectoryOutcome>): void {
    this.emit(work, `child-end:${work.call}`, spanOf(work), { ...CHILD, phase: 'ended', outcome })
  }
}

const spanOf = ({ call }: TraceWork) => `child-${call}`

function outcomeOf(status: string | undefined): Known<TrajectoryOutcome> {
  return OUTCOMES.get(status ?? '') ?? { unknown: 'child_status_not_reported' }
}

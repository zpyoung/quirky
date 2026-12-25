// Which failed call a call repeats. Pi never says, so it is claimed only where nothing else can
// explain the call: the same tool and input again, after the model saw the failure, when the agent
// made no other call beside or after the failed one that could have changed anything.

import type { Known, TrajectoryOutcome, TrajectoryUnknown } from '@quirky/plugin-sdk/trajectory'

type Attempt = {
  call: string
  inference: string
  otherCalls: number
  /** Whether no other call was running when it began. */
  alone: boolean
  failed: boolean
  /** Whether one alike had failed, and none has succeeded since. */
  afterFailure: boolean
}
type Call = {
  call: string
  inference: string
  tool: string
  input: string | TrajectoryUnknown
}

const REMEMBERED_INPUTS = 1024
const UNPROVEN = { unknown: 'repeat_not_proven' } as const

export class PiCallRepeats {
  private readonly latest = new Map<string, Attempt>()
  private readonly open = new Set<string>()
  private otherCalls = 0
  private hasForgotten = false

  /** Null when no call alike failed before it in this turn, which a turn seen in part can't prove. */
  started({ call, inference, tool, input }: Call, sawWholeTurn: boolean): Known<string | null> {
    const alone = this.open.size === 0
    this.open.add(call)
    if (typeof input !== 'string') {
      this.otherCalls += 1
      return input
    }
    const key = `${tool}\n${input}`
    const last = this.latest.get(key)
    const isRepeat =
      last?.failed === true &&
      last.alone &&
      last.inference !== inference &&
      last.otherCalls === this.otherCalls
    if (!isRepeat) {
      this.otherCalls += 1
    }
    const afterFailure = last?.failed === true || last?.afterFailure === true
    const { otherCalls } = this
    this.latest.delete(key)
    this.latest.set(key, {
      call,
      inference,
      otherCalls,
      alone,
      failed: false,
      afterFailure
    })
    const [oldest] = this.latest.keys()
    if (this.latest.size > REMEMBERED_INPUTS && oldest !== undefined) {
      this.latest.delete(oldest)
      this.hasForgotten = true
    }
    if (last && afterFailure) {
      return isRepeat ? last.call : UNPROVEN
    }
    if (this.hasForgotten) {
      return UNPROVEN
    }
    return sawWholeTurn ? null : { unknown: 'capture_started_late' }
  }

  ended(call: string, outcome: Known<TrajectoryOutcome>): void {
    this.open.delete(call)
    const attempt = [...this.latest.values()].find((entry) => entry.call === call)
    if (attempt) {
      attempt.failed = outcome === 'failure' || outcome === 'timeout'
      attempt.afterFailure &&= outcome !== 'success'
    }
  }

  forget(): void {
    this.latest.clear()
    this.open.clear()
    this.hasForgotten = false
  }
}

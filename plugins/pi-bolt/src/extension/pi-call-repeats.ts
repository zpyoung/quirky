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
  /** Whether one alike had failed when it began. Its own success ends that. */
  afterFailure: boolean
  /** Whether one alike that began earlier failed while it was the latest, which its success leaves. */
  besideFailure: boolean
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
  /** What each running call does: its key in `latest`, which a call alike can take over meanwhile. */
  private readonly open = new Map<string, string | null>()
  private otherCalls = 0
  private hasForgotten = false

  /** Null when no call alike failed before it in this turn, or one that began after the failure
   *  succeeded. A turn seen in part can't prove that. */
  started({ call, inference, tool, input }: Call, sawWholeTurn: boolean): Known<string | null> {
    const alone = this.open.size === 0
    const key = typeof input === 'string' ? `${tool}\n${input}` : null
    this.open.set(call, key)
    if (typeof input !== 'string' || key === null) {
      this.otherCalls += 1
      return input
    }
    const last = this.latest.get(key)
    const isRepeat =
      last?.failed === true &&
      last.alone &&
      last.inference !== inference &&
      last.otherCalls === this.otherCalls
    if (!isRepeat) {
      this.otherCalls += 1
    }
    const afterFailure = last ? last.failed || last.afterFailure || last.besideFailure : false
    const { otherCalls } = this
    this.latest.delete(key)
    this.latest.set(key, {
      call,
      inference,
      otherCalls,
      alone,
      failed: false,
      afterFailure,
      besideFailure: false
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
    const latest = this.latest.get(this.open.get(call) ?? '')
    this.open.delete(call)
    const failed = outcome === 'failure' || outcome === 'timeout'
    if (latest?.call === call) {
      latest.failed = failed
      latest.afterFailure &&= outcome !== 'success'
    } else if (latest && failed) {
      latest.besideFailure = true
    }
  }

  forget(): void {
    this.latest.clear()
    this.open.clear()
    this.hasForgotten = false
  }
}

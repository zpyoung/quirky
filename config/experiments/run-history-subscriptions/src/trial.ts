import { createChordDelta } from './arms/chord-delta.ts'
import { createChordWatch } from './arms/chord-watch.ts'
import { createCursorReads, createVisibleRunReads } from './arms/cursor-reads.ts'
import { createLiveRun } from './arms/live-run.ts'
import { createNativeSubscription } from './arms/native-subscription.ts'
import type { CreateArm } from './arms/subscription-arm.ts'
import { checkLiveSharing } from './checks/live-sharing-checks.ts'
import { checkReplay } from './checks/replay-checks.ts'
import { checkStalledLink } from './checks/stalled-link-checks.ts'
import { chordOutputTail } from './output/chord-output-tail.ts'
import { nativeOutputTail } from './output/native-output-tail.ts'
import type { CreateOutputTail } from './output/output-tail.ts'
import { checkOutputTails, measureOutputTail } from './output/output-trial.ts'
import { replayWorkload } from './simulation/replay.ts'
import { buildRunHistoryWorkload, workloadDigest } from './workload/run-history-workload.ts'

const SUBSCRIPTION_ARMS: Record<string, CreateArm> = {
  'cursor-reads': createCursorReads,
  'native-subscription': createNativeSubscription,
  'chord-watch': createChordWatch,
  'chord-delta': createChordDelta,
  'cursor-visible-run': createVisibleRunReads,
  'live-run': createLiveRun
}

const OUTPUT_ARMS: Record<string, CreateOutputTail> = {
  'output-native': nativeOutputTail,
  'output-chord': chordOutputTail
}

function named<T>(arms: Record<string, T>, arm: string): T {
  if (!Object.hasOwn(arms, arm)) {
    throw new Error(`Unknown arm ${arm}`)
  }
  return arms[arm]
}

async function runTrial(mode: string, arm: string, runs: number): Promise<unknown> {
  switch (mode) {
    case 'list':
      return { subscriptions: Object.keys(SUBSCRIPTION_ARMS), outputs: Object.keys(OUTPUT_ARMS) }
    case 'workload': {
      const workload = buildRunHistoryWorkload(runs)
      return { sha256: workloadDigest(workload), workload }
    }
    case 'check':
      return checkReplay(buildRunHistoryWorkload(runs), named(SUBSCRIPTION_ARMS, arm))
    case 'stall':
      return checkStalledLink(named(SUBSCRIPTION_ARMS, arm))
    case 'check-output':
      return { checks: checkOutputTails(OUTPUT_ARMS) }
    case 'check-sharing':
      return { checks: await checkLiveSharing(buildRunHistoryWorkload(10)) }
    case 'measure': {
      const workload = buildRunHistoryWorkload(runs)
      const createArm = named(SUBSCRIPTION_ARMS, arm)
      // The first replay only warms the compiler up.
      await replayWorkload(workload, createArm, { checked: false })
      return replayWorkload(workload, createArm, { checked: false })
    }
    case 'measure-output':
      return measureOutputTail(named(OUTPUT_ARMS, arm))
    default:
      throw new Error(`Unknown trial ${mode}`)
  }
}

const [mode = '', arm = '', runs = '0'] = process.argv.slice(2)
process.stdout.write(JSON.stringify(await runTrial(mode, arm, Number(runs))))

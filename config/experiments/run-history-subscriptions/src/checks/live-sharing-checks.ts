import historyManifest from '../../../../../examples/plugins/run-history/quirky-plugin.json'
import { LiveRunHost } from '../arms/live-run-host.ts'
import { VirtualClock } from '../simulation/virtual-clock.ts'
import { CommittedRunStore } from '../workload/committed-run-store.ts'
import {
  BASE_TIME,
  PROJECT_A,
  SELECTED_RUN,
  type RunHistoryWorkload
} from '../workload/run-history-workload.ts'
import type { Check } from './replay-checks.ts'

const PIPELINES = 'quirky.pipelines'
const LATE_COST_MICROS = '987654321'
const ONE_WAIT_MS = 1000
const RUN = SELECTED_RUN[PROJECT_A]
const REQUEST = {
  observerId: 'desktop',
  projectKey: PROJECT_A,
  selectedRunId: RUN,
  caller: { kind: 'desktop' as const, subject: 'owner' }
}

/** The consumer that Pipelines names for `run-status`, which leaves costs out. */
const STATUS_READER = {
  ...historyManifest,
  publisher: 'quirky',
  id: 'project-resources',
  contributes: {
    ...historyManifest.contributes,
    liveResourceReads: [{ pluginKey: PIPELINES, type: 'run-status', schemas: [1] }]
  }
}

type Reader = ReturnType<LiveRunHost['reader']>

async function follow(reader: Reader, type: string) {
  const opened = await reader.subscribe({
    projectKey: PROJECT_A,
    resource: { provider: PIPELINES, type, key: RUN }
  })
  if (opened.status !== 'subscribed') {
    throw new Error(opened.reason)
  }
  const { subscription } = opened
  return () => reader.next({ projectKey: PROJECT_A, subscription, waitMs: ONE_WAIT_MS })
}

/** Two history panels and a reader without costs, all on one run whose cost arrives late. */
export function checkLiveSharing({ seedRuns }: RunHistoryWorkload): Promise<Check[]> {
  const clock = new VirtualClock(BASE_TIME)
  return clock.control(async () => {
    const seed = seedRuns.find(({ runId }) => runId === RUN)
    if (!seed) {
      throw new Error(`No ${RUN}`)
    }
    const store = new CommittedRunStore(seedRuns)
    const live = new LiveRunHost({ reads: store, granted: () => true })
    live.grantProject(PROJECT_A)
    const history = live.reader(live.install(historyManifest), REQUEST)
    const resources = live.reader(live.install(STATUS_READER), REQUEST)
    const next = [
      await follow(history, 'run'),
      await follow(history, 'run'),
      await follow(resources, 'run-status')
    ]
    const first = await Promise.all(next.map((take) => take()))
    const readsBefore = Object.fromEntries(live.providerReads)

    const sample = { ...seed.sample, revision: seed.sample.revision + 1, micros: LATE_COST_MICROS }
    const commit = { kind: 'usage' as const, projectKey: PROJECT_A, runId: RUN, sample }
    const waiting = Promise.all(next.map((take) => take()))
    live.committed({ projectKey: PROJECT_A, runId: RUN, ...store.apply(commit) })
    await clock.run(() => {}, 2 * ONE_WAIT_MS)
    const late = await waiting
    const readsAfter = Object.fromEntries(live.providerReads)
    store.close()

    const [left, right, status] = late.map((answer) => JSON.stringify(answer))
    const statusFrames = JSON.stringify([first[2], late[2]])
    return [
      {
        name: 'two panels share each read of one run',
        passed: readsBefore.run === 1 && readsAfter.run === 2,
        detail: `${readsBefore.run} then ${readsAfter.run} reads`
      },
      {
        name: 'a late cost reaches both panels',
        passed: left === right && left.includes(LATE_COST_MICROS),
        detail: left.slice(0, 200)
      },
      {
        name: 'a reader without costs learns nothing of one',
        passed:
          first[2].status === 'frame' &&
          late[2].status === 'waiting' &&
          readsAfter['run-status'] === 1 &&
          !/cost|micros/.test(statusFrames),
        detail: `${status.slice(0, 200)}, ${readsAfter['run-status']} reads`
      }
    ]
  })
}

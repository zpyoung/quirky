import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  WORKLOAD_SEED,
  WORKLOAD_SIZES,
  buildRunHistoryWorkload,
  workloadDigest
} from './src/workload/run-history-workload.ts'

function describeWorkload(runs) {
  const workload = buildRunHistoryWorkload(runs)
  const commits = workload.timeline.map((entry) => entry.event)
  const count = (kind) => commits.filter((event) => event.kind === kind).length
  const finished = Object.values(workload.expected).flatMap((project) =>
    Object.values(project).filter((run) => run.status === 'completed')
  )
  return {
    runs,
    sha256: workloadDigest(workload),
    seededRuns: workload.seedRuns.length,
    stageCommits: count('stage'),
    costCorrections: count('usage'),
    completedRuns: finished.length
  }
}

const fixtures = join(import.meta.dirname, 'fixtures')
mkdirSync(fixtures, { recursive: true })
writeFileSync(
  join(fixtures, 'run-history-workloads.json'),
  `${JSON.stringify({ seed: WORKLOAD_SEED, workloads: WORKLOAD_SIZES.map(describeWorkload) }, null, 2)}\n`
)

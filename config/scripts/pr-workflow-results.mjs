import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function verifyWorkflowResults(plan, assignment, timing, expected) {
  const { selectedShard, shards } = assignment
  if (
    !plan.workflowContracts?.length ||
    selectedShard !== expected.index ||
    shards.length !== expected.count ||
    timing?.shard?.index !== selectedShard ||
    timing.shard.count !== shards.length ||
    [assignment, timing].some(
      (report) =>
        report.sourceSha !== expected.source ||
        report.runId !== expected.runId ||
        report.runAttempt !== expected.attempt
    )
  ) {
    throw new Error('Missing workflow contract plan or shard evidence')
  }
  const required = new Set(plan.workflowContracts)
  const passed = []
  for (const [index, shard] of shards.entries()) {
    for (const file of shard.files) {
      if (!required.delete(file)) {
        if (plan.workflowContracts.includes(file)) {
          throw new Error(`Duplicate workflow assignment: ${file}`)
        }
        continue
      }
      if (index + 1 === selectedShard) {
        if (timing.results[file] !== 'passed') {
          throw new Error(`Missing or failed workflow contract: ${file}`)
        }
        passed.push(file)
      }
    }
  }
  if (required.size) {
    throw new Error(`Unassigned workflow contracts: ${[...required].join(', ')}`)
  }
  return passed
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (name) => JSON.parse(readFileSync(`ci-shards/unit-${name}.json`, 'utf8'))
  const passed = verifyWorkflowResults(read('selection'), read('assignment'), read('timings'), {
    index: Number(process.env.EXPECTED_INDEX),
    count: Number(process.env.EXPECTED_COUNT),
    source: process.env.GITHUB_SHA,
    runId: process.env.GITHUB_RUN_ID,
    attempt: process.env.GITHUB_RUN_ATTEMPT
  })
  console.log('Passed workflow contracts:', passed)
}

import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { concludeWorkloads } from './workload-decision.mjs'
import { renderWorkloadReport } from './workload-report.mjs'

const read = (name) => readFileSync(new URL(name, import.meta.url))
const committed = JSON.parse(
  gunzipSync(read('./results/workloads/workload-results.json.gz')).toString('utf8')
)

it('derives the committed verdicts and report from the committed samples and rules', () => {
  expect(committed.rules).toEqual(JSON.parse(read('./workload-rules.json').toString('utf8')))
  const concluded = concludeWorkloads(committed)
  expect(committed).toMatchObject({ ...concluded, decisive: true, failures: [] })
  expect(renderWorkloadReport({ ...committed, ...concluded })).toBe(
    read('./results/workloads/workload-report.md').toString('utf8')
  )
})

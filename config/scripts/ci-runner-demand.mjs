import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { readActionsApi } from './ci-actions-api.mjs'
import { runnerDemand, sampleWorkflowRuns } from './ci-runner-metrics.mjs'

export async function collectRunnerDemand(
  env = process.env,
  request = (path) => readActionsApi(path, env)
) {
  const end = new Date(env.CI_METRICS_END ?? Date.now())
  end.setUTCMinutes(0, 0, 0)
  if (!Number.isFinite(end.getTime())) {
    throw new Error('Invalid window end')
  }
  const runs = []
  for (let hour = 0; hour < 24; hour++) {
    const until = new Date(end.getTime() - hour * 3_600_000 - 1000)
    const since = new Date(end.getTime() - (hour + 1) * 3_600_000)
    const range = `${since.toISOString()}..${until.toISOString()}`
    const path = `actions/runs?per_page=100&created=${encodeURIComponent(range)}`
    const first = await request(path)
    if (first.total_count > 1000) {
      throw new Error('Hourly run inventory exceeds API limit; split the interval')
    }
    runs.push(...first.workflow_runs)
    for (let page = 2; page <= Math.ceil(first.total_count / 100); page++) {
      runs.push(...(await request(`${path}&page=${page}`)).workflow_runs)
    }
  }
  const samples = sampleWorkflowRuns(runs)
  // Bound API concurrency and preserve every selected observation, including zero-job runs.
  for (let index = 0; index < samples.length; index += 4) {
    await Promise.all(
      samples.slice(index, index + 4).map(async (sample) => {
        const path = `actions/runs/${sample.run.id}/jobs?per_page=100`
        const first = await request(path)
        sample.jobs = first.jobs
        for (let page = 2; page <= Math.ceil(first.total_count / 100); page++) {
          sample.jobs.push(...(await request(`${path}&page=${page}`)).jobs)
        }
      })
    )
  }
  const report = {
    start: new Date(end.getTime() - 86_400_000).toISOString(),
    end: end.toISOString(),
    method:
      'All successful PR Checks runs, otherwise six samples per workflow/conclusion; latest job attempts only; incomplete jobs excluded',
    ...runnerDemand(runs, samples)
  }
  return { report, runs, samples }
}

export function demandMarkdown(report) {
  const { count, p50, p90, p95, slow, firstFailureP50, routes } = report.gateLatency
  const minutes = (value) => value?.toFixed(1) ?? '—'
  return [
    `## CI demand: ${report.start} to ${report.end}`,
    '',
    `Estimated full job duration for runs created in this window (not window-clipped occupancy); ${report.sampledRuns}/${report.populationRuns} runs sampled. ${report.method}.`,
    '',
    `Time to required green, including reruns (${count} gates): p50 ${minutes(p50)} min, p90 ${minutes(p90)} min, p95 ${minutes(p95)} min. ${slow.length} exceeded 15 minutes.`,
    `First failed job in sampled PRs: median ${minutes(firstFailureP50)} min.`,
    ...Object.entries(routes).map(
      ([route, stats]) =>
        `${route} plans (${stats.count} gates): p50 ${minutes(stats.p50)} min, p90 ${minutes(stats.p90)} min.`
    ),
    '',
    '| Slow run | Minutes | Attempts | Last dependency | Queue min | Execution min | Wait for gate min |',
    '| --- | ---: | ---: | --- | ---: | ---: | ---: |',
    ...slow.map(
      (row) =>
        `| [${row.id}](https://github.com/zpyoung/quirky/actions/runs/${row.id}) | ${minutes(row.minutes)} | ${row.attempts} | ${row.lastJob ?? '—'} | ${minutes(row.queue)} | ${minutes(row.execution)} | ${minutes(row.gateWait)} |`
    ),
    '',
    '| Workflow | Runs | Runner hours | Cancelled-run hours | Minutes/completed PR run |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...report.workflows.map(
      (row) =>
        `| ${row.workflow} | ${row.runs} | ${(row.runnerMinutes / 60).toFixed(1)} | ${(row.cancelledRunnerMinutes / 60).toFixed(1)} | ${row.runnerMinutesPerCompletedPrRun?.toFixed(1) ?? '—'} |`
    ),
    '',
    '| Runner labels | Hours | Queue/provisioning p95 minutes |',
    '| --- | ---: | ---: |',
    ...report.pools.map(
      (pool) =>
        `| ${pool.label} | ${(pool.runnerMinutes / 60).toFixed(1)} | ${pool.queueP95Minutes?.toFixed(1) ?? '—'} |`
    ),
    ''
  ].join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const evidence = await collectRunnerDemand()
  mkdirSync('ci-demand', { recursive: true })
  writeFileSync('ci-demand/evidence.json', JSON.stringify(evidence))
  const markdown = demandMarkdown(evidence.report)
  writeFileSync('ci-demand/report.md', markdown)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  }
}

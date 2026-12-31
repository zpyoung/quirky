import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const uiScoreboard = 'config/ui-scoreboard.json'

export function isUiEvidenceDiff(files) {
  // Post-test edits may record the approval, but must not change anything that was tested.
  return files.every((file) => file === uiScoreboard)
}

export function isUiEvidenceRun(run) {
  return (
    run.path?.split('@')[0] === '.github/workflows/e2e.yml' &&
    run.event === 'workflow_dispatch' &&
    run.status === 'completed' &&
    run.conclusion === 'success' &&
    Number.isSafeInteger(run.run_attempt) &&
    run.run_attempt > 0
  )
}

// Slurp all pages before trusting job attempts or treating an artifact as absent.
export function listUiActions(path, key, env = process.env) {
  const pages = JSON.parse(
    execFileSync(
      'gh',
      ['api', '--paginate', '--slurp', `repos/${env.GITHUB_REPOSITORY}/actions/${path}`],
      { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    )
  )
  const items = pages.flatMap((page) => page[key])
  if (
    !pages.length ||
    pages.some((page) => page.total_count !== items.length) ||
    new Set(items.map((item) => item.id)).size !== items.length
  ) {
    throw new Error(`Incomplete E2E ${key} listing for ${path}`)
  }
  return items
}

export function latestUiJobs(run, jobs) {
  const lanes = new Map()
  const seenAttempts = new Set()
  for (const job of jobs) {
    const match = /^changed e2e specs(?: ([1-9]\d*)\/([1-9]\d*))?$/.exec(job.name)
    if (!match) {
      continue
    }
    const index = Number(match[1] ?? 1)
    const count = Number(match[2] ?? 1)
    if (
      !Number.isSafeInteger(index) ||
      !Number.isSafeInteger(count) ||
      index > count ||
      job.run_id !== run.id ||
      job.head_sha !== run.head_sha ||
      !Number.isSafeInteger(job.run_attempt) ||
      job.run_attempt < 1 ||
      job.run_attempt > run.run_attempt
    ) {
      throw new Error(`Invalid E2E lane metadata for ${job.name}`)
    }
    const key = `${index}:${job.run_attempt}`
    if (seenAttempts.has(key)) {
      throw new Error(`Ambiguous E2E lane and attempt for ${job.name}`)
    }
    seenAttempts.add(key)
    if (!lanes.has(index) || job.run_attempt > lanes.get(index).attempt) {
      lanes.set(index, {
        index,
        count,
        attempt: job.run_attempt,
        started: Date.parse(job.started_at),
        completed: Date.parse(job.completed_at),
        steps: new Set(
          (job.steps ?? []).filter((step) => step.conclusion === 'success').map((step) => step.name)
        ),
        passed: job.status === 'completed' && job.conclusion === 'success'
      })
    }
  }
  for (const [index, lane] of lanes) {
    if (
      !lane.passed ||
      ![
        'Run changed E2E specs',
        'Record the tested source and passing rendered specs',
        'Publish UI evidence manifest'
      ].every((step) => lane.steps.has(step))
    ) {
      lanes.delete(index)
    }
  }
  return lanes
}

export function uiArtifactMatches(lane, artifact, screenshot = false) {
  const created = Date.parse(artifact?.created_at)
  if (
    !lane ||
    artifact?.expired !== false ||
    !(artifact.size_in_bytes > 0) ||
    !(created >= lane.started && created <= lane.completed)
  ) {
    return false
  }
  const identity = `${lane.index}-attempt-${lane.attempt}`
  if (!screenshot) {
    return artifact.name === `e2e-ui-proof-${identity}`
  }
  const suffix = lane.count > 1 ? `-lane-${lane.index}` : ''
  const steps = new Map([
    [`e2e-ui-screenshots-${identity}`, 'Upload targeted UI screenshots'],
    [`app-rail-screenshots${suffix}`, 'Upload desktop rail screenshot sweep'],
    [`issue-workflows-screenshots${suffix}`, 'Upload issue workflows screenshots'],
    [`appearance-screenshots${suffix}`, 'Upload appearance screenshots']
  ])
  return lane.steps.has(steps.get(artifact.name))
}

export function coveredUiSurfaces(entry, surfaces, trackedSpecs) {
  const specs = new Set(entry.specs)
  const declared = new Set(entry.surfaces)
  return [...surfaces].filter((file) =>
    trackedSpecs.has(file) && file.endsWith('.spec.ts') ? specs.has(file) : declared.has(file)
  )
}

export function passesUiEvidence(entry, lanes) {
  const matching = lanes.filter((lane) => lane.sourceSha === entry.sourceSha)
  return (
    entry.artifacts.every((artifact) =>
      matching.some((lane) => lane.artifacts.includes(artifact))
    ) &&
    entry.specs.every((spec) =>
      matching.some(
        (lane) =>
          lane.specs.includes(spec) &&
          lane.artifacts.some((artifact) => entry.artifacts.includes(artifact))
      )
    )
  )
}

export function passedUiSpecs(report, selected) {
  const wanted = new Set(selected)
  const passed = new Set()
  function visit(suite, parentFile) {
    const file = suite.file ?? parentFile
    for (const spec of suite.specs ?? []) {
      const path = spec.file ?? file
      if (!path) {
        continue
      }
      const key = path.startsWith('tests/e2e/') ? path : `tests/e2e/${path}`
      if (
        wanted.has(key) &&
        spec.tests.some(
          (test) =>
            test.status === 'expected' && test.results.some((result) => result.status === 'passed')
        )
      ) {
        passed.add(key)
      }
    }
    for (const child of suite.suites ?? []) {
      visit(child, file)
    }
  }
  for (const suite of report.suites) {
    visit(suite)
  }
  return [...passed].sort()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [sourceSha, reportFile, manifestFile] = process.argv.slice(2)
  const report = JSON.parse(readFileSync(reportFile, 'utf8'))
  const specs = passedUiSpecs(report, JSON.parse(process.env.LANE_SPECS_JSON))
  const screenshotIds = process.env.UI_SCREENSHOT_IDS.split(' ').filter(Boolean).map(Number)
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha) ||
    !specs.length ||
    !screenshotIds.length ||
    screenshotIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
  ) {
    throw new Error(
      'Cannot publish UI evidence without a passing spec, tested SHA and screenshot artifact'
    )
  }
  writeFileSync(manifestFile, JSON.stringify({ sourceSha, specs, screenshotIds }))
}

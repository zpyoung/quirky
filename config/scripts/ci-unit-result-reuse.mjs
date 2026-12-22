import { appendFileSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readActionsApi } from './ci-actions-api.mjs'

const RECORD_VERSION = 1
const PASSES_KEPT = 3
const WORKFLOW_PATH = '.github/workflows/pr.yml'

const runtimeOf = ({ platform, arch, nodeVersion, bunVersion, vitestVersion }) =>
  [platform, arch, nodeVersion, bunVersion ?? 'none', vitestVersion].join('|')

/** A shard counts only when it finished cleanly for this exact source and run. */
function isEvidence({ timing, assignment }, { sourceSha, runId }) {
  return (
    timing?.metric === 'module-duration-v1' &&
    timing.unhandledErrors === 0 &&
    ['passed', 'failed'].includes(timing.status) &&
    [timing, assignment].every(
      (report) => report?.sourceSha === sourceSha && String(report.runId) === String(runId)
    )
  )
}

/**
 * Compares this run's real results with what earlier passes would have let it skip. Nothing is
 * skipped: every required test already ran, and a failure among the files that would have been
 * reused is reported as missed and bars that file from later reuse claims.
 */
export function reviewUnitReuse({ fingerprints, reports, previous }) {
  const evidence = reports.filter((report) => isEvidence(report, fingerprints))
  const usable =
    previous?.version === RECORD_VERSION &&
    previous.fingerprintVersion === fingerprints.version &&
    previous.passes !== null &&
    typeof previous.passes === 'object' &&
    Array.isArray(previous.barred)
  const passes = new Map(usable ? Object.entries(previous.passes) : [])
  const barred = new Set(usable ? previous.barred : [])
  const review = {
    files: 0,
    workerMs: 0,
    reusable: 0,
    reusableWorkerMs: 0,
    missedFailures: [],
    notReusable: {}
  }
  const count = (reason, workerMs) => {
    const entry = (review.notReusable[reason] ??= { files: 0, workerMs: 0 })
    entry.files += 1
    entry.workerMs += workerMs
  }
  const next = new Map()
  for (const { timing } of evidence) {
    const runtime = runtimeOf(timing)
    for (const [file, state] of Object.entries(timing.results)) {
      const workerMs = timing.timings[file] ?? 0
      const entry = fingerprints.files[file]
      const known = passes.get(file) ?? []
      review.files += 1
      review.workerMs += workerMs
      const match =
        entry &&
        known.find((pass) => pass.fingerprint === entry.fingerprint && pass.runtime === runtime)
      if (!entry || entry.ineligible) {
        count(
          entry?.ineligible.replace(/^(untracked input) .*/, '$1') ?? 'no fingerprint',
          workerMs
        )
      } else if (barred.has(file)) {
        count('failed earlier with unchanged inputs', workerMs)
      } else if (match) {
        review.reusable += 1
        review.reusableWorkerMs += workerMs
        if (state === 'failed') {
          review.missedFailures.push({ file, passedIn: match.runId, passedSource: match.sourceSha })
          barred.add(file)
        }
      } else {
        count(known.length ? 'inputs changed' : 'no earlier pass', workerMs)
      }
      if (entry && !entry.ineligible && state === 'passed') {
        const pass = {
          fingerprint: entry.fingerprint,
          runtime,
          runId: fingerprints.runId,
          sourceSha: fingerprints.sourceSha
        }
        const others = known.filter(
          (other) => other.fingerprint !== pass.fingerprint || other.runtime !== runtime
        )
        next.set(file, [pass, ...others].slice(0, PASSES_KEPT))
      }
    }
  }
  for (const [file, known] of passes) {
    // A deleted or renamed suite leaves no reusable pass behind.
    if (!next.has(file) && fingerprints.files[file]) {
      next.set(file, known)
    }
  }
  return {
    review: { ...review, shards: evidence.length, ignoredShards: reports.length - evidence.length },
    record: {
      version: RECORD_VERSION,
      fingerprintVersion: fingerprints.version,
      sourceSha: fingerprints.sourceSha,
      runId: fingerprints.runId,
      passes: Object.fromEntries(next),
      barred: [...barred].sort()
    }
  }
}

/** The newest earlier record of this pull request written by this repository's own PR Checks. */
export async function findPreviousResults(name, env, request) {
  const { artifacts } = await request(`actions/artifacts?per_page=20&name=${name}`)
  const candidates = artifacts
    .filter(
      (artifact) =>
        artifact.name === name &&
        !artifact.expired &&
        /^sha256:[a-f0-9]{64}$/.test(artifact.digest ?? '') &&
        String(artifact.workflow_run?.repository_id) === env.GITHUB_REPOSITORY_ID &&
        artifact.workflow_run.head_repository_id === artifact.workflow_run.repository_id
    )
    .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))
  for (const { id, workflow_run: owner } of candidates) {
    const run = await request(`actions/runs/${owner.id}`)
    if (run.event === 'pull_request' && run.path?.split('@')[0] === WORKFLOW_PATH) {
      return { artifactId: id, runId: owner.id }
    }
  }
  return null
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function summarize(review) {
  const minutes = (workerMs) => (workerMs / 60_000).toFixed(1)
  return [
    '## Passing result reuse (shadow)',
    '',
    `Every test ran. Earlier passes covered ${review.reusable} of ${review.files} files, ${minutes(review.reusableWorkerMs)} of ${minutes(review.workerMs)} worker-minutes. That is a simulation, not time saved.`,
    '',
    `**${review.missedFailures.length} failures would have been missed.**`,
    ...review.missedFailures.map(({ file, passedIn }) => `- ${file} passed in run ${passedIn}`),
    '',
    '| Not reusable | Files | Worker-minutes |',
    '| --- | ---: | ---: |',
    ...Object.entries(review.notReusable)
      .sort(([, left], [, right]) => right.workerMs - left.workerMs)
      .map(([reason, entry]) => `| ${reason} | ${entry.files} | ${minutes(entry.workerMs)} |`),
    '',
    `Evidence: ${review.shards} shards, ${review.ignoredShards} ignored.`,
    ''
  ].join('\n')
}

async function main([command, ...args], env = process.env) {
  if (command === 'find') {
    let previous = null
    try {
      previous = await findPreviousResults(args[0], env, (path) => readActionsApi(path, env))
    } catch (error) {
      console.log(`No earlier results available: ${error}`)
    }
    appendFileSync(
      env.GITHUB_OUTPUT,
      `artifact_id=${previous?.artifactId ?? ''}\nrun_id=${previous?.runId ?? ''}\n`
    )
  } else if (command === 'review') {
    const [fingerprintPath, shardDirectory, previousDirectory, output] = args
    const fingerprints = JSON.parse(readFileSync(fingerprintPath, 'utf8'))
    const reports = globSync('**/unit-timings.json', { cwd: shardDirectory }).map((file) => {
      const directory = join(shardDirectory, dirname(file))
      return {
        timing: readJson(join(directory, 'unit-timings.json')),
        assignment: readJson(join(directory, 'unit-assignment.json'))
      }
    })
    const previous = readJson(join(previousDirectory, 'unit-results.json'))
    const { review, record } = reviewUnitReuse({ fingerprints, reports, previous })
    mkdirSync(output, { recursive: true })
    writeFileSync(join(output, 'unit-results.json'), JSON.stringify(record))
    writeFileSync(join(output, 'unit-reuse-review.json'), `${JSON.stringify(review, null, 2)}\n`)
    const summary = summarize(review)
    console.log(summary)
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, summary)
    }
  } else {
    throw new Error('Usage: ci-unit-result-reuse.mjs find|review ...')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2))
}

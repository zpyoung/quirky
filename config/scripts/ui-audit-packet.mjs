import { appendFileSync, mkdirSync } from 'node:fs'
import { readActionsApi } from './ci-actions-api.mjs'
import { listUiActions } from './ci-ui-evidence.mjs'
import { GALLERY_SPEC } from './pr-visual-scope.mjs'
import { isDirectInvocation } from './script-entry-detection.mjs'
import { loadVerifiedProofArchives, pixelsChanged } from './ui-review-evidence.mjs'
import { save, writePacket } from './ui-review-packet.mjs'

const workflow = '.github/workflows/ui-audit.yml'
const captureJob = /^capture \/ changed e2e specs(?: ([1-9]\d*)\/([1-9]\d*))?$/
const galleryCapture =
  /^gallery-(?:desktop|mobile)-(?:light|dark)-(?:regular|narrow)-(populated|error|empty|long|disconnected|loading)$/
const theme = 'tests/e2e/app-theme-appearance.spec.ts'
const galleryStates = ['populated', 'error', 'empty', 'long', 'disconnected', 'loading']

export function selectCaptureArtifacts(run, jobs, artifacts) {
  const lanes = jobs.flatMap((job) => {
    const matched = captureJob.exec(job.name)
    return matched ? [{ job, index: Number(matched[1] ?? 1), count: Number(matched[2] ?? 1) }] : []
  })
  if (
    !lanes.length ||
    new Set(lanes.map(({ index }) => index)).size !== lanes.length ||
    lanes.some(({ count, index }) => count !== lanes.length || index > count)
  ) {
    throw new Error('Audit capture lane set is incomplete; re-run all jobs to recapture')
  }
  return lanes.map(({ job, index, count }) => {
    if (
      job.run_id !== run.id ||
      job.run_attempt !== run.run_attempt ||
      job.status !== 'completed' ||
      job.conclusion !== 'success' ||
      !job.steps?.some(
        (step) => step.name === 'Upload appearance screenshots' && step.conclusion === 'success'
      )
    ) {
      throw new Error(`No passing capture and upload for audit lane ${index}`)
    }
    const name = `appearance-screenshots-audit-attempt-${run.run_attempt}${count > 1 ? `-lane-${index}` : ''}`
    const matches = artifacts.filter((artifact) => artifact.name === name)
    if (matches.length !== 1) {
      throw new Error(`Audit archive ${name} is missing or ambiguous`)
    }
    const [artifact] = matches
    const created = Date.parse(artifact.created_at)
    if (!(created >= Date.parse(job.started_at) && created <= Date.parse(job.completed_at))) {
      throw new Error(`Audit archive ${name} was created outside its capture job`)
    }
    return artifact
  })
}

function verifyAuditRun(run) {
  if (
    run.path?.split('@')[0] !== workflow ||
    run.head_repository?.full_name !== process.env.GITHUB_REPOSITORY ||
    !['schedule', 'workflow_dispatch'].includes(run.event) ||
    !Number.isSafeInteger(run.id) ||
    run.id < 1 ||
    !Number.isSafeInteger(run.run_attempt) ||
    run.run_attempt < 1
  ) {
    throw new Error('Screenshot proof must come from this repository’s UI audit workflow')
  }
}

function captureJobs(runId, attempt) {
  return listUiActions(`runs/${runId}/attempts/${attempt}/jobs?per_page=100`, 'jobs')
}

function auditArtifacts(runId) {
  return listUiActions(`runs/${runId}/artifacts?per_page=100`, 'artifacts')
}

function loadAuditProof(run, specs, captures) {
  return loadVerifiedProofArchives(
    { id: `audit-${run.id}`, specs, sourceSha: run.head_sha, runId: run.id },
    captures
  )
}

export function selectHistoricalCapture(run, artifacts, jobsForAttempt) {
  const packets = artifacts
    .flatMap((artifact) => {
      const attempt = Number(/^ui-audit-([1-9]\d*)$/.exec(artifact.name)?.[1])
      return !artifact.expired && attempt <= run.run_attempt ? [{ attempt, artifact }] : []
    })
    .sort((a, b) => b.attempt - a.attempt)
  for (const { attempt, artifact } of packets) {
    const jobs = jobsForAttempt(attempt)
    const created = Date.parse(artifact.created_at)
    const compare = jobs.find(
      (job) =>
        job.name === 'compare' &&
        job.run_id === run.id &&
        job.run_attempt === attempt &&
        job.status === 'completed' &&
        job.conclusion === 'success' &&
        created >= Date.parse(job.started_at) &&
        created <= Date.parse(job.completed_at)
    )
    if (compare) {
      const captureRun = { ...run, run_attempt: attempt }
      return { run: captureRun, captures: selectCaptureArtifacts(captureRun, jobs, artifacts) }
    }
  }
  throw new Error('No verified packet-producing capture attempt for the historical audit')
}

export function compareGalleryCaptures(current, previous) {
  const added = []
  const changed = new Map()
  const removed = []
  for (const [key, image] of current) {
    if (image.spec !== GALLERY_SPEC || !galleryCapture.test(image.name)) {
      continue
    }
    const baseline = previous.get(key)
    if (!baseline) {
      added.push(image.name)
    } else if (pixelsChanged(baseline.data, image.data)) {
      changed.set(image, baseline)
    }
  }
  for (const [key, image] of previous) {
    if (image.spec === GALLERY_SPEC && galleryCapture.test(image.name) && !current.has(key)) {
      removed.push(image)
    }
  }
  return { added, changed, removed }
}

async function compareBaseline(run, current) {
  try {
    const history = await readActionsApi(
      'actions/workflows/ui-audit.yml/runs?branch=main&status=success&per_page=10'
    )
    const previous = history.workflow_runs.find(
      (candidate) =>
        candidate.id !== run.id &&
        candidate.status === 'completed' &&
        candidate.conclusion === 'success' &&
        candidate.head_branch === 'main' &&
        Date.parse(candidate.created_at) < Date.parse(run.created_at) &&
        Date.now() - Date.parse(candidate.created_at) < 13 * 86_400_000
    )
    if (!previous) {
      return { summary: 'No recent successful main audit to compare.' }
    }
    verifyAuditRun(previous)
    const { run: captureRun, captures } = selectHistoricalCapture(
      previous,
      auditArtifacts(previous.id),
      (attempt) => captureJobs(previous.id, attempt)
    )
    const proof = await loadAuditProof(captureRun, [GALLERY_SPEC], captures)
    const { added, changed, removed } = compareGalleryCaptures(current, proof.images)
    const names = (captures) => Array.from(captures, ({ name }) => name).join(', ') || 'none'
    return {
      changed,
      removed,
      summary:
        `Gallery comparison with run ${previous.id}:\n\n` +
        `- Changed pixels: ${names(changed.keys())}\n` +
        `- Added captures: ${added.join(', ') || 'none'}\n` +
        `- Removed captures: ${names(removed)}`
    }
  } catch (error) {
    console.warn(`Historical gallery comparison unavailable: ${error.message}`)
    return {
      summary:
        'Historical gallery comparison unavailable. The packet contains verified current captures.'
    }
  }
}

function prepareGroups(images, changed, removed) {
  const select = (spec, prefix) =>
    images.filter((image) => image.spec === spec && image.name.startsWith(prefix))
  const groups = [
    [
      'Theme palettes',
      'Compare how the selected palette reads in the app.',
      [
        ...select(theme, 'github-dark-dimmed'),
        ...select(theme, 'match-terminal-dark-slot-light-palette')
      ]
    ],
    [
      'Wallpaper and transparency',
      'Compare readability and surface separation across wallpaper settings.',
      select(theme, 'wallpaper-')
    ],
    [
      'Bot assignment settings',
      'Compare assignment state, actions, and cancellation feedback.',
      select('tests/e2e/bot-assignments-settings.spec.ts', 'bot-assignments-')
    ],
    [
      'Bot delivery settings',
      'Compare delivery state and guidance across held and empty views.',
      select('tests/e2e/bot-deliveries-settings.spec.ts', 'bot-deliveries-')
    ],
    ...galleryStates.map((state) => [
      `Gallery: ${state}`,
      `Compare the ${state} state across desktop and mobile controls.`,
      images.filter(
        (image) => image.spec === GALLERY_SPEC && galleryCapture.exec(image.name)?.[1] === state
      )
    ])
  ]
  for (const [name, , captures] of groups) {
    if (captures.length < 2) {
      throw new Error(`Audit needs comparable current examples of ${name}`)
    }
  }
  for (const image of removed) {
    save(image, 'previous')
  }
  return groups.map(([name, intent, captures]) => ({
    name,
    intent,
    reference: 'Compare the same controls within this group using docs/STYLEGUIDE.md.',
    interactions:
      'Judge only visible affordances, state cues, and recovery guidance. A previous image is historical evidence for the current capture beside it.',
    images: captures.flatMap((image) => {
      const baseline = changed.get(image)
      const current = save(image, 'audit')
      return baseline ? [{ ...save(baseline, 'previous'), historical: true }, current] : [current]
    })
  }))
}

async function prepareAudit() {
  const runId = Number(process.env.GITHUB_RUN_ID)
  const run = await readActionsApi(`actions/runs/${runId}`)
  if (
    run.id !== runId ||
    run.run_attempt !== Number(process.env.GITHUB_RUN_ATTEMPT) ||
    run.head_sha !== process.env.GITHUB_SHA ||
    run.event !== process.env.GITHUB_EVENT_NAME
  ) {
    throw new Error('UI audit run does not match the current invocation')
  }
  const specs = JSON.parse(process.env.UI_AUDIT_SPECS)
  verifyAuditRun(run)
  const captures = selectCaptureArtifacts(
    run,
    captureJobs(run.id, run.run_attempt),
    auditArtifacts(run.id)
  )
  const { images } = await loadAuditProof(run, specs, captures)
  const { changed = new Map(), removed = [], summary } = await compareBaseline(run, images)
  mkdirSync('ui-review-packet', { recursive: true })
  writePacket(prepareGroups([...images.values()], changed, removed), true)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`)
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  await prepareAudit()
}

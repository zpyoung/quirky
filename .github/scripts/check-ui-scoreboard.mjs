import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const inventory = JSON.parse(readFileSync('config/ui-scoreboard.json', 'utf8'))
const tracked = new Set(
  execFileSync('git', ['ls-files', '-z', '--', 'tests/e2e/'], { encoding: 'utf8' }).split('\0')
)
const keys = 'artifacts,id,runId,sourceSha,specs'
const sha = /^[a-f0-9]{40}$/
const storyPath = (path) =>
  !/[\p{Cc}\\]/u.test(path) &&
  path.split('/').every((part) => part && part !== '..' && part !== '.')
const seen = new Set()

function validSet(items, isValid) {
  return (
    Array.isArray(items) &&
    items.length > 0 &&
    items.every((item) => typeof item === 'string' && isValid(item)) &&
    new Set(items).size === items.length
  )
}

if (
  inventory?.schemaVersion !== 1 ||
  !Array.isArray(inventory.entries) ||
  !inventory.entries.length
) {
  throw new Error('UI scoreboard requires schemaVersion 1 and at least one entry')
}
for (const entry of inventory.entries) {
  if (
    !entry ||
    Object.keys(entry).sort().join(',') !==
      (Object.hasOwn(entry, 'surfaces') ? `${keys},surfaces` : keys) ||
    typeof entry.id !== 'string' ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id) ||
    seen.has(entry.id) ||
    typeof entry.sourceSha !== 'string' ||
    !sha.test(entry.sourceSha) ||
    !Number.isSafeInteger(entry.runId) ||
    entry.runId < 1 ||
    !validSet(entry.specs, (file) => file.endsWith('.spec.ts') && tracked.has(file)) ||
    !validSet(entry.artifacts, (name) => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) ||
    (Object.hasOwn(entry, 'surfaces') && !validSet(entry.surfaces, storyPath))
  ) {
    throw new Error(`Invalid UI scoreboard entry: ${JSON.stringify(entry)}`)
  }
  seen.add(entry.id)
}
console.log(`Checked ${seen.size} UI scoreboard entries.`)

const [, , mode, base, prHead, ...unexpected] = process.argv
if (mode !== undefined) {
  if (mode !== '--pr' || !sha.test(base ?? '') || !sha.test(prHead ?? '') || unexpected.length) {
    throw new Error('Usage: check-ui-scoreboard.mjs [--pr <diff-base-sha> <pr-head-sha>]')
  }

  const { readPrDiff } = await import('../../config/scripts/pr-merge-diff.mjs')
  const { visualSurfaces } = await import('../../config/scripts/pr-visual-scope.mjs')
  const {
    coveredUiSurfaces,
    isUiEvidenceDiff,
    isUiEvidenceRun,
    latestUiJobs,
    passesUiEvidence,
    uiArtifactMatches
  } = await import('../../config/scripts/ci-ui-evidence.mjs')
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  const head = git('rev-parse', 'HEAD')
  if (git('rev-parse', 'HEAD^2') !== prHead) {
    throw new Error(
      'UI evidence must be checked against the PR merge checkout for the expected head'
    )
  }

  const missing = new Set(visualSurfaces(readPrDiff(base, head)))
  if (!missing.size) {
    throw new Error(
      'No changed surface found for the selected visual check. Identify the rendered or test surface in the PR diff.'
    )
  }

  const repo = process.env.GITHUB_REPOSITORY
  if (!repo || !process.env.GH_TOKEN) {
    throw new Error(
      'UI evidence verification needs GITHUB_REPOSITORY and GH_TOKEN with actions:read'
    )
  }

  function actions(path, args = []) {
    return JSON.parse(
      execFileSync('gh', ['api', ...args, `repos/${repo}/actions/${path}`], {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024
      })
    )
  }

  function fetchCommit(source) {
    if (spawnSync('git', ['cat-file', '-e', `${source}^{commit}`]).status === 0) {
      return true
    }
    const token = Buffer.from(`x-access-token:${process.env.GH_TOKEN}`).toString('base64')
    return (
      spawnSync('git', ['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', source], {
        env: {
          ...process.env,
          GIT_CONFIG_COUNT: '1',
          GIT_CONFIG_KEY_0: 'http.extraHeader',
          GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${token}`
        }
      }).status === 0
    )
  }

  const sources = new Map()
  function revisionMatches(source) {
    if (!sources.has(source)) {
      const matches =
        source === head ||
        (fetchCommit(source) &&
          isUiEvidenceDiff(
            git('diff', '--name-only', '--no-renames', '-z', source, head, '--')
              .split('\0')
              .filter(Boolean)
          ))
      sources.set(source, matches)
    }
    return sources.get(source)
  }

  function loadManifest(runId, artifact) {
    const temp = mkdtempSync(join(tmpdir(), 'quirky-ui-proof-'))
    try {
      execFileSync('gh', [
        'run',
        'download',
        String(runId),
        '--repo',
        repo,
        '--name',
        artifact.name,
        '--dir',
        temp
      ])
      const manifestPath = join(temp, 'ui-proof.json')
      if (statSync(manifestPath).size > 1024 * 1024) {
        throw new Error(`Oversized UI manifest in run ${runId}`)
      }
      // The CLI downloads by name. Verify that the immutable artifact we listed still exists.
      const current = actions(`artifacts/${artifact.id}`)
      if (
        current.id !== artifact.id ||
        current.name !== artifact.name ||
        current.expired !== false
      ) {
        throw new Error(`UI manifest changed during download in E2E run ${runId}`)
      }
      return JSON.parse(readFileSync(manifestPath, 'utf8'))
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }

  const runs = new Map()
  function runEvidence(runId) {
    if (runs.has(runId)) {
      return runs.get(runId)
    }
    const evidence = []
    const run = actions(`runs/${runId}`)
    if (run.id === runId && isUiEvidenceRun(run)) {
      const pages = actions(`runs/${runId}/artifacts?per_page=100`, ['--paginate', '--slurp'])
      const artifacts = pages.flatMap((page) => page.artifacts)
      const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]))
      const jobPages = actions(`runs/${runId}/jobs?filter=all&per_page=100`, [
        '--paginate',
        '--slurp'
      ])
      const jobs = jobPages.flatMap((page) => page.jobs)
      if (
        !jobPages.length ||
        jobPages.some((page) => page.total_count !== jobs.length) ||
        new Set(jobs.map((job) => job.id)).size !== jobs.length
      ) {
        throw new Error(`Incomplete E2E job history for run ${runId}`)
      }
      const lanes = latestUiJobs(run, jobs)
      for (const artifact of artifacts) {
        const proof = /^e2e-ui-proof-([1-9]\d*)-attempt-[1-9]\d*$/.exec(artifact.name)
        const lane = proof && lanes.get(Number(proof[1]))
        if (!uiArtifactMatches(lane, artifact)) {
          continue
        }
        const manifest = loadManifest(runId, artifact)
        if (
          !sha.test(manifest?.sourceSha ?? '') ||
          !validSet(
            manifest.specs,
            (spec) => spec.startsWith('tests/e2e/') && spec.endsWith('.spec.ts')
          ) ||
          !Array.isArray(manifest.screenshotIds) ||
          !manifest.screenshotIds.length ||
          manifest.screenshotIds.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
          new Set(manifest.screenshotIds).size !== manifest.screenshotIds.length
        ) {
          throw new Error(`Invalid UI manifest in E2E run ${runId}`)
        }
        evidence.push({
          sourceSha: manifest.sourceSha,
          specs: manifest.specs,
          artifacts: manifest.screenshotIds
            .map((id) => byId.get(id))
            .filter((screenshot) => uiArtifactMatches(lane, screenshot, true))
            .map((screenshot) => screenshot.name)
        })
      }
    }
    runs.set(runId, evidence)
    return evidence
  }

  for (const entry of inventory.entries) {
    const covered = coveredUiSurfaces(entry, missing, tracked)
    if (
      covered.length &&
      revisionMatches(entry.sourceSha) &&
      passesUiEvidence(entry, runEvidence(entry.runId))
    ) {
      for (const file of covered) {
        missing.delete(file)
      }
    }
  }
  if (missing.size) {
    throw new Error(
      `Missing passing E2E screenshot evidence for:\n${[...missing].map((file) => `  ${file}`).join('\n')}\n` +
        'Dispatch targeted e2e.yml for the tested SHA, then record its run ID, passing specs, screenshot artifact names and covered paths (surfaces) in config/ui-scoreboard.json.'
    )
  }
  console.log('Verified live Actions screenshot evidence for the selected UI surfaces.')
}

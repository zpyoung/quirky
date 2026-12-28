import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readActionsApi } from './ci-actions-api.mjs'
import {
  independentApproval,
  loadProof,
  pixelsChanged,
  screenCases
} from './ui-review-evidence.mjs'
import { GALLERY_SPEC, loadReviewPlan, loadScoreboard } from './ui-review-plan.mjs'
import { isDirectInvocation } from './script-entry-detection.mjs'

const output = 'ui-review-packet'

function save(image, role) {
  const path = `${role}-${image.name}.png`
  writeFileSync(join(output, path), image.data)
  return { label: `${role}: ${image.name}`, path }
}

export function prepareGroups(plan, proof, before, persist = save) {
  const reference = proof.images.get(`${plan.referenceSpec}:${plan.referenceImage}`)
  if (!reference) {
    throw new Error(`Missing sibling capture ${plan.referenceImage} from ${plan.referenceSpec}`)
  }
  const sibling = persist(reference, 'reference')
  const differences = new Set()
  const groups = []
  const surfaces = [...plan.surfaces]
  if (proof.tests.some((test) => test.spec === GALLERY_SPEC)) {
    for (const platform of ['desktop', 'mobile']) {
      const prefix = `gallery-${platform}`
      if (!surfaces.some((surface) => surface.prefix === prefix)) {
        surfaces.push({ platform, prefix, spec: GALLERY_SPEC })
      }
    }
  }
  for (const surface of surfaces) {
    const matrix =
      surface.spec === GALLERY_SPEC
        ? { states: ['empty', 'loading', 'error', 'disconnected'], remote: false }
        : plan
    const cases = screenCases(proof, matrix, surface)
    const passed = proof.tests.filter(
      (test) => test.spec === surface.spec && /\b(?:keyboard|latency)\b/i.test(test.title)
    )
    const context = {
      intent: plan.intent,
      reference: plan.reference,
      interactions: `${plan.interactions}\nPassing checks: ${passed.map(({ title }) => title).join('; ')}`
    }
    for (const image of cases) {
      const images = [sibling]
      if (before) {
        const previous = before.images.get(`${surface.spec}:${image.name}`)
        if (!previous) {
          throw new Error(`Missing before capture ${image.name}`)
        }
        images.push(persist(previous, 'before'))
        if (
          (surface.stable || surface.spec === GALLERY_SPEC) &&
          pixelsChanged(previous.data, image.data)
        ) {
          differences.add(image.name)
        }
      }
      images.push(persist(image, 'after'))
      groups.push({ ...context, name: image.name, images })
    }
  }
  const expected = new Set(plan.expectedChanges ?? [])
  const unexpected = [...differences].filter((name) => !expected.has(name))
  const stale = [...expected].filter((name) => !differences.has(name))
  if (unexpected.length || stale.length) {
    throw new Error(
      `Pixel comparison failed. Unexpected changes: ${unexpected.join(', ') || 'none'}. Stale expectations: ${stale.join(', ') || 'none'}. Inspect the paired PNGs before updating expectedChanges.`
    )
  }
  return groups
}

async function preparePr(pr) {
  const head = pr.head.sha
  const base = execFileSync('git', ['merge-base', 'HEAD^1', head], { encoding: 'utf8' }).trim()
  const review = loadReviewPlan(base, head)
  const { entry, before } = loadScoreboard(base, head, review)
  const proof = await loadProof(entry)
  const groups = prepareGroups(review.plan, proof, before && (await loadProof(before)))
  const reviews = []
  for (let page = 1; ; page++) {
    const items = await readActionsApi(`pulls/${pr.number}/reviews?per_page=100&page=${page}`)
    reviews.push(...items)
    if (items.length < 100) {
      break
    }
  }
  const approved = independentApproval(reviews, { head, author: pr.user.login, runId: entry.runId })
  appendFileSync(process.env.GITHUB_OUTPUT, `approved=${approved}\nrun=${entry.runId}\n`)
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `Review the **ui-review-packet** artifact before reading the diff. ${groups.length} comparisons from [E2E ${entry.runId}](https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${entry.runId}).\n\nIndependent approval on this head: ${approved ? 'yes' : 'not recorded'}.\n`
  )
  return groups
}

async function prepareAudit() {
  const specs = JSON.parse(process.env.UI_AUDIT_SPECS)
  const { images } = await loadProof(
    { specs, sourceSha: process.env.GITHUB_SHA, runId: Number(process.env.GITHUB_RUN_ID) },
    true
  )
  const captures = [...images.values()]
  const history = await readActionsApi(
    'actions/workflows/ui-audit.yml/runs?branch=main&status=success&per_page=1'
  )
  const [previous] = history.workflow_runs
  if (previous && Date.now() - Date.parse(previous.created_at) < 13 * 86_400_000) {
    const previousProof = await loadProof(
      { specs: [GALLERY_SPEC], sourceSha: previous.head_sha, runId: previous.id },
      true
    )
    const changes = []
    for (const [key, image] of images) {
      if (image.spec !== GALLERY_SPEC) {
        continue
      }
      const baseline = previousProof.images.get(key)
      if (!baseline || pixelsChanged(baseline.data, image.data)) {
        changes.push(image.name)
        if (baseline) {
          save(baseline, 'previous')
        }
      }
    }
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `Gallery pixel changes since run ${previous.id}: ${changes.join(', ') || 'none'}.\\n`
    )
  }
  const groups = [
    ['Settings and activity', captures.filter((image) => image.spec !== GALLERY_SPEC)],
    ...['populated', 'error', 'empty', 'long', 'disconnected', 'loading'].map((state) => [
      state,
      captures.filter((image) => image.spec === GALLERY_SPEC && image.name.endsWith(`-${state}`))
    ])
  ]
  return groups.map(([name, cases]) => {
    if (cases.length < 2) {
      throw new Error(`Audit needs comparable examples of ${name}`)
    }
    return {
      name,
      intent:
        'Compare related screens across the product. Identify recurring inconsistencies and the shared control that should change.',
      reference:
        'Settings rows, workspace pickers, approval dialogs, notifications and agent activity in the gallery.',
      interactions:
        'Compare the visible primary action, keyboard affordances, error recovery and information density.',
      images: cases.map((image) => save(image, 'audit'))
    }
  })
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  const audit = process.argv[2] === '--audit'
  mkdirSync(output, { recursive: true })
  const groups = audit
    ? await prepareAudit()
    : await preparePr(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request)
  writeFileSync(join(output, 'manifest.json'), JSON.stringify({ groups, audit }, null, 2))
  const index = groups.flatMap(({ name, images }) => [
    `## ${name}`,
    '',
    ...images.map(({ path, label }) => `![${label}](${path})`),
    ''
  ])
  writeFileSync(
    join(output, 'review.md'),
    ['# Compare these screens before opening the diff', '', ...index].join('\n')
  )
}

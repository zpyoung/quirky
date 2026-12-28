import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { isUiEvidenceDiff, uiScoreboard as scoreboard } from './ci-ui-evidence.mjs'
import { readPrDiff } from './pr-merge-diff.mjs'
import { GALLERY_SPEC, usesGallery, visualSurfaces } from './pr-visual-scope.mjs'
import { isDirectInvocation } from './script-entry-detection.mjs'

const planPath = /^config\/ui-reviews\/([a-z0-9]+(?:-[a-z0-9]+)*)\.json$/
const fileStem = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const specPath = /^tests\/e2e\/[\w/-]+\.spec\.ts$/

function requirePlan(condition, message) {
  if (!condition) {
    throw new Error(`UI review: ${message}`)
  }
}

export function validatePlan(plan, sources, tracked) {
  const known = (path) => typeof path === 'string' && tracked.has(path)
  const spec = (path) => known(path) && specPath.test(path)
  requirePlan(
    ['routine', 'change', 'new', 'redesign'].includes(plan.kind),
    'choose routine, change, new or redesign'
  )
  requirePlan(
    known(plan.reference) && spec(plan.referenceSpec) && fileStem.test(plan.referenceImage ?? ''),
    'identify the sibling source, its spec and screenshot'
  )
  for (const field of ['intent', 'interactions']) {
    requirePlan(
      typeof plan[field] === 'string' && plan[field].trim().length >= 12,
      `describe ${field}`
    )
  }
  requirePlan(
    Array.isArray(plan.reuse) &&
      plan.reuse.length &&
      plan.reuse.every((name) => typeof name === 'string' && name.trim()),
    'name the components to reuse'
  )
  if (plan.kind === 'new' || plan.kind === 'redesign') {
    requirePlan(
      known(plan.mockup) && /\.(?:svg|html|png|webp)$/.test(plan.mockup),
      'include a tracked visual mockup'
    )
  }
  requirePlan(
    typeof plan.remote === 'boolean' &&
      Array.isArray(plan.states) &&
      plan.states.every((state) => fileStem.test(state)),
    'declare states and whether remote latency applies'
  )
  requirePlan(Array.isArray(plan.surfaces) && plan.surfaces.length, 'identify the affected screens')
  const prefixes = new Set()
  const covered = new Set()
  const specs = new Set()
  for (const file of sources) {
    if (spec(file)) {
      specs.add(file)
    }
  }
  for (const surface of plan.surfaces) {
    const { prefix, platform, sources: paths } = surface
    requirePlan(
      fileStem.test(prefix ?? '') && !prefixes.has(prefix) && spec(surface.spec),
      'each screen needs a unique capture prefix and tracked spec'
    )
    requirePlan(
      ['desktop', 'mobile'].includes(platform) && Array.isArray(paths) && paths.length,
      `declare platform and source paths for ${prefix}`
    )
    for (const file of sources) {
      if (
        (file.startsWith('mobile/') && platform !== 'mobile') ||
        (file.startsWith('src/renderer/') && platform !== 'desktop')
      ) {
        continue
      }
      if (
        paths.some(
          (path) =>
            typeof path === 'string' &&
            (file === path || (path.endsWith('/') && file.startsWith(path)))
        )
      ) {
        covered.add(file)
      }
    }
    prefixes.add(prefix)
    specs.add(surface.spec)
  }
  // Before capture has only the declared paths, which may name a parent directory.
  const declared = plan.surfaces.flatMap((surface) => surface.sources)
  const directories = declared.filter((path) => typeof path === 'string' && path.endsWith('/'))
  if (
    sources.some(usesGallery) ||
    declared.some((path) => typeof path === 'string' && usesGallery(path)) ||
    trackedGalleryUnder(tracked, directories)
  ) {
    specs.add(GALLERY_SPEC)
  }
  const missing = sources.filter((file) => !covered.has(file) && !specs.has(file))
  requirePlan(!missing.length, `uncovered sources: ${missing.join(', ')}`)
  // A sibling image identifies a reference, not an extra surface changed by this PR.
  const compareGallery = specs.has(GALLERY_SPEC)
  specs.add(plan.referenceSpec)
  return { specs: [...specs].sort(), compareGallery }
}

function trackedGalleryUnder(tracked, directories) {
  if (directories.length) {
    for (const file of tracked) {
      if (usesGallery(file) && directories.some((directory) => file.startsWith(directory))) {
        return true
      }
    }
  }
  return false
}

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trimEnd()
const changed = (from, to, ...options) =>
  git('diff', '--name-only', '--no-renames', '-z', ...options, from, to, '--')
    .split('\0')
    .filter(Boolean)

export function loadReviewPlan(
  base,
  head,
  {
    diffBase = base,
    diffHead = head,
    visualChange = process.env.QUIRKY_VISUAL_CHANGE === 'true'
  } = {}
) {
  const surfaces = (from, to) => visualSurfaces({ ...readPrDiff(from, to), visualChange })
  const sources = surfaces(diffBase, diffHead)
  const paths = changed(diffBase, diffHead, '--diff-filter=A').filter((file) => planPath.test(file))
  requirePlan(
    paths.length === 1,
    'add one config/ui-reviews/<id>.json. See docs/STYLEGUIDE.md → UI review.'
  )
  const [file] = paths
  const plan = JSON.parse(readFileSync(file, 'utf8'))
  const tracked = new Set(git('ls-files', '-z').split('\0'))
  const { specs, compareGallery } = validatePlan(plan, sources, tracked)
  const first = git('log', '-1', '--diff-filter=A', '--format=%H', `${base}..${head}`, '--', file)
  requirePlan(first, 'the review plan must be committed on this branch')
  const planBase = git('merge-base', base, first)
  if (plan.kind !== 'routine') {
    requirePlan(
      surfaces(planBase, first).every((path) => path.startsWith('tests/e2e/')),
      'commit the design plan before the first UI change'
    )
    const initial = JSON.parse(git('show', `${first}:${file}`))
    const original = new Set(git('ls-tree', '-r', '--name-only', '-z', first).split('\0'))
    requirePlan(
      initial.kind === plan.kind &&
        initial.intent?.trim() &&
        original.has(initial.reference) &&
        initial.interactions?.trim() &&
        initial.reuse?.length &&
        Array.isArray(initial.states),
      'record the reference, intent, states, interactions and components before implementation'
    )
    if (['new', 'redesign'].includes(plan.kind)) {
      requirePlan(
        original.has(initial.mockup) && initial.mockup === plan.mockup,
        'commit the mockup with the design'
      )
    }
  }
  return { id: basename(file, '.json'), plan, specs, sources, planBase, compareGallery }
}

export function loadScoreboard(base, head, { id, specs, plan, planBase }) {
  const existing = new Set(
    JSON.parse(git('show', `${base}:${scoreboard}`)).entries.map((item) => item.id)
  )
  const entries = JSON.parse(readFileSync(scoreboard, 'utf8')).entries
  const entry = entries.find((item) => item.id === id)
  requirePlan(entry && !existing.has(id), `record fresh E2E evidence for ${id}`)
  requirePlan(
    specs.every((spec) => entry.specs.includes(spec)),
    `dispatch these specs together: ${JSON.stringify(specs)}`
  )
  // Match the scoreboard's tested merge tree, including changes from a newer base.
  requirePlan(
    isUiEvidenceDiff(changed(entry.sourceSha, 'HEAD')),
    'source changed after capture; run E2E again'
  )
  if (plan.kind === 'new') {
    return { entry }
  }
  const before = entries.find((item) => item.id === `${id}-before`)
  requirePlan(
    before &&
      !existing.has(before.id) &&
      git('merge-base', before.sourceSha, head) === before.sourceSha &&
      git('merge-base', planBase, before.sourceSha) === planBase,
    `record ${id}-before at the branch point or a capture-only commit`
  )
  const beforeBase = git('merge-base', base, before.sourceSha)
  requirePlan(
    changed(beforeBase, before.sourceSha).every((file) =>
      /^(?:tests\/e2e\/|config\/ui-reviews\/|docs\/)/.test(file)
    ),
    'before screenshots must use the unchanged application'
  )
  return { entry, before }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  const head = process.env.UI_HEAD || 'HEAD'
  const base = git('merge-base', process.env.UI_BASE || 'origin/main', head)
  const args = process.argv.slice(2)
  const { specs, sources } = loadReviewPlan(base, head, {
    visualChange: args.includes('--visual-change') || process.env.QUIRKY_VISUAL_CHANGE === 'true'
  })
  console.log(JSON.stringify(args.includes('--surfaces') ? sources : specs))
}

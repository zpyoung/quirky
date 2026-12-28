import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { isDocsOnlyPath } from './pr-code-change-scope.mjs'
import { isDirectInvocation } from './script-entry-detection.mjs'

export const GALLERY_SPEC = 'tests/e2e/ui-gallery.spec.ts'
const planPath = /^config\/ui-reviews\/([a-z0-9]+(?:-[a-z0-9]+)*)\.json$/
const fileStem = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const specPath = /^tests\/e2e\/[\w/-]+\.spec\.ts$/
const testSupport = /\.(?:test|spec)\.[cm]?[jt]sx?$|\/(?:__tests__|test-support|fixtures)\//
const uiRoots = /^(?:src\/renderer\/|mobile\/(?:src|app|web-entry)\/|plugins\/|tests\/ui-gallery\/)/

export function isUiSource(file) {
  return (
    uiRoots.test(file) &&
    !testSupport.test(file) &&
    (/\.(?:[jt]sx|css|html|svg|woff2?)$/.test(file) ||
      /\/(?:theme|themes|styles|appearance)\/.*\.[jt]s$|(?:-styles?|-theme|-tokens?|\.styles)\.[jt]s$/.test(
        file
      ))
  )
}

export function usesGallery(file) {
  return (
    isUiSource(file) &&
    /^(?:tests\/ui-gallery\/|src\/renderer\/src\/(?:assets\/|components\/ui\/|components\/settings\/SettingsFormControls\.)|mobile\/src\/(?:theme\/|components\/(?:MobilePreview|MobileSwitch|PickerListContent|ConfirmContent|SetupHookTrustContent)\.))/.test(
      file
    )
  )
}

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
  const specs = new Set([plan.referenceSpec])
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
  const missing = sources.filter((file) => !covered.has(file))
  requirePlan(!missing.length, `uncovered sources: ${missing.join(', ')}`)
  if (sources.some(usesGallery)) {
    specs.add(GALLERY_SPEC)
  }
  return [...specs].sort()
}

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trimEnd()
const changed = (from, to, ...options) =>
  git('diff', '--name-only', '--no-renames', '-z', ...options, from, to, '--')
    .split('\0')
    .filter(Boolean)

export function loadReviewPlan(base, head) {
  const files = changed(base, head)
  const sources = files.filter(isUiSource)
  const paths = changed(base, head, '--diff-filter=A').filter((file) => planPath.test(file))
  requirePlan(
    paths.length === 1,
    'add one config/ui-reviews/<id>.json. See docs/STYLEGUIDE.md → UI review.'
  )
  const [file] = paths
  const plan = JSON.parse(readFileSync(file, 'utf8'))
  const tracked = new Set(git('ls-files', '-z').split('\0'))
  const specs = validatePlan(plan, sources, tracked)
  if (plan.kind !== 'routine') {
    const first = git('log', '-1', '--diff-filter=A', '--format=%H', `${base}..${head}`, '--', file)
    requirePlan(
      first && !changed(base, first).some(isUiSource),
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
  return { id: basename(file, '.json'), plan, specs }
}

const scoreboard = 'config/ui-scoreboard.json'

// Only the review side can change without invalidating what the capture workflow ran.
export function canReuseUiCapture(files) {
  return files.every(
    (file) =>
      isDocsOnlyPath(file) ||
      file === scoreboard ||
      file === '.github/workflows/pr.yml' ||
      /^config\/scripts\/ui-review-(?:plan|packet|evidence)(?:\.test)?\.mjs$/.test(file)
  )
}

export function loadScoreboard(base, head, { id, specs, plan }) {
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
  const since = changed(entry.sourceSha, head)
  requirePlan(
    git('merge-base', entry.sourceSha, head) === entry.sourceSha && canReuseUiCapture(since),
    'source changed after capture; run E2E again'
  )
  if (plan.kind === 'new') {
    return { entry }
  }
  const before = entries.find((item) => item.id === `${id}-before`)
  requirePlan(
    before &&
      !existing.has(before.id) &&
      git('merge-base', before.sourceSha, head) === before.sourceSha,
    `record ${id}-before at the branch point or a capture-only commit`
  )
  requirePlan(
    changed(base, before.sourceSha).every((file) =>
      /^(?:tests\/e2e\/|config\/ui-reviews\/|docs\/)/.test(file)
    ),
    'before screenshots must use the unchanged application'
  )
  return { entry, before }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  if (process.argv[2] === '--classify') {
    const files = readFileSync(0, 'utf8').split('\0')
    console.log(`ui_evidence=${files.some((file) => isUiSource(file) || planPath.test(file))}`)
  } else {
    const head = process.env.UI_HEAD || 'HEAD'
    const base = git('merge-base', process.env.UI_BASE || 'origin/main', head)
    console.log(JSON.stringify(loadReviewPlan(base, head).specs))
  }
}

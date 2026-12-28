import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { selectPrE2eSpecs } from './pr-e2e-source-routing.mjs'
import { GALLERY_SPEC, storybookPlays, visualScope, visualSurfaces } from './pr-visual-scope.mjs'
import { validatePlan } from './ui-review-plan.mjs'

const file = 'src/renderer/src/workspace/Panel.tsx'
function context(entries, visualChange) {
  return { files: Object.keys(entries), lines: new Map(Object.entries(entries)), visualChange }
}

test('selects removed product markup, styles and assets but not tests or helpers', () => {
  const changes = context({
    [file]: 'return <Dialog title={title} />',
    'mobile/src/theme/colors.css': '',
    'plugins/tools/src/icons/play.svg': '',
    'plugins/tools/src/icons/play.test.tsx': '<Fixture />',
    'src/renderer/src/workspace/usePanel.ts': 'return query.data',
    'mobile/app/README.md': '<div />',
    'plugins/tools/src/other.tsx': 'function convert<T>(input: T) {'
  })
  assert.deepEqual(visualScope(changes), {
    visual: true,
    storybook: false,
    e2e_specs: ['tests/e2e/storybook-gallery.spec.ts']
  })
  assert.deepEqual(visualSurfaces(changes), [
    file,
    'mobile/src/theme/colors.css',
    'plugins/tools/src/icons/play.svg'
  ])
})

test('harness-only changes select verification without requiring rendered screenshots', () => {
  for (const path of ['.github/workflows/e2e.yml', 'config/vitest.config.ts']) {
    const changes = context({ [path]: '' })
    assert.deepEqual(visualScope(changes), {
      visual: false,
      storybook: true,
      e2e_specs: [
        ...(path.endsWith('e2e.yml') ? ['tests/e2e/ui-evidence.spec.ts'] : []),
        'tests/e2e/storybook-issues.spec.ts'
      ]
    })
    assert.deepEqual(visualSurfaces(changes), [])
  }
})

test('the shared E2E launcher exercises screenshot publication on its own', () => {
  const changes = context({ 'package.json': '"test:e2e": "playwright test"' })
  assert.deepEqual(visualScope(changes).e2e_specs, ['tests/e2e/ui-evidence.spec.ts'])
})

test('explicit story inputs require evidence even without markup', () => {
  const changes = context({
    'config/storybook/preview.ts': 'export const hooks = []',
    'tests/e2e/storybook-mobile.spec.ts': '',
    'tests/e2e/helpers/storybook-mobile.ts': '',
    'mobile/src/Screen.stories.tsx': 'export const Default = {}'
  })
  assert.deepEqual(visualScope(changes), {
    visual: true,
    storybook: true,
    e2e_specs: ['tests/e2e/storybook-issues.spec.ts']
  })
  assert.deepEqual(visualSurfaces(changes), changes.files)
})

test('focuses one edited play and widens on shared preview or removed story', () => {
  const story = 'config/storybook/button.stories.tsx'
  const input = { ...context({ [story]: 'export const First = {}' }), edited: [story] }
  assert.deepEqual(storybookPlays(input), [story])
  assert.deepEqual(storybookPlays({ ...input, edited: [] }), [])
  assert.deepEqual(storybookPlays({ ...input, files: [story, 'config/storybook/preview.ts'] }), [])
})

test('human flag covers copy and state-only edits without matching incidental protected files', () => {
  const changes = {
    'src/renderer/src/hooks/useTitle.ts': 'return "New title"',
    'src/renderer/src/i18n/locales/en.json': '"title": "New title"'
  }
  assert.deepEqual(visualScope(context(changes)), {
    visual: false,
    storybook: false,
    e2e_specs: []
  })
  assert.deepEqual(visualScope(context(changes, true)), {
    visual: true,
    storybook: false,
    e2e_specs: []
  })
  assert.deepEqual(visualSurfaces(context(changes, true)), Object.keys(changes))
})

test('shared mobile preview dependencies select gallery for routing and before capture', () => {
  const sources = [
    'mobile/src/components/AgentStateDot.tsx',
    'mobile/src/components/LoadingSpinner.tsx',
    'mobile/src/components/MobileLoadErrorState.tsx',
    'mobile/src/components/MobileRichMarkdownToolbar.tsx',
    'mobile/src/components/MobileSearchField.tsx',
    'mobile/src/components/MobileSegmentedControl.tsx',
    'mobile/src/components/StatusDot.tsx',
    'mobile/src/needs-you/NeedsYouButton.tsx',
    'mobile/src/notifications/NotificationDeliverySection.tsx',
    'mobile/src/settings/SettingsNavRow.tsx'
  ]
  for (const source of sources) {
    assert.ok(selectPrE2eSpecs([source]).includes(GALLERY_SPEC), source)
    assert.deepEqual(visualSurfaces(context({ [source]: '' }, false)), [source])
    const plan = fixturePlan([source], 'mobile')
    assert.deepEqual(validatePlan(plan, [], new Set([reference, spec, source])), {
      specs: [spec, GALLERY_SPEC],
      compareGallery: true
    })
  }
  assert.deepEqual(
    selectPrE2eSpecs(['mobile/src/components/MobileRichMarkdownToolbar.test.tsx']),
    []
  )
})

test('gallery assertion changes run the gallery without requiring product evidence', () => {
  const helper = 'tests/e2e/helpers/ui-gallery-checks.ts'
  const changes = context({ [helper]: '' }, false)
  assert.deepEqual(selectPrE2eSpecs([helper]), [GALLERY_SPEC])
  assert.deepEqual(visualScope(changes), {
    visual: false,
    storybook: false,
    e2e_specs: [GALLERY_SPEC]
  })
  assert.deepEqual(visualSurfaces(changes), [])
})

const reference = 'src/renderer/src/components/Screen.tsx'
const spec = 'tests/e2e/screen.spec.ts'
const planPath = 'config/ui-reviews/screen.json'
const scoreboard = 'config/ui-scoreboard.json'
const planModule = new URL('./ui-review-plan.mjs', import.meta.url)

function fixturePlan(sources, platform = 'desktop', kind = 'routine') {
  return {
    kind,
    reference,
    referenceImage: 'screen-reference',
    referenceSpec: spec,
    intent: 'Improve the workspace list.',
    interactions: 'Open and close the workspace list.',
    reuse: ['Workspace row'],
    states: [],
    remote: false,
    surfaces: [{ prefix: 'screen', platform, sources, spec }]
  }
}

function fixtureRepo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ui-review-plan-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const write = (path, value) => {
    const destination = join(cwd, path)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const commit = (message) => {
    git('add', '.')
    git('commit', '-qm', message)
    return git('rev-parse', 'HEAD')
  }

  git('init', '-qb', 'feature')
  git('config', 'user.name', 'UI Review Test')
  git('config', 'user.email', 'ui-review@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.hooksPath', join(cwd, '.git', 'fixture-hooks'))
  write(reference, 'export const screen = <div />\n')
  write(spec, '')
  write(scoreboard, { entries: [] })
  const initial = commit('Initial files')
  return { cwd, git, write, commit, initial }
}

test('before capture includes the gallery when a broad source directory contains shared UI', () => {
  const plan = fixturePlan(['src/renderer/src/components/'])
  const tracked = new Set([reference, spec, 'src/renderer/src/components/ui/button.tsx'])
  assert.deepEqual(validatePlan(plan, [], tracked), {
    specs: [spec, GALLERY_SPEC],
    compareGallery: true
  })
})

test('local --visual-change exposes locale-only surfaces with either flag order', (t) => {
  const { cwd, write, commit, initial } = fixtureRepo(t)
  const locale = 'src/renderer/src/i18n/locales/en.json'
  write(planPath, fixturePlan([locale]))
  write(locale, { title: 'Workspace' })
  commit('Add plan and locale')
  for (const flags of [
    ['--visual-change', '--surfaces'],
    ['--surfaces', '--visual-change']
  ]) {
    const result = execFileSync(process.execPath, [fileURLToPath(planModule), ...flags], {
      cwd,
      env: { ...process.env, UI_BASE: initial, UI_HEAD: 'HEAD', QUIRKY_VISUAL_CHANGE: 'false' }
    })
    assert.deepEqual(JSON.parse(result), [locale])
  }
})

test('local --visual-change rejects a design plan committed after a locale change', (t) => {
  const { cwd, write, commit, initial } = fixtureRepo(t)
  const locale = 'src/renderer/src/i18n/locales/en.json'
  write(locale, { title: 'Workspace' })
  commit('Change the locale')
  write(planPath, fixturePlan([locale], 'desktop', 'change'))
  commit('Add the design plan late')

  assert.throws(
    () =>
      execFileSync(process.execPath, [fileURLToPath(planModule), '--visual-change'], {
        cwd,
        env: { ...process.env, UI_BASE: initial, UI_HEAD: 'HEAD', QUIRKY_VISUAL_CHANGE: 'false' },
        stdio: 'pipe'
      }),
    /commit the design plan before the first UI change/
  )
})

test('a passing capture older than the plan branch point cannot serve as the baseline', (t) => {
  const { cwd, write, commit, initial } = fixtureRepo(t)
  write(reference, 'export const screen = <nav />\n')
  const base = commit('Upstream screen changed')
  write(planPath, fixturePlan([reference]))
  write(reference, 'export const screen = <section />\n')
  const after = commit('Change the existing screen')
  write(scoreboard, {
    entries: [
      { id: 'screen', sourceSha: after, specs: [spec] },
      { id: 'screen-before', sourceSha: initial, specs: [spec] }
    ]
  })
  const head = commit('Record an obsolete baseline')
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import { loadReviewPlan, loadScoreboard } from ${JSON.stringify(planModule.href)}
        const [base, head] = process.argv.slice(1)
        loadScoreboard(base, head, loadReviewPlan(base, head))
      `,
          base,
          head
        ],
        { cwd, stdio: 'pipe' }
      ),
    /record screen-before at the branch point/
  )
})

test('merge review scopes current changes separately from plan and before history', (t) => {
  const { cwd, git, write, commit, initial } = fixtureRepo(t)
  const coincident = 'src/renderer/src/Coincident.tsx'
  const upstream = 'src/renderer/src/Upstream.tsx'
  write(planPath, fixturePlan([reference], 'desktop', 'change'))
  const before = commit('Design before UI changes')
  write(reference, 'export const screen = <main />\n')
  write(coincident, 'export const coincident = <aside />\n')
  const feature = commit('Implement the design')

  git('checkout', '-qb', 'main', initial)
  write(upstream, 'export const upstream = <nav />\n')
  write(coincident, 'export const coincident = <aside />\n')
  const base = commit('Independent upstream changes')

  git('checkout', '-q', 'feature')
  git('merge', '--no-ff', '--no-edit', base)
  const after = git('rev-parse', 'HEAD')
  const entries = [
    { id: 'screen', sourceSha: after, specs: [spec] },
    { id: 'screen-before', sourceSha: before, specs: [spec] }
  ]
  write(scoreboard, { entries })
  const head = commit('Record evidence after capture')

  git('checkout', '-q', '--detach', base)
  git('merge', '--no-ff', '--no-edit', head)
  const result = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
        import { loadReviewPlan, loadScoreboard } from ${JSON.stringify(planModule.href)}
        const [base, head, initial, feature] = process.argv.slice(1)
        const options = { diffBase: 'HEAD^1', diffHead: 'HEAD' }
        const review = loadReviewPlan(base, head, options)
        const unmerged = loadReviewPlan(initial, feature, options)
        console.log(JSON.stringify({
          sources: review.sources,
          unmergedSources: unmerged.sources,
          ...loadScoreboard(base, head, review)
        }))
      `,
      base,
      head,
      initial,
      feature
    ],
    { cwd, env: { ...process.env, QUIRKY_VISUAL_CHANGE: 'false' } }
  )
  assert.deepEqual(JSON.parse(result), {
    sources: [reference],
    unmergedSources: [reference],
    entry: entries[0],
    before: entries[1]
  })
})

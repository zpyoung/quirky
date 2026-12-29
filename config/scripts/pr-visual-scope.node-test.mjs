import assert from 'node:assert/strict'
import test from 'node:test'
import { storybookPlays, visualScope, visualSurfaces } from './pr-visual-scope.mjs'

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
  assert.deepEqual(visualScope(changes), { visual: true, storybook: false, e2e_specs: [] })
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

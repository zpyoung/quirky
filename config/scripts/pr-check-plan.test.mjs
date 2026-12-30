import { expect, it } from 'vitest'
import { planChecks } from './pr-check-plan.mjs'
import { staticInputs } from './pr-static-checks.mjs'

const plan = (files, overrides = {}) =>
  planChecks(
    {
      files,
      edited: files,
      lines: new Map(),
      base: 'HEAD',
      source: 'HEAD',
      links: [],
      imports: () => new Set(),
      visualChange: false,
      ...overrides
    },
    { PR_NUMBER: '41' }
  )

it('keeps a workflow reader mandatory through the mobile tool shortcut without a global build', () => {
  const { checks, decisions } = plan([
    '.github/workflows/mobile.yml',
    'config/scripts/run-mobile-ci-tests.mjs'
  ])
  expect(checks).toMatchObject({
    workflow_contracts: true,
    test: true,
    mobile_ci_tools: false,
    mobile: true,
    full: false,
    server: false,
    pack: false,
    updater: false
  })
  for (const [name, selected] of Object.entries(checks)) {
    if (!selected) {
      expect(decisions[name]).toMatch(/^No match: .+/)
    }
  }
})

it('routes a deleted catalog story to alignment without a duplicate Storybook typecheck', () => {
  const story = 'config/storybook/Controls/Actions.stories.tsx'
  expect(plan([story], { edited: [] })).toMatchObject({
    checks: {
      'storybook-alignment': true,
      storybook_typecheck: false,
      rendered: true
    },
    stories: []
  })
})

it.each([
  'config/storybook/vitest.config.ts',
  'tests/e2e/helpers/storybook-shell-scenes.ts',
  'src/renderer/src/env.d.ts'
])('typechecks nonvisual Storybook project input %s without alignment', (file) => {
  expect(plan([file]).checks).toMatchObject({
    'storybook-alignment': false,
    storybook_typecheck: true,
    typecheck: true
  })
})

it('keeps standard desktop checks for a nonvisual change outside the Storybook project', () => {
  expect(plan(['src/shared/protocol-version.ts']).checks).toMatchObject({
    'storybook-alignment': false,
    storybook_typecheck: false,
    typecheck: true,
    test: true
  })
})

it('does not ask for desktop units or distribution builds for a validated skill link', () => {
  const links = ['.claude/skills/test-stories']
  expect(plan(links, { links, edited: [] }).checks).toMatchObject({
    test: false,
    pack: false,
    server: false,
    full: false,
    darwin: false
  })
})

it('keeps migration, compatibility and remote execution checks together on mixed changes', () => {
  expect(
    plan(['README.md', 'src/main/ssh/remote-exec.ts', 'src/main/persistence/migrations/restore.ts'])
  ).toMatchObject({
    remote: true,
    destructive: true,
    checks: { test: true, server: true, 'cross-version-wire': true, workflow_contracts: false }
  })
})

it('lints and formats only remaining paths unless lint policy or tool versions changed', () => {
  const edited = ['src/app.ts', 'config/test.json', 'docs/screen.png']
  const files = [...edited, 'src/deleted.ts']
  expect(staticInputs({ files, edited }, new Map())).toEqual({
    lint: ['src/app.ts'],
    format: ['src/app.ts', 'config/test.json']
  })
  expect(staticInputs({ files: [...files, '.oxlintrc.json'], edited }, new Map()).lint).toEqual([
    '.'
  ])
  expect(
    staticInputs({ files: ['package.json'], edited }, new Map([['package.json', '"oxlint": "2"']]))
      .lint
  ).toEqual(['.'])
})

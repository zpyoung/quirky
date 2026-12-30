import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parse, stringify } from 'yaml'
import { callerUnchanged, unchangedPrCaller } from './pr-workflow-caller-inputs.mjs'
import { classifyPrJobs, PR_WORKFLOW } from './pr-code-change-scope.mjs'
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

const mobile = 'mobile-web-shell-native'
const workflow = readFileSync(PR_WORKFLOW, 'utf8')
const before = parse(workflow)

it.each([
  [
    'unit runner',
    (jobs) => {
      jobs.test.with.runner = 'ubuntu-latest'
    }
  ],
  [
    'preflight steps',
    (jobs) => {
      jobs.preflight.steps.push({ run: 'echo lint' })
    }
  ],
  [
    'advisory job',
    (jobs) => {
      delete jobs.unit_selection_evidence
    }
  ],
  [
    'unconsumed detector output',
    (jobs) => {
      jobs.code_paths.outputs.darwin = 'false'
    }
  ]
])('skips native builds but keeps mandatory contracts for changes to %s', (_, edit) => {
  const after = parse(workflow)
  edit(after.jobs)
  expect(callerUnchanged(before, after, mobile)).toBe(true)
  expect(callerUnchanged(after, before, mobile)).toBe(true)
})

it.each([
  [
    'call',
    (w) => {
      w.jobs[mobile].uses = './.github/workflows/changed.yml'
    }
  ],
  [
    'job permissions',
    (w) => {
      w.jobs[mobile].permissions = { contents: 'none' }
    }
  ],
  [
    'workflow permissions',
    (w) => {
      w.permissions.actions = 'none'
    }
  ],
  [
    'workflow trigger',
    (w) => {
      w.on.pull_request.types.push('edited')
    }
  ],
  [
    'concurrency',
    (w) => {
      w.concurrency['cancel-in-progress'] = false
    }
  ],
  [
    'output',
    (w) => {
      w.jobs.code_paths.outputs[mobile] = 'false'
    }
  ],
  [
    'plan producer',
    (w) => {
      w.jobs.code_paths.steps.find((step) => step.id === 'filter').run = 'exit 1'
    }
  ],
  [
    'earlier step affecting the environment',
    (w) => {
      w.jobs.code_paths.steps.unshift({ run: 'echo X=1 >> $GITHUB_ENV' })
    }
  ],
  [
    'prerequisite',
    (w) => {
      w.jobs[mobile].needs.push('preflight')
    }
  ],
  [
    'gate',
    (w) => {
      w.jobs.verify.steps[0].run = 'exit 0'
    }
  ],
  [
    'gate membership',
    (w) => {
      w.jobs.verify.needs = w.jobs.verify.needs.filter((id) => id !== mobile)
    }
  ],
  [
    'missing caller',
    (w) => {
      delete w.jobs[mobile]
    }
  ]
])('retains the mobile build for a changed or missing %s', (_, edit) => {
  const after = parse(workflow)
  edit(after)
  expect(callerUnchanged(before, after, mobile)).toBe(false)
  expect(callerUnchanged(after, before, mobile)).toBe(false)
})

it('only discounts the workflow path when both revisions prove the native call identical', () => {
  const after = parse(workflow)
  after.jobs.preflight.steps.push({ run: 'echo lint' })
  const versions = () => [workflow, stringify(after, { lineWidth: 0 })]
  const result = plan([PR_WORKFLOW], { versions })
  expect(result.checks).toMatchObject({
    [mobile]: false,
    test: true,
    workflow_contracts: true,
    typecheck: true,
    static_analysis: true
  })
  expect(result.decisions[mobile]).toContain('unchanged')
  for (const file of [
    '.github/workflows/mobile-web-shell-native.yml',
    '.github/actions/build-mobile-web-bundle/action.yml',
    '.github/actions/install-mobile-dependencies/action.yml',
    'mobile/package.json',
    'mobile/modules/quirky-mobile-web-shell/ios/View.swift'
  ]) {
    expect(classifyPrJobs([PR_WORKFLOW, file], { mobileCallerUnchanged: true })[mobile], file).toBe(
      true
    )
  }
  for (const pair of [[], [workflow], ['jobs: [', workflow], [workflow, 'jobs: {}']]) {
    expect(unchangedPrCaller({ files: [PR_WORKFLOW], versions: () => pair }, mobile)).toBe(false)
  }
})

it('does not discount transitive dependencies, opaque reads or cycles', () => {
  const a = parse(workflow)
  a.jobs[mobile].needs.push('helper')
  a.jobs.helper = { needs: 'preflight', steps: [{ run: 'node check.mjs' }] }
  const b = structuredClone(a)
  b.jobs.preflight.steps.push({ run: 'echo input' })
  expect(callerUnchanged(a, b, mobile)).toBe(false)
  a.jobs[mobile].if = "toJSON(needs) != ''"
  b.jobs.preflight = a.jobs.preflight
  b.jobs[mobile].if = a.jobs[mobile].if
  b.jobs.code_paths.outputs.darwin = 'false'
  expect(callerUnchanged(a, b, mobile)).toBe(false)
  a.jobs.helper.needs = mobile
  expect(callerUnchanged(a, a, mobile)).toBe(false)
})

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

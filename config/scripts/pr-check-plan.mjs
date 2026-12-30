import { execFileSync } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { classifyPrJobs, isDocsOnlyPath, requestedPrUnitMode } from './pr-code-change-scope.mjs'
import { readPrDiff } from './pr-merge-diff.mjs'
import { unchangedPrCaller } from './pr-workflow-caller-inputs.mjs'
import { staticInputs } from './pr-static-checks.mjs'
import { runtimeComparison } from './pr-runtime-comparison.mjs'
import { platformScope } from './pr-platform-scope.mjs'
import { toolScope } from './pr-tool-scope.mjs'
import { distributionScope } from './pr-distribution-scope.mjs'
import { storybookPlays, visualScope } from './pr-visual-scope.mjs'
import { macReleaseScope } from './pr-mac-release-scope.mjs'

const reasons = {
  static_analysis: 'changed lint, formatting or repository guard input',
  typecheck: 'desktop or shared project input',
  test: 'root source, unit test, runtime or workflow contract',
  workflow_contracts: 'path under .github/workflows/ on either side',
  mobile_dependencies: 'mobile files in static analysis',
  mobile_ci_tools: 'isolated mobile CI tool edits',
  localization: 'catalog, extraction input or edited translation reference',
  quirkyd_browser: 'Chromium provider, contract, direct import or shared harness',
  darwin: 'macOS runtime, platform edit or direct Darwin input',
  rust_native: 'Rust/native build input',
  'cross-version-wire': 'protocol, persistence, migration or remote execution boundary',
  'mobile-web-shell-native': 'native web shell or build input',
  'storybook-alignment': 'production UI or Storybook catalog input',
  storybook_typecheck: 'Storybook compiler input without alignment, or an empty diff',
  mobile: 'mobile app, build, recording or consumed API',
  extraction: 'plugin or import boundary input',
  pack: 'SDK distribution, packed contract or published dependency',
  server: 'deployment, server runtime, permissions or storage boundary',
  cli: 'CLI contract or tooling dependency',
  lock: 'lock contract or tooling dependency',
  compiler: 'compiler or invocation change',
  registration: 'compiler benchmark, registration or probe input',
  startup: 'packaged startup, build or shipped dependency',
  modules: 'local module, packaging tool or qualification input',
  updater: 'install, upgrade, recovery or lifecycle input',
  chat: 'provider delivery, workflow loading or chat packaging',
  removal: 'extraction or bundled project removal policy',
  visual: 'rendered surface or explicit visual-change declaration',
  rendered: 'edited browser spec or browser harness smoke',
  compare: 'shared resolver, dependency or test discovery input',
  full: 'unbounded shared test engine or runtime change'
}

export function planChecks(diff, env = process.env) {
  const { files, base, source, edited, links } = diff
  const mobileCallerUnchanged = unchangedPrCaller(diff, 'mobile-web-shell-native')
  const previous = classifyPrJobs(files, { allowMobileCiTools: true, mobileCallerUnchanged })
  const dependencies = runtimeComparison(diff)
  const context = { ...diff, ...dependencies }
  const platform = platformScope(context)
  const { security, destructive, remote } = platform
  const tools = toolScope(context)
  const distribution = distributionScope(context)
  const mac = macReleaseScope(context)
  const ui = visualScope(context)
  const specs = [
    ...new Set([
      ...ui.e2e_specs,
      ...edited.filter((file) => /^tests\/e2e\/storybook-[\w-]+\.spec\.ts$/.test(file))
    ])
  ]
  const workflow_contracts = files.some((file) => file.startsWith('.github/workflows/'))
  const registration = files.some((file) =>
    /^(?:config\/scripts\/(?:benchmark-preflight-.*|preflight-benchmark-command)\.mjs|\.github\/workflows\/ci-diagnostics\.yml)$/.test(
      file
    )
  )
  const full = dependencies.runtime || dependencies.tooling
  const isolated = new Set([
    ...links,
    ...dependencies.isolated.filter((file) => !file.startsWith('config/scripts/'))
  ])
  const owned = []
  for (const file of files) {
    if (
      file === 'config/ui-scoreboard.json' ||
      specs.includes(file) ||
      (ui.storybook && file.startsWith('config/storybook/'))
    ) {
      isolated.add(file)
    }
    if (
      (tools.mobile && file.startsWith('mobile/')) ||
      (distribution.extraction && /^(?:examples\/)?plugins\//.test(file))
    ) {
      if (/\.[cm]?[jt]sx?$/.test(file) || file.endsWith('.json')) {
        isolated.delete(file)
        owned.push(file)
      } else {
        isolated.add(file)
      }
    }
  }
  const rootChanges = files.some((file) => !isolated.has(file) && !isDocsOnlyPath(file))
  const checks = {
    ...tools,
    ...mac,
    ...distribution,
    registration,
    workflow_contracts,
    full,
    compare: dependencies.compare,
    mobile_ci_tools: previous.mobile_ci_tools && !workflow_contracts && !full,
    mobile_dependencies: previous.mobile_dependencies,
    static_analysis:
      previous.static_analysis ||
      platform.localization ||
      distribution.extraction ||
      registration ||
      ui.visual,
    typecheck: previous.typecheck || full,
    test:
      (previous.test && rootChanges) ||
      owned.length > 0 ||
      workflow_contracts ||
      full ||
      platform.quirkyd_browser ||
      security ||
      destructive ||
      remote,
    localization: platform.localization,
    quirkyd_browser: platform.quirkyd_browser,
    darwin: platform.darwin,
    rust_native: platform.rust_native,
    'cross-version-wire': platform.wire,
    'mobile-web-shell-native': previous['mobile-web-shell-native'],
    'storybook-alignment': previous['storybook-alignment'],
    storybook_typecheck: previous.storybook_typecheck,
    server: distribution.server || remote,
    visual: ui.visual,
    rendered: specs.length > 0
  }
  // A failing safety net or confirmed miss can widen an area without changing the selector.
  const broaden = (env.QUIRKY_PR_BROADEN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const key of broaden) {
    if (
      !Object.hasOwn(checks, key) ||
      ![
        'full',
        'darwin',
        'rust_native',
        'cross-version-wire',
        'server',
        'mobile',
        'pack',
        'cli',
        'lock',
        'compiler',
        'startup',
        'modules',
        'updater',
        'chat',
        'removal',
        'localization',
        'quirkyd_browser',
        'mobile-web-shell-native'
      ].includes(key)
    ) {
      throw new Error(`Unknown safety override: ${key}`)
    }
    checks[key] = true
  }
  if (checks.full || checks.quirkyd_browser) {
    checks.test = true
    checks.mobile_ci_tools = false
  }
  if (checks.localization) {
    checks.static_analysis = true
  }
  for (const name of Object.keys(reasons)) {
    if (typeof checks[name] !== 'boolean') {
      throw new Error(`Missing decision: ${name}`)
    }
  }
  const decisions = Object.fromEntries(
    Object.entries(reasons).map(([name, reason]) => [
      name,
      broaden.includes(name)
        ? 'Required by safety override'
        : `${checks[name] ? 'Matched' : 'No match'}: ${reason}`
    ])
  )
  if (mobileCallerUnchanged && !checks['mobile-web-shell-native']) {
    decisions['mobile-web-shell-native'] =
      'PR workflow caller, prerequisites and gate unchanged; no native shell inputs'
  }
  return {
    base,
    source,
    files,
    staticInputs: staticInputs(diff, diff.lines),
    isolated: [...isolated],
    owned,
    security,
    destructive,
    remote,
    workflow_contracts,
    full: checks.full,
    checks,
    decisions,
    specs,
    stories: ui.storybook ? storybookPlays(diff) : [],
    previous,
    unit_selection_mode: requestedPrUnitMode(env.QUIRKY_UNIT_SELECTION_MODE, env.PR_NUMBER)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, base, head, ...extra] = execFileSync(
    'git',
    ['rev-list', '--parents', '-1', 'HEAD'],
    { encoding: 'utf8' }
  )
    .trim()
    .split(/\s+/)
  if (
    extra.length ||
    !base ||
    !head ||
    source !== process.env.GITHUB_SHA ||
    head !== process.env.PR_HEAD ||
    process.env.GITHUB_REF !== `refs/pull/${process.env.PR_NUMBER}/merge`
  ) {
    throw new Error('Expected the event merge checkout and both parents')
  }
  const plan = planChecks(readPrDiff(base, source))
  writeFileSync(process.env.QUIRKY_PR_PLAN, JSON.stringify({ ...plan, head }))
  const escalated =
    plan.full ||
    plan.remote ||
    plan.security ||
    plan.destructive ||
    [
      'darwin',
      'rust_native',
      'cross-version-wire',
      'mobile-web-shell-native',
      'server',
      'pack',
      'compiler',
      'startup',
      'modules',
      'updater',
      'chat',
      'removal',
      'rendered'
    ].some((name) => plan.checks[name])
  const outputs = {
    ...plan.checks,
    base,
    source,
    head,
    escalated,
    unit_selection_mode: plan.unit_selection_mode,
    specs: JSON.stringify(plan.specs),
    stories: JSON.stringify(plan.stories)
  }
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    Object.entries(outputs)
      .map(([key, value]) => `${key}=${value}\n`)
      .join('')
  )
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### PR checks: ${source} against ${base}\n\n${plan.files.length} paths. Security: ${plan.security}; destructive: ${plan.destructive}; remote execution: ${plan.remote}.\n\n${Object.entries(
      plan.decisions
    )
      .map(([name, reason]) => `- **${name}**: ${reason}\n`)
      .join('')}`
  )
}

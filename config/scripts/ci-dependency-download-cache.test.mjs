import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { classifyPrJobs } from './pr-code-change-scope.mjs'
import { NODE_RUNTIME_PIN } from '../../src/shared/node-runtime-pin.ts'

const read = (path) => parse(readFileSync(path, 'utf8'))
const workflow = (name) => read(`.github/workflows/${name}.yml`)
const action = read('.github/actions/install-node-dependencies/action.yml')

describe('CI dependency download caches', () => {
  it('scopes desktop stores to the root lockfile and lets mixed installs opt in', () => {
    expect(action.inputs['cache-dependency-path'].default).toBe('pnpm-lock.yaml')
    for (const step of action.runs.steps.filter((step) => step.uses === 'actions/setup-node@v6')) {
      expect(step.with.cache).toBe(
        "${{ github.event_name != 'pull_request' && inputs.cache-pnpm-store == 'true' && steps.pnpm-store-mode.outputs.lookup-only != 'true' && 'pnpm' || '' }}"
      )
      expect(step.with['cache-dependency-path']).toBe('${{ inputs.cache-dependency-path }}')
      expect(step.with['package-manager-cache']).toBe(false)
    }
    const install = action.runs.steps.find((step) => step.name === 'Install dependencies')
    expect(install.if).toBeUndefined()
    expect(install.run).toContain('pnpm install --frozen-lockfile --ignore-scripts')
    expect(install.run).toContain(
      'diff --exit-code -- package.json pnpm-lock.yaml pnpm-workspace.yaml'
    )
    const mobile = workflow('mobile').jobs.verify.steps.find((step) =>
      step.uses?.includes('install-node-dependencies')
    )
    expect(mobile.with['cache-pnpm-store']).toBe('false')
    expect(mobile.with['cache-dependency-path'].trim().split('\n')).toEqual([
      'pnpm-lock.yaml',
      'mobile/pnpm-lock.yaml'
    ])
  })

  it('builds internal packages before native preparation after a script-free install', () => {
    const steps = action.runs.steps
    const buildIndex = steps.findIndex((step) => step.name === 'Build internal packages')
    expect(buildIndex).toBeGreaterThan(
      steps.findIndex((step) => step.name === 'Install dependencies')
    )
    expect(buildIndex).toBeLessThan(
      steps.findIndex((step) => step.name === 'Prepare native runtime')
    )
    expect(steps[buildIndex].if).toBeUndefined()
    expect(steps[buildIndex].run).toBe('pnpm run --if-present build:packages')
  })

  it('restores eligible PR stores without a post-job save', () => {
    const resolve = action.runs.steps.find((step) => step.id === 'pnpm-store')
    const restore = action.runs.steps.find(
      (step) => step.name === 'Restore pnpm download store without saving'
    )
    expect(restore.uses).toBe('actions/cache/restore@v5')
    expect(restore.with.path).toBe('${{ steps.pnpm-store.outputs.path }}')
    expect(restore.with.key).toBe(
      'node-cache-${{ runner.os }}-${{ steps.pnpm-store.outputs.arch }}-pnpm-${{ hashFiles(inputs.cache-dependency-path) }}'
    )
    expect(restore.with['restore-keys']).toBeUndefined()
    expect(resolve.env.LOCKFILE_HASH).toBe('${{ hashFiles(inputs.cache-dependency-path) }}')
    expect(action.runs.steps.indexOf(resolve)).toBeLessThan(action.runs.steps.indexOf(restore))
    expect(action.runs.steps.indexOf(restore)).toBeLessThan(
      action.runs.steps.findIndex((step) => step.name === 'Install dependencies')
    )
    const saves = action.runs.steps.filter((step) => step.uses === 'actions/cache/save@v5')
    expect(saves).toHaveLength(1)
    expect(saves[0].name).toBe('Save pnpm verification record on main')
    expect(saves[0].if).toContain("github.ref == 'refs/heads/main'")
    expect(saves[0].if).toContain("github.event_name != 'pull_request'")
    expect(saves[0].with.path).toBe('${{ steps.verification-cache.outputs.path }}')
  })

  it('keeps producer lookup optional and compatible with the existing store archive', () => {
    const lookup = action.runs.steps.find((step) => step.id === 'pnpm-store-lookup')
    const restore = action.runs.steps.find((step) => step.id === 'pnpm-store-restore')
    expect(action.inputs['cache-pnpm-store-lookup-only'].default).toBe('auto')
    expect(lookup.uses).toBe('actions/cache@v5')
    expect(lookup.if).toBe("steps.pnpm-store-mode.outputs.lookup-only == 'true'")
    expect(lookup.with).toEqual({
      path: '${{ env.QUIRKY_PNPM_STORE_CACHE_PATH }}',
      key: restore.with.key,
      'lookup-only': true
    })
    expect(action.runs.steps.indexOf(lookup)).toBeLessThan(
      action.runs.steps.findIndex((step) => step.name === 'Install dependencies')
    )
    expect(action.outputs['pnpm-store-cache-hit'].value).toBe(
      '${{ steps.pnpm-store-lookup.outputs.cache-hit || steps.pnpm-store-restore.outputs.cache-hit || steps.requested-node.outputs.cache-hit || steps.default-node.outputs.cache-hit }}'
    )
  })

  it.each([
    ['Explicit Linux PR opt-out', 'pull_request', 'Linux', 'X64', true, false, '', 'false'],
    ['Explicit Linux push opt-out', 'push', 'Linux', 'ARM64', false, false, '', 'false'],
    [
      'Explicit custom-store opt-out',
      'pull_request',
      'Linux',
      'X64',
      'cloud/pnpm-lock.yaml',
      false,
      '',
      'false'
    ],
    ['Linux x64 root-only PR', 'pull_request', 'Linux', 'X64', false, false, ''],
    ['Linux ARM64 root-only PR', 'pull_request', 'Linux', 'ARM64', false, false, ''],
    ['Linux x86 root-only PR', 'pull_request', 'Linux', 'X86', false, true, ''],
    ['Linux ARM root-only PR', 'pull_request', 'Linux', 'ARM', false, true, ''],
    ['Linux x64 custom PR', 'pull_request', 'Linux', 'X64', 'cloud/pnpm-lock.yaml', true, ''],
    ['Linux x64 root-only push', 'push', 'Linux', 'X64', false, false, 'pnpm'],
    ['Linux ARM64 root-only manual', 'workflow_dispatch', 'Linux', 'ARM64', false, false, 'pnpm'],
    ['macOS ARM64 root-only PR', 'pull_request', 'macOS', 'ARM64', false, false, ''],
    ['macOS ARM64 mixed PR', 'pull_request', 'macOS', 'ARM64', true, true, ''],
    ['macOS ARM64 custom PR', 'pull_request', 'macOS', 'ARM64', 'cloud/pnpm-lock.yaml', true, ''],
    ['macOS ARM64 opted-out PR', 'pull_request', 'macOS', 'ARM64', true, false, '', 'false'],
    ['macOS ARM64 root-only manual', 'workflow_dispatch', 'macOS', 'ARM64', false, false, 'pnpm'],
    [
      'macOS signing on main',
      'workflow_dispatch',
      'macOS',
      'ARM64',
      true,
      true,
      '',
      'restore-only',
      'true'
    ],
    [
      'macOS signing off main',
      'workflow_dispatch',
      'macOS',
      'ARM64',
      true,
      false,
      '',
      'restore-only',
      'true',
      'refs/heads/qualify'
    ],
    [
      'release-only cache requested by PR',
      'pull_request',
      'macOS',
      'ARM64',
      true,
      false,
      '',
      'restore-only'
    ],
    ['Linux x64 mixed PR', 'pull_request', 'Linux', 'X64', true, true, ''],
    ['Linux ARM64 mixed PR', 'pull_request', 'Linux', 'ARM64', true, true, ''],
    ['Linux x64 mixed push', 'push', 'Linux', 'X64', true, false, 'pnpm'],
    ['Linux x64 custom push', 'push', 'Linux', 'X64', 'cloud/pnpm-lock.yaml', false, 'pnpm'],
    ['macOS ARM64 lookup producer', 'push', 'macOS', 'ARM64', false, false, '', 'true', 'true'],
    [
      'Linux x64 lookup producer',
      'workflow_dispatch',
      'Linux',
      'X64',
      false,
      false,
      '',
      'true',
      'true'
    ],
    ['Opted-out lookup producer', 'push', 'Linux', 'ARM64', false, false, '', 'false', 'true'],
    [
      'macOS root PR lookup flag',
      'pull_request',
      'macOS',
      'ARM64',
      false,
      false,
      '',
      'true',
      'true'
    ],
    ['macOS mixed PR lookup flag', 'pull_request', 'macOS', 'ARM64', true, true, '', 'true', 'true']
  ])(
    '%s keeps its scoped store policy',
    (
      _name,
      event,
      os,
      arch,
      mixed,
      restore,
      cache,
      storeCache = 'true',
      lookupOnly = 'false',
      ref = 'refs/heads/main'
    ) => {
      const lookup = event !== 'pull_request' && storeCache === 'true' && lookupOnly === 'true'
      const context = {
        github: { event_name: event, repository: 'zpyoung/quirky', ref },
        runner: { os, arch },
        steps: {
          'pnpm-store-mode': {
            outputs: {
              'lookup-only': lookup ? 'true' : ''
            }
          }
        },
        inputs: {
          'cache-pnpm-store': storeCache,
          'cache-pnpm-store-lookup-only': lookupOnly,
          'cache-dependency-path':
            typeof mixed === 'string'
              ? mixed
              : mixed
                ? 'pnpm-lock.yaml\nmobile/pnpm-lock.yaml'
                : 'pnpm-lock.yaml'
        }
      }
      const evaluate = (expression) =>
        runInNewContext(
          expression
            .replaceAll(
              'steps.pnpm-store-mode.outputs.lookup-only',
              'steps["pnpm-store-mode"].outputs["lookup-only"]'
            )
            .replaceAll(
              'inputs.cache-pnpm-store-lookup-only',
              'inputs["cache-pnpm-store-lookup-only"]'
            )
            .replaceAll('steps.pnpm-store.outputs.path', 'steps["pnpm-store"].outputs.path')
            .replaceAll(
              'steps.pnpm-store-restore.outputs.cache-hit',
              'steps["pnpm-store-restore"].outputs["cache-hit"]'
            )
            .replaceAll('inputs.cache-dependency-path', 'inputs["cache-dependency-path"]')
            .replaceAll('inputs.cache-pnpm-store', 'inputs["cache-pnpm-store"]'),
          context
        )
      const resolveStore = evaluate(action.runs.steps.find((step) => step.id === 'pnpm-store').if)
      expect(resolveStore).toBe(restore || lookup)
      context.steps['pnpm-store'] = { outputs: { path: resolveStore ? '/store' : '' } }
      expect(evaluate(action.runs.steps.find((step) => step.id === 'pnpm-store-restore').if)).toBe(
        restore
      )
      expect(evaluate(action.runs.steps.find((step) => step.id === 'pnpm-store-lookup').if)).toBe(
        lookup
      )
      const fallback = action.runs.steps.find(
        (step) => step.name === 'Restore the legacy root store when the mixed release store misses'
      )
      context.steps['pnpm-store-restore'] = { outputs: { 'cache-hit': '' } }
      expect(evaluate(fallback.if)).toBe(storeCache === 'restore-only' && restore && mixed)
      context.steps['pnpm-store-restore'].outputs['cache-hit'] = 'true'
      expect(evaluate(fallback.if)).toBe(false)
      for (const step of action.runs.steps.filter(
        (step) => step.uses === 'actions/setup-node@v6'
      )) {
        expect(evaluate(step.with.cache.slice(3, -2))).toBe(cache)
        expect(step.with['package-manager-cache']).toBe(false)
      }
    }
  )

  it('warms shared caches only for main inputs, never from a pull request', () => {
    const warmer = workflow('ci-cache-warmup')
    expect(warmer.on.pull_request).toBeUndefined()
    expect(warmer.on.schedule).toBeUndefined()
    expect(warmer.on).toHaveProperty('workflow_dispatch')
    expect(warmer.on.push.branches).toEqual(['main'])
    expect(warmer.on.push.paths).toEqual(
      expect.arrayContaining([
        '.github/actions/prepare-git-compatibility/**',
        '.github/actions/prepare-headless-compiler/**',
        'config/scripts/headless-detector-compiler-cache.mjs',
        '.github/actions/install-node-dependencies/**',
        '.github/actions/restore-pnpm-verification/**',
        '.github/actions/prepare-native-runtime/**',
        'pnpm-lock.yaml'
      ])
    )
  })

  it('retains both Linux cache producers and their ABI verification', () => {
    const warm = workflow('ci-cache-warmup').jobs.warm
    const runners = warm.strategy.matrix.runner
    expect(runners).toEqual(['ubuntu-latest', 'ubuntu-24.04-arm'])
    for (const runner of runners) {
      const steps = warm.steps.filter(
        (step) => !step.if || runInNewContext(step.if, { matrix: { runner } })
      )
      const compiler = steps.find(
        (step) => step.uses === './.github/actions/prepare-headless-compiler'
      )
      expect(compiler?.with.seed).toBe(runner === 'ubuntu-latest' ? 'true' : undefined)
      expect(
        steps.some((step) => step.uses === './.github/actions/prepare-git-compatibility')
      ).toBe(runner === 'ubuntu-latest')
      expect(
        steps.some(
          (step) => step.run === 'node config/scripts/ensure-native-runtime.mjs --check-only'
        )
      ).toBe(true)
      expect(
        steps.some((step) => step.run === 'node config/scripts/install-electron-package-binary.mjs')
      ).toBe(true)
    }
  })

  it('warms native and Electron caches used by the real PR consumers', () => {
    const warm = workflow('ci-cache-warmup').jobs.warm
    const pr = workflow('pr')
    const unitWorkflow = workflow('unit-tests')
    const units = unitWorkflow.jobs.test
    const installer = './.github/actions/install-node-dependencies'
    const warmInstall = warm.steps.find((step) => step.uses === installer)
    const unitInstall = units.steps.find((step) => step.uses === installer)
    expect(warm['runs-on']).toBe('${{ matrix.runner }}')
    expect(pr.jobs.preflight['runs-on']).toBe('ubuntu-24.04-arm')
    const runner = pr.jobs.test.with.runner ?? unitWorkflow.on.workflow_call.inputs.runner.default
    expect(runner).toBe('ubuntu-latest')
    expect(units['runs-on']).toBe('${{ inputs.runner }}')
    const reference = workflow('unit-plan')
    for (const caller of [pr.jobs.test, reference.jobs.full, reference.jobs.selected]) {
      const versions =
        caller.with.node_versions ?? unitWorkflow.on.workflow_call.inputs.node_versions.default
      expect(JSON.parse(versions)).toEqual([NODE_RUNTIME_PIN.version])
    }
    expect(warmInstall.if).toBeUndefined()
    expect(unitInstall.if).toBeUndefined()
    expect(warmInstall.with['native-runtime']).toBe('node')
    expect(unitInstall.with['native-runtime']).toBe(warmInstall.with['native-runtime'])
    expect(warmInstall.with['node-version']).toBe(NODE_RUNTIME_PIN.version)
    expect(warmInstall.with['cache-pnpm-store-lookup-only']).toBe('true')
    expect(unitInstall.with['node-version']).toBe('${{ matrix.node }}')
    expect(unitInstall.with['cache-electron-package']).toBe(
      warmInstall.with['cache-electron-package']
    )
    const preflightInstalls = pr.jobs.preflight.steps.filter((step) => step.uses === installer)
    expect(preflightInstalls.map((step) => step.if)).toEqual([
      "needs.code_paths.outputs.mobile_dependencies != 'true'",
      "needs.code_paths.outputs.mobile_dependencies == 'true'"
    ])
    for (const step of preflightInstalls) {
      expect(step.with['native-runtime']).toBe('node')
      expect(step.with['node-version']).toBe(NODE_RUNTIME_PIN.version)
    }
    const populate = 'node config/scripts/install-electron-package-binary.mjs'
    const unitPopulate = units.steps.find((step) => step.run === populate)
    expect(unitPopulate.if).toBeUndefined()
    const warmPopulate = warm.steps.find((step) => step.run === populate)
    expect(warm.steps.indexOf(warmPopulate)).toBeGreaterThan(warm.steps.indexOf(warmInstall))
    const native = read('.github/actions/prepare-native-runtime/action.yml')
    const identity = native.runs.steps.find((step) => step.id === 'native-cache-scope')
    const inputs = [...identity.env.NATIVE_SOURCE_HASH.matchAll(/'([^']+)'/g)].map(
      (match) => match[1]
    )
    for (const path of [
      ...inputs,
      '.github/actions/install-node-dependencies/action.yml',
      '.github/workflows/ci-cache-warmup.yml'
    ]) {
      expect(classifyPrJobs([path], { allowMobileCiTools: true }), path).toMatchObject({
        static_analysis: true,
        typecheck: true,
        test: true,
        mobile_ci_tools: false
      })
    }
  })
})

it('shares Electron archives with PRs without uploading PR-local copies', () => {
  const save = action.runs.steps.find((step) => step.name === 'Cache Electron package archive')
  const restore = action.runs.steps.find(
    (step) => step.name === 'Restore Electron package archive without saving'
  )
  expect(save.if).toContain("github.event_name != 'pull_request' || runner.os != 'Linux'")
  expect(restore.if).toContain("github.event_name == 'pull_request' && runner.os == 'Linux'")
  expect(save.if).toContain("steps.electron-package-cache.outputs.version != ''")
  expect(restore.if).toContain("steps.electron-package-cache.outputs.version != ''")
  expect(save.uses).toBe('actions/cache@v5')
  expect(restore.uses).toBe('actions/cache/restore@v5')
  expect(restore.with).toEqual(save.with)
})

describe('release install targets', () => {
  // Both shapes: `run:` steps and steps wrapped in nick-fields/retry (`with.command`).
  const installCommand = (step) => step.with?.command ?? step.run
  const installSteps = (name) =>
    Object.values(workflow(name).jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => installCommand(step)?.includes('pnpm install '))
  const terminalReleaseWorkflow = workflow('release-cut')
    .jobs['terminal-rendering-golden'].uses.split('/')
    .at(-1)
    .replace(/\.yml$/, '')

  // A transient `read ECONNRESET` fetching this Node version's headers failed a blocking golden
  // gate and the cut.
  it('retries release golden installs so one transient download cannot fail a cut', () => {
    const installs = installSteps(terminalReleaseWorkflow)
    expect(installs.length).toBeGreaterThan(0)
    for (const step of installs) {
      expect(step.uses).toBe('nick-fields/retry@v4')
      expect(step.with.max_attempts).toBeGreaterThan(1)
    }
  })

  it.each([terminalReleaseWorkflow, 'release-mac-build'])(
    '%s keeps installs scoped to the runner host',
    (name) => {
      const installs = installSteps(name).map(installCommand)
      expect(installs.length).toBeGreaterThan(0)
      for (const command of installs) {
        expect(command).not.toContain('--os=')
        expect(command).not.toContain('--cpu=')
      }
    }
  )

  // This fork removed the Windows PR lanes, so upstream's "the Windows lane still carries its
  // addon checks" contract has no lane to assert against. Assert the removal instead: a
  // half-restored lane that drops the addon checks fails here just as loudly.
  it('has no Windows CI lane, so no Windows addon checks to keep', () => {
    const jobs = workflow('pr').jobs
    expect(Object.keys(jobs)).not.toContain('package_windows')
    const steps = Object.values(jobs).flatMap((job) => job.steps ?? [])
    expect(steps.find((step) => step.name === 'Test Windows-specific boundaries')).toBeUndefined()
  })
})

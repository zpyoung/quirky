import { EventEmitter } from 'node:events'
import {
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolvePinnedBunExecutable } from './pinned-bun-executable.mjs'
import {
  TYPECHECK_PROJECTS,
  admissibleHeapGib,
  planTypecheckBatches,
  resolveProjectCompiler,
  resolveTsrsCheckers,
  resolveTypecheckBunExecutable,
  resolveTypecheckCommand,
  parseTypecheckOptions,
  selectTypecheckCompiler,
  runTypecheckProjects
} from './run-typecheck-projects-in-parallel.mjs'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

const CI_RUNNER = { totalBytes: 16 * 1024 ** 3, parallelism: 4 }
const DEV_LAPTOP = { totalBytes: 64 * 1024 ** 3, parallelism: 18 }

function planFor({ totalBytes, parallelism }, projects = TYPECHECK_PROJECTS) {
  return planTypecheckBatches(projects, {
    budgetGib: admissibleHeapGib(totalBytes),
    parallelism
  })
}

function batchOf(batches, config) {
  return batches.findIndex((batch) => batch.some((project) => project.config === config))
}

function writeTsrsFixture(root, version) {
  const compilerDir = join(root, 'node_modules', 'tsrs')
  mkdirSync(compilerDir, { recursive: true })
  writeFileSync(
    join(compilerDir, 'package.json'),
    JSON.stringify({ name: 'tsrs', version, bin: { tsrs: 'compiler.cjs' } })
  )
  return join(compilerDir, 'compiler.cjs')
}

describe('typecheck project admission', () => {
  it('keeps the two expensive projects off the same CI runner', () => {
    const batches = planFor(CI_RUNNER)
    expect(batchOf(batches, 'config/tsconfig.node.json')).not.toBe(
      batchOf(batches, 'config/tsconfig.tc.web.json')
    )
  })

  it('holds every CI batch inside the memory budget', () => {
    const budget = admissibleHeapGib(CI_RUNNER.totalBytes)
    for (const batch of planFor(CI_RUNNER)) {
      const claimed = batch.reduce((total, project) => total + project.heapGib, 0)
      expect(claimed).toBeLessThanOrEqual(budget)
    }
  })

  it('still fills a CI batch with the cheap projects rather than serializing everything', () => {
    // Why: strict serialization measured ~60% slower than pairing the cheap work alongside.
    expect(planFor(CI_RUNNER).length).toBeLessThan(TYPECHECK_PROJECTS.length)
  })

  it('leaves a roomy machine fully parallel', () => {
    expect(planFor(DEV_LAPTOP)).toHaveLength(1)
  })

  it('serializes on a single core', () => {
    const batches = planFor({ totalBytes: 64 * 1024 ** 3, parallelism: 1 })
    expect(batches).toHaveLength(TYPECHECK_PROJECTS.length)
    expect(batches.every((batch) => batch.length === 1)).toBe(true)
  })

  it('runs a project that alone exceeds the budget instead of stalling', () => {
    const batches = planTypecheckBatches([{ config: 'huge.json', heapGib: 512 }], {
      budgetGib: admissibleHeapGib(2 * 1024 ** 3),
      parallelism: 4
    })
    expect(batches).toEqual([[{ config: 'huge.json', heapGib: 512 }]])
  })

  it('schedules every project exactly once', () => {
    const scheduled = planFor(CI_RUNNER)
      .flat()
      .map((project) => project.config)
      .sort()
    expect(scheduled).toEqual(TYPECHECK_PROJECTS.map((project) => project.config).sort())
  })

  it('never lets one project outgrow a CI runner on its own', () => {
    // A single project over budget runs anyway, so this is the ceiling the pool cannot rescue.
    const heaviest = Math.max(...TYPECHECK_PROJECTS.map((project) => project.heapGib))
    expect(heaviest).toBeLessThanOrEqual(admissibleHeapGib(CI_RUNNER.totalBytes))
  })
})

describe('workspace package test typecheck', () => {
  const packagesDir = join(repoRoot, 'src', 'packages')
  const packageTestProjects = readdirSync(packagesDir)
    .map((name) => join(packagesDir, name, 'tsconfig.test.json'))
    .filter((config) => existsSync(config))
    .map((config) => relative(repoRoot, config).split(sep).join('/'))

  it('type-checks every package test project, which no root project includes', () => {
    expect(packageTestProjects).toContain('src/packages/process-host/tsconfig.test.json')
    const scheduled = TYPECHECK_PROJECTS.map((project) => project.config)
    expect(scheduled).toEqual(expect.arrayContaining(packageTestProjects))
  })

  it("resolves a package project's compiler from that package, not the root", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-typecheck-compiler-')))
    try {
      const writeCompiler = (directory, version) => {
        const compilerDir = join(root, directory, 'node_modules', 'typescript')
        mkdirSync(join(compilerDir, 'bin'), { recursive: true })
        writeFileSync(
          join(compilerDir, 'package.json'),
          JSON.stringify({ name: 'typescript', version, bin: { tsc: './bin/tsc' } })
        )
        return join(compilerDir, 'bin', 'tsc')
      }
      const rootCompiler = writeCompiler('.', '6.0.0')
      const packageCompiler = writeCompiler('src/packages/example', '7.0.0')
      mkdirSync(join(root, 'config'))

      expect(resolveProjectCompiler('src/packages/example/tsconfig.test.json', root)).toBe(
        packageCompiler
      )
      expect(resolveProjectCompiler('config/tsconfig.node.json', root)).toBe(rootCompiler)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('local and CI compiler selection', () => {
  it.each([
    ['darwin', 'arm64'],
    ['linux', 'arm64'],
    ['linux', 'x64']
  ])('defaults to the published tsrs binary for %s/%s without probing Bun', (platform, arch) => {
    expect(
      selectTypecheckCompiler(parseTypecheckOptions([]).compiler, {
        root: repoRoot,
        platform,
        arch,
        resolveBunExecutable: () => {
          throw new Error('unexpected Bun probe')
        }
      })
    ).toEqual({ compiler: 'tsrs' })
  })

  it.each([
    ['linux', 'riscv64'],
    ['darwin', 'x64']
  ])('rejects unsupported %s/%s instead of falling back to Bun', (platform, arch) => {
    expect(() => selectTypecheckCompiler('tsrs', { platform, arch })).toThrow(
      `tsrs is unavailable on ${platform}/${arch}`
    )
  })

  it.each([
    [16, 1],
    [64, 2]
  ])('limits the tsrs queue on a %d GiB host to %d active check(s)', async (memoryGib, slots) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-tsrs-queue-')))
    try {
      writeTsrsFixture(root, '7.1.0-rc.1')
      const children = []
      const result = runTypecheckProjects({
        root,
        parallelism: 16,
        memoryBytes: memoryGib * 1024 ** 3,
        checkers: 2,
        spawnCompiler: () => {
          const child = new EventEmitter()
          children.push(child)
          return child
        }
      })
      for (let index = 0; index < TYPECHECK_PROJECTS.length; index++) {
        expect(children).toHaveLength(Math.min(index + slots, TYPECHECK_PROJECTS.length))
        children[index].emit('close', 0, null)
        await Promise.resolve()
      }
      expect(await result).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each([
    [{ cores: 10, load: 0, projectsInFlight: 2 }, 5],
    [{ cores: 10, load: 6, projectsInFlight: 2 }, 2],
    [{ cores: 10, load: 30, projectsInFlight: 2 }, 2],
    [{ cores: 24, load: 0, projectsInFlight: 1 }, 8],
    [{ cores: 1, load: 0, projectsInFlight: 1 }, 1],
    [{ cores: 10, load: 0, projectsInFlight: 1, env: { QUIRKY_TYPECHECK_CHECKERS: '3' } }, 3],
    [{ cores: 10, load: 30, projectsInFlight: 2, env: { QUIRKY_TYPECHECK_CHECKERS: '12' } }, 12]
  ])('splits idle cores between concurrent tsrs checks: %o', (options, checkers) => {
    expect(resolveTsrsCheckers({ env: {}, ...options })).toBe(checkers)
  })

  it('rejects a checker count tsrs would misread', () => {
    for (const pinned of ['0', '-1', '2.5', 'many']) {
      expect(() =>
        resolveTsrsCheckers({
          env: { QUIRKY_TYPECHECK_CHECKERS: pinned },
          cores: 8,
          load: 0,
          projectsInFlight: 1
        })
      ).toThrow('positive integer')
      expect(() => parseTypecheckOptions([`--checkers=${pinned}`])).toThrow('positive integer')
    }
    expect(parseTypecheckOptions(['--checkers=3']).checkers).toBe(3)
  })

  it('passes the checker count and isolates incremental cache files by project and version', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-tsrs-cache-')))
    try {
      const command = (config) =>
        resolveTypecheckCommand(config, { compiler: 'tsrs', checkers: 3, root })
      const buildInfo = (args) => args[args.indexOf('--tsBuildInfoFile') + 1]
      writeTsrsFixture(root, '7.1.0-rc.1')
      const { args } = command('config/tsconfig.json')
      const firstCache = buildInfo(args)
      expect(args.slice(-2)).toEqual(['--checkers', '3'])
      expect(firstCache).toContain(join(root, '.cache', 'typecheck', 'tsrs', '7.1.0-rc.1'))
      expect(buildInfo(command('other/tsconfig.json').args)).not.toBe(firstCache)
      writeTsrsFixture(root, '7.1.0-rc.2')
      expect(buildInfo(command('config/tsconfig.json').args)).not.toBe(firstCache)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reports a timed-out Bun probe instead of calling Bun missing', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-bun-probe-')))
    try {
      const manifest = join(root, 'node_modules', 'bun')
      mkdirSync(manifest, { recursive: true })
      mkdirSync(join(root, 'config'))
      writeFileSync(join(root, 'package.json'), '{}')
      writeFileSync(join(root, 'config', '.bun-version'), '1.4.4')
      writeFileSync(join(manifest, 'package.json'), JSON.stringify({ bin: { bun: 'bin/bun' } }))
      const execute = () => ({ code: null, signal: 'SIGTERM', stdout: '', timedOut: true })
      expect(resolvePinnedBunExecutable(root, execute)).toBeNull()
      expect(() =>
        selectTypecheckCompiler('bun', {
          root,
          fallbackHint: 'set QUIRKY_CLI_BUILD_COMPILER=tsrs',
          resolveBunExecutable: (directory, hint) =>
            resolveTypecheckBunExecutable(directory, hint, execute)
        })
      ).toThrow(/Bun version probe timed out after 2000 ms: .*set QUIRKY_CLI_BUILD_COMPILER=tsrs\./)
      expect(
        resolveTypecheckBunExecutable(root, null, () => ({ code: 0, stdout: '1.4.4\n' }))
      ).toBe(join(manifest, 'bin/bun'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('pins the Bun devDependency to config/.bun-version', () => {
    const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
    expect(manifest.devDependencies.bun).toBe(
      readFileSync(join(repoRoot, 'config', '.bun-version'), 'utf8').trim()
    )
  })

  it('narrows to the requested projects and rejects unknown ones', () => {
    expect(parseTypecheckOptions(['--project=config/tsconfig.node.json'], {}).projects).toEqual([
      TYPECHECK_PROJECTS[0]
    ])
    expect(parseTypecheckOptions([], {}).projects).toEqual(TYPECHECK_PROJECTS)
    expect(() => parseTypecheckOptions(['--project=config/tsconfig.json'], {})).toThrow()
  })

  it('omits only Storybook from the default project set when requested by preflight', () => {
    const env = { QUIRKY_SKIP_STORYBOOK_TYPECHECK: '1' }
    expect(parseTypecheckOptions([], env).projects.map(({ config }) => config)).toEqual(
      TYPECHECK_PROJECTS.map(({ config }) => config).filter(
        (config) => config !== 'config/storybook/tsconfig.json'
      )
    )
  })

  it('honors an explicit Storybook project even when preflight opts out', () => {
    const env = { QUIRKY_SKIP_STORYBOOK_TYPECHECK: '1' }
    const options = parseTypecheckOptions(['--project=config/storybook/tsconfig.json'], env)
    expect(options.projects.map(({ config }) => config)).toEqual(['config/storybook/tsconfig.json'])
  })

  it('runs the resolved Bun and refuses to silently fall back when it is missing', () => {
    expect(
      selectTypecheckCompiler('bun', {
        root: repoRoot,
        resolveBunExecutable: () => '/repo/node_modules/bun/bin/bun.exe'
      })
    ).toEqual({ compiler: 'bun', bunExecutable: '/repo/node_modules/bun/bin/bun.exe' })
    expect(() =>
      selectTypecheckCompiler('bun', { root: repoRoot, resolveBunExecutable: () => null })
    ).toThrow('run pnpm install')
  })

  it.each([
    '--compiler=typo',
    '--compiler=native',
    '--compiler=auto',
    '--checkers=0',
    '--bun-concurrency=0',
    '--bun-threads=NaN',
    '--bun-concurrency=5',
    '--project'
  ])('rejects unsafe or unknown options: %s', (argument) => {
    const args = argument.startsWith('--bun-') ? ['--compiler=bun', argument] : [argument]
    expect(() => parseTypecheckOptions(args)).toThrow()
  })

  it('only accepts tuning flags for the selected compiler', () => {
    const options = parseTypecheckOptions([
      '--compiler=bun',
      '--bun-concurrency=2',
      '--bun-threads=2'
    ])
    expect(options).toMatchObject({ compiler: 'bun', bunConcurrency: 2, bunThreads: 2 })
    expect(() => parseTypecheckOptions(['--bun-threads=2'])).toThrow('require --compiler=bun')
    expect(() => parseTypecheckOptions(['--compiler=bun', '--checkers=2'])).toThrow(
      'Checkers require --compiler=tsrs'
    )
  })

  it('rejects a mismatched package compiler before invoking Bun', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-bun-compiler-version-')))
    try {
      mkdirSync(join(root, 'node_modules', 'typescript'), { recursive: true })
      writeFileSync(
        join(root, 'node_modules', 'typescript', 'package.json'),
        JSON.stringify({ name: 'typescript', version: '8.0.0', bin: 'compiler.cjs' })
      )
      const failures = await runTypecheckProjects({
        compiler: 'bun',
        root,
        projects: [{ config: 'tsconfig.json', heapGib: 1 }]
      })
      expect(failures).toHaveLength(1)
      expect(failures[0].message).toContain('resolves 8.0.0')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('continues to later projects after a compiler exits with an error', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-typecheck-failure-')))
    try {
      const compiler = writeTsrsFixture(root, '7.1.0-rc.1')
      mkdirSync(join(root, 'config'))
      writeFileSync(
        compiler,
        "const fs = require('node:fs'); const config = process.argv[process.argv.indexOf('-p') + 1]; fs.appendFileSync('checked.txt', config + '\\n'); process.exit(config.includes('broken') ? 1 : 0)"
      )
      const failures = await runTypecheckProjects({
        root,
        projects: [
          { config: 'config/broken.json', heapGib: 1 },
          { config: 'config/healthy.json', heapGib: 1 }
        ],
        memoryBytes: 2 * 1024 ** 3,
        checkers: 2,
        parallelism: 1
      })
      expect(failures).toHaveLength(1)
      expect(failures[0].message).toContain('broken.json exited with code 1')
      expect(readFileSync(join(root, 'checked.txt'), 'utf8')).toBe(
        'config/broken.json\nconfig/healthy.json\n'
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

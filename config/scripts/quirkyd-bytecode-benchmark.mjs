#!/usr/bin/env node
/**
 * Measures what Bun's `--bytecode` does to standalone quirkyd and CLI startup, size and memory.
 * Builds its own variants, so the shipped artifact is unchanged. Runs in the Standalone quirkyd
 * workflow with `bytecode_benchmark` set.
 */
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { BUN_STANDALONE_INTERPRETER_ARGS } from '../../src/shared/bun-compiled-executable.ts'
import { buildQuirkydCli, buildQuirkydEntry } from './quirkyd-entry-build.mjs'
import { compileQuirkydExecutable } from './quirkyd-standalone-build.mjs'

const ROOT = resolve(import.meta.dirname, '../..')
const WARMUP_ROUNDS = 5
const { values } = parseArgs({
  options: {
    rounds: { type: 'string', default: '40' },
    output: { type: 'string', default: 'dist/quirkyd-bytecode-benchmark.json' }
  }
})
const rounds = Number(values.rounds)
if (!Number.isInteger(rounds) || rounds < 1) {
  throw new Error(`--rounds must be a positive integer, got ${values.rounds}`)
}

const temporary = mkdtempSync(join(tmpdir(), 'quirkyd-bytecode-'))
try {
  const report = await runBenchmark()
  const output = resolve(ROOT, values.output)
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
  const markdown = renderMarkdown(report)
  console.log(markdown)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  }
} finally {
  rmSync(temporary, { recursive: true, force: true })
}

async function runBenchmark() {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  // Measured from another directory than the build's, so a baked-in path cannot pass.
  const building = join(temporary, 'building')
  const installed = join(temporary, 'installed')
  mkdirSync(building)
  const serverEntry = join(building, 'quirkyd-server.js')
  await buildQuirkydEntry(serverEntry)
  const servers = [
    { name: 'current', extraArgs: [] },
    { name: 'cjs control', extraArgs: ['--format=cjs'] },
    { name: 'bytecode', extraArgs: ['--format=cjs', '--bytecode'] }
  ]
  for (const { name, extraArgs } of servers) {
    const executable = join(building, serverFilename(name))
    compileQuirkydExecutable({ root: ROOT, serverEntry, executable, extraArgs })
  }
  await buildCliVariants(building, version)
  renameSync(building, installed)

  const serverVariants = servers.map(({ name }) => {
    const executable = join(installed, serverFilename(name))
    return {
      name,
      program: executable,
      prefixArgs: [],
      env: {},
      files: [executable],
      bytecode: name === 'bytecode'
    }
  })
  const cliVariants = ['current', 'rebundled control', 'bytecode'].map((name) => {
    const entry = cliEntry(installed, name)
    return {
      name,
      program: join(installed, serverFilename('current')),
      prefixArgs: [...BUN_STANDALONE_INTERPRETER_ARGS, entry],
      env: { BUN_BE_BUN: '1' },
      files: [entry, `${entry}.jsc`].filter((path) => existsSync(path)),
      bytecode: name === 'bytecode'
    }
  })

  return {
    commit: process.env.GITHUB_SHA ?? null,
    bun: readFileSync(join(ROOT, 'config/.bun-version'), 'utf8').trim(),
    rounds,
    scenarios: [
      measureScenario('quirkyd module load', serverVariants, ['--quirkyd-smoke-load-check'], {
        code: 0
      }),
      measureScenario('quirky --version', cliVariants, ['--version'], {
        code: 0,
        stdout: `${version}\n`
      }),
      measureScenario('quirky --help', cliVariants, ['--help'], { code: 0 }),
      // Without a running app this still loads the runtime client, which --help skips.
      measureScenario('quirky status --json', cliVariants, ['status', '--json'], {})
    ]
  }
}

async function buildCliVariants(directory, version) {
  const source = join(directory, 'cli-source', 'index.js')
  await buildQuirkydCli(source)
  const current = cliEntry(directory, 'current')
  mkdirSync(dirname(current), { recursive: true })
  copyFileSync(source, current)

  // Bun replaces __dirname with the build machine's path; the CLI finds its package beside itself.
  const [shebang, ...body] = readFileSync(source, 'utf8').split('\n')
  if (!shebang.startsWith('#!')) {
    throw new Error('The CLI bundle no longer starts with a shebang')
  }
  writeFileSync(
    source,
    [
      shebang,
      'var __quirkyCliDirname=__quirkyModulePath,__quirkyCliFilename=__quirkyModuleFilename;',
      ...body
    ].join('\n')
  )
  // Bun also bakes in a literal module.path, but not one that a define introduces.
  const cliPathDefines = [
    '__dirname=__quirkyCliDirname',
    '__filename=__quirkyCliFilename',
    '__quirkyModulePath=module.path',
    '__quirkyModuleFilename=module.filename'
  ].flatMap((define) => ['--define', define])
  for (const [name, extraArgs] of [
    ['rebundled control', []],
    ['bytecode', ['--bytecode']]
  ]) {
    runChecked('bun', [
      'build',
      source,
      '--target=bun',
      '--format=cjs',
      ...extraArgs,
      ...cliPathDefines,
      '--external',
      '*.node',
      '--outdir',
      dirname(cliEntry(directory, name))
    ])
  }
  for (const name of ['current', 'rebundled control', 'bytecode']) {
    writeFileSync(
      join(dirname(cliEntry(directory, name)), '..', 'package.json'),
      `${JSON.stringify({ type: 'commonjs', private: true, version })}\n`
    )
  }
}

function serverFilename(name) {
  return `quirkyd-${name.replaceAll(' ', '-')}`
}

function cliEntry(directory, name) {
  return join(directory, `cli-${name.replaceAll(' ', '-')}`, 'out', 'cli', 'index.js')
}

function runChecked(program, args) {
  const result = spawnSync(program, args, { cwd: ROOT, encoding: 'utf8' })
  if (result.error || result.status !== 0) {
    throw new Error(
      `${program} ${args.join(' ')} failed: ${result.error?.message ?? result.stderr}`
    )
  }
}

function measureScenario(name, variants, args, expected) {
  const reference = runVariant(variants[0], args)
  for (const variant of variants) {
    checkBehavior(name, variant, args, expected, reference)
    checkBytecodeUse(name, variant, args)
  }
  const samples = new Map(variants.map((variant) => [variant.name, []]))
  for (let round = -WARMUP_ROUNDS; round < rounds; round += 1) {
    // Rotate the order so no variant always runs first after another.
    const shift = (round + WARMUP_ROUNDS) % variants.length
    for (const variant of [...variants.slice(shift), ...variants.slice(0, shift)]) {
      const startedAt = performance.now()
      const result = runVariant(variant, args)
      const elapsed = performance.now() - startedAt
      if (result.status !== reference.status) {
        throw new Error(`${name} (${variant.name}) exited ${result.status} while being timed`)
      }
      if (round >= 0) {
        samples.get(variant.name).push(elapsed)
      }
    }
  }
  return {
    name,
    variants: variants.map((variant) => {
      const milliseconds = samples.get(variant.name)
      return {
        name: variant.name,
        medianMs: percentile(milliseconds, 0.5),
        p95Ms: percentile(milliseconds, 0.95),
        peakFootprintBytes: measurePeakFootprint(variant, args),
        bytes: sum(variant.files.map((path) => statSync(path).size)),
        gzipBytes: sum(variant.files.map((path) => gzipSync(readFileSync(path)).length)),
        milliseconds
      }
    })
  }
}

function checkBehavior(scenario, variant, args, expected, reference) {
  const result = runVariant(variant, args)
  const code = expected.code ?? reference.status
  if (result.status !== code) {
    throw new Error(
      `${scenario} (${variant.name}) exited ${result.status}, expected ${code}: ${result.stderr.slice(-2000)}`
    )
  }
  if (expected.code === 0 && result.stdout !== (expected.stdout ?? reference.stdout)) {
    throw new Error(
      `${scenario} (${variant.name}) printed other output: ${result.stdout.slice(0, 500)}`
    )
  }
}

/** Bun ignores stale bytecode silently, so a timing without this check could measure nothing. */
function checkBytecodeUse(scenario, variant, args) {
  const result = runVariant(variant, args, { BUN_JSC_verboseDiskCache: '1' })
  const hit = `${result.stdout}${result.stderr}`.includes('[Disk Cache] Cache hit')
  if (hit !== variant.bytecode) {
    throw new Error(`${scenario} (${variant.name}) ${hit ? 'used' : 'did not use'} cached bytecode`)
  }
}

function variantEnvironment(variant, extra = {}) {
  // An inherited terminal or runtime selection would point the CLI at a real app.
  const inherited = Object.entries(process.env).filter(
    ([key]) => !/^(QUIRKY|BUN_|NODE_|ELECTRON_)/.test(key)
  )
  return {
    ...Object.fromEntries(inherited),
    HOME: temporary,
    QUIRKY_USER_DATA_PATH: join(temporary, 'user-data'),
    ...variant.env,
    ...extra
  }
}

function runVariant(variant, args, extraEnv) {
  const result = spawnSync(variant.program, [...variant.prefixArgs, ...args], {
    cwd: temporary,
    encoding: 'utf8',
    env: variantEnvironment(variant, extraEnv),
    timeout: 60_000
  })
  if (result.error) {
    throw result.error
  }
  return result
}

function measurePeakFootprint(variant, args) {
  const samples = Array.from({ length: 5 }, () => {
    const result = spawnSync(
      '/usr/bin/time',
      ['-l', variant.program, ...variant.prefixArgs, ...args],
      { cwd: temporary, encoding: 'utf8', env: variantEnvironment(variant), timeout: 60_000 }
    )
    const match = /(\d+)\s+peak memory footprint/.exec(result.stderr ?? '')
    if (!match) {
      throw new Error(`time -l reported no peak memory footprint for ${variant.name}`)
    }
    return Number(match[1])
  })
  return percentile(samples, 0.5)
}

function percentile(samples, fraction) {
  const sorted = samples.toSorted((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
}

function sum(numbers) {
  return numbers.reduce((total, number) => total + number, 0)
}

function renderMarkdown(report) {
  const mebibytes = (bytes) => (bytes / 1024 / 1024).toFixed(1)
  const lines = [
    `## Bun ${report.bun} bytecode startup (${report.rounds} rounds)`,
    '',
    '| Scenario | Variant | Median ms | p95 ms | Peak footprint MiB | Size MiB | Gzip MiB |',
    '|---|---|---:|---:|---:|---:|---:|'
  ]
  for (const scenario of report.scenarios) {
    for (const variant of scenario.variants) {
      lines.push(
        `| ${scenario.name} | ${variant.name} | ${variant.medianMs.toFixed(1)} | ${variant.p95Ms.toFixed(1)} | ${mebibytes(variant.peakFootprintBytes)} | ${mebibytes(variant.bytes)} | ${mebibytes(variant.gzipBytes)} |`
      )
    }
  }
  return `${lines.join('\n')}\n`
}

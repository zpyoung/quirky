import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { resolveOxcCliInvocation } from './oxc-cli-invocation.mjs'
import {
  collectChangedFiles,
  computePassHash,
  readPassHash,
  writePassHash
} from './check-changed-pass-cache.mjs'
import {
  importerPattern,
  isUnitTestFile,
  selectImportingTests
} from './check-changed-direct-tests.mjs'
import { runMobileTests } from './check-changed-mobile-tests.mjs'
import { planChangedChecks } from './check-changed-selection.mjs'
import { resolvePnpmCliInvocation } from './pnpm-cli-invocation.mjs'

const OUTPUT_TAIL_LINES = 200
const HEARTBEAT_MS = 60_000
const DEFAULT_STEP_TIMEOUT_MINUTES = 30
const MAX_PATH_ARGUMENT_CHARS = 24_000
const DEFAULT_VITEST_MAX_WORKERS = '2'
const LINTABLE = /\.[cm]?[jt]sx?$/
const ANTI_SLOP_ROOTS = ['src/', 'config/', 'tests/', 'mobile/']
const TEST_FILE_PATHSPECS = [
  '*.test.ts',
  '*.test.tsx',
  '*.test.mts',
  '*.test.cts',
  '*.test.js',
  '*.test.mjs',
  '*.test.cjs',
  '*.test.jsx'
]

function parseArgs(argv) {
  const options = {
    force: false,
    tests: false,
    base: null,
    maxWorkers: null,
    stepTimeoutMs: DEFAULT_STEP_TIMEOUT_MINUTES * 60_000
  }
  for (const argument of argv) {
    if (argument === '--') {
      continue
    } else if (argument === '--force') {
      options.force = true
    } else if (argument === '--tests') {
      options.tests = true
    } else if (argument.startsWith('--base=')) {
      options.base = argument.slice('--base='.length)
    } else if (/^--max-?workers=\d+$/i.test(argument)) {
      options.maxWorkers = argument.split('=')[1]
    } else if (/^--timeout=\d+$/.test(argument)) {
      options.stepTimeoutMs = Number(argument.split('=')[1]) * 60_000
    } else {
      throw new Error(
        `Unknown option ${argument}. Use --force, --tests, --base=<ref>, --maxWorkers=<n>, --timeout=<minutes>.`
      )
    }
  }
  return options
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

function gitShow(root, spec) {
  const result = spawnSync('git', ['show', spec], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore']
  })
  return result.status === 0 ? result.stdout : null
}

function resolveMergeBase(root, requested) {
  for (const candidate of [
    requested,
    process.env.QUIRKY_CODE_QUALITY_BASE,
    'origin/main',
    'main'
  ]) {
    if (!candidate) {
      continue
    }
    const verified = spawnSync(
      'git',
      ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`],
      {
        cwd: root,
        stdio: 'ignore'
      }
    )
    if (verified.status === 0) {
      return { ref: candidate, mergeBase: git(root, ['merge-base', candidate, 'HEAD']) }
    }
  }
  throw new Error('No base: fetch origin/main or pass --base=<ref>.')
}

function seconds(startedAt) {
  return `${((performance.now() - startedAt) / 1000).toFixed(1)}s`
}

function tail(text) {
  const lines = text.trimEnd().split(/\r?\n/)
  if (lines.length <= OUTPUT_TAIL_LINES) {
    return lines.join('\n')
  }
  return [
    `… ${lines.length - OUTPUT_TAIL_LINES} earlier lines omitted`,
    ...lines.slice(-OUTPUT_TAIL_LINES)
  ].join('\n')
}

function fitsCommandLine(files) {
  return files.reduce((total, file) => total + file.length + 1, 0) <= MAX_PATH_ARGUMENT_CHARS
}

export function chunkForCommandLine(files, limit = MAX_PATH_ARGUMENT_CHARS) {
  const chunks = []
  let length = 0
  for (const file of files) {
    const added = file.length + 1
    if (added > limit) {
      throw new Error(`Test file path exceeds the command-line budget: ${file}`)
    }
    if (chunks.length === 0 || length + added > limit) {
      chunks.push([])
      length = 0
    }
    chunks.at(-1).push(file)
    length += added
  }
  return chunks
}

/** Changed tests plus tests that import a changed module; transitive fan-out stays with CI. */
export function selectDirectTests(root, plan) {
  const related = plan.unitTests.related.filter((file) => existsSync(path.join(root, file)))
  const colocated = plan.unitTests.colocated.filter((file) => existsSync(path.join(root, file)))
  const direct = new Set([...related.filter(isUnitTestFile), ...colocated])
  const sources = related.filter((file) => !isUnitTestFile(file))
  if (sources.length > 0) {
    const grep = spawnSync(
      'git',
      ['grep', '-l', '-z', '-E', '-e', importerPattern(sources), '--', ...TEST_FILE_PATHSPECS],
      { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    )
    // status 1 means no match; anything else is a grep failure the caller must surface
    if (grep.status !== 0 && grep.status !== 1) {
      const reason = grep.stderr || grep.error?.message || `git grep exited ${grep.status}`
      throw new Error(`Could not discover tests importing changed files: ${reason.trim()}`)
    }
    const candidates = (grep.stdout ?? '')
      .split('\0')
      .filter((file) => isUnitTestFile(file))
      .map((file) => [file, readFileSync(path.join(root, file), 'utf8')])
    for (const file of selectImportingTests(sources, candidates)) {
      direct.add(file)
    }
  }
  const files = [...direct].sort()
  return {
    root: files.filter((file) => !file.startsWith('mobile/')),
    mobile: files.filter((file) => file.startsWith('mobile/')).map((file) => file.slice(7))
  }
}

/** One-file commands in the form AGENTS.md allows locally, for the agent to run. */
export function formatTestCommands(tests) {
  return [
    ...tests.root.map(
      (file) =>
        `QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts ${file}`
    ),
    ...tests.mobile.map(
      (file) =>
        `QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm --dir mobile exec vitest run --config vitest.config.ts ${file}`
    )
  ]
}

function buildWorkspacePackages(root, env) {
  const pnpm = resolvePnpmCliInvocation()
  const result = spawnSync(pnpm.command, [...pnpm.prefixArgs, 'run', 'build:packages'], {
    cwd: root,
    env,
    encoding: 'utf8'
  })
  if (result.status !== 0) {
    console.error(tail(`${result.stdout ?? ''}${result.stderr ?? result.error?.message ?? ''}`))
    throw new Error('pnpm run build:packages failed.')
  }
}

export function buildTasks(root, plan, { files, mergeBase, maxWorkers, tests }) {
  const node = process.execPath
  const oxlint = resolveOxcCliInvocation('oxlint', 'oxlint', root)
  const oxfmt = resolveOxcCliInvocation('oxfmt', 'oxfmt', root)
  const existing = files.filter((file) => existsSync(path.join(root, file)))
  const step = (program, args) => ({ program, args })
  const tasks = []

  if (plan.typecheckProjects.length > 0) {
    tasks.push({
      name: `typecheck (${plan.typecheckProjects.map((config) => path.basename(config, '.json')).join(', ')})`,
      steps: [
        step(node, [
          'config/scripts/run-typecheck-projects-in-parallel.mjs',
          ...plan.typecheckProjects.map((config) => `--project=${config}`)
        ])
      ]
    })
  }
  if (plan.e2eTypecheck) {
    tasks.push({
      name: 'typecheck (e2e)',
      steps: [step(node, ['config/scripts/run-e2e-typecheck.mjs'])]
    })
  }
  if (tests && (tests.root.length > 0 || tests.mobile.length > 0)) {
    const workers = `--maxWorkers=${maxWorkers ?? DEFAULT_VITEST_MAX_WORKERS}`
    const groups = []
    if (tests.root.length > 0) {
      groups.push([
        step(node, ['config/scripts/ensure-native-runtime.mjs', '--runtime=node']),
        ...chunkForCommandLine(tests.root).map((chunk) => ({
          ...step(node, [
            'node_modules/vitest/vitest.mjs',
            'run',
            '--config',
            'config/vitest.config.ts',
            workers,
            ...chunk
          ]),
          label: `root Vitest (${chunk.length} file(s))`,
          independent: true
        }))
      ])
    }
    // serial with the root run so the worker cap applies across both
    if (tests.mobile.length > 0) {
      groups.push(
        chunkForCommandLine(tests.mobile).map((chunk) => ({
          label: 'mobile Vitest',
          independent: true,
          run: (context) => runMobileTests(context, chunk, workers)
        }))
      )
    }
    tasks.push({ name: 'unit tests', groups })
  }
  if (plan.staticAnalysis) {
    tasks.push({
      name: 'changed-code quality',
      steps: [step(node, ['config/scripts/check-changed-code-quality.mjs', mergeBase])]
    })
    if (existing.length > 0) {
      tasks.push({
        name: 'format',
        steps: [
          step(oxfmt.command, [
            ...oxfmt.prefixArgs,
            '--check',
            '--no-error-on-unmatched-pattern',
            ...(fitsCommandLine(existing) ? existing : ['.'])
          ])
        ]
      })
    }
    const lintable = existing.filter((file) => LINTABLE.test(file))
    if (lintable.length > 0) {
      const wholeTree = !fitsCommandLine(lintable)
      const antiSlop = lintable.filter((file) =>
        ANTI_SLOP_ROOTS.some((prefix) => file.startsWith(prefix))
      )
      tasks.push({
        name: 'oxlint',
        steps: [
          step(oxlint.command, [
            ...oxlint.prefixArgs,
            '--quiet',
            '--no-error-on-unmatched-pattern',
            ...(wholeTree ? [] : lintable)
          ]),
          ...(antiSlop.length > 0
            ? [
                step(node, ['config/scripts/sync-anti-slop-plugin.mjs']),
                step(oxlint.command, [
                  ...oxlint.prefixArgs,
                  '--config',
                  'config/oxlint-anti-slop.json',
                  '--deny-warnings',
                  ...(wholeTree ? ANTI_SLOP_ROOTS : antiSlop)
                ])
              ]
            : [])
        ]
      })
    }
  }
  for (const check of plan.checks) {
    tasks.push({
      name: check.name,
      steps: [
        check.oxlint
          ? step(oxlint.command, [...oxlint.prefixArgs, ...check.oxlint])
          : step(node, check.args)
      ]
    })
  }
  return tasks
}

export async function runTask(task, { root, env, runProcess, stepTimeoutMs }) {
  const startedAt = performance.now()
  const failures = []
  const timeoutMs = stepTimeoutMs || null
  for (const steps of task.groups ?? [task.steps]) {
    for (const { program, args, label = args?.[0], independent, run } of steps) {
      let output
      try {
        const result = await (run
          ? run({ root, env, runProcess, timeoutMs })
          : runProcess({ program, args, cwd: root, env, timeoutMs }, 'tail'))
        if (result.code === 0 && !result.timedOut) {
          continue
        }
        output = result.stdout + result.stderr
        if (result.timedOut) {
          output += `\nTimed out after ${Math.round(stepTimeoutMs / 60_000)} min; pass --timeout=<minutes> to extend.`
        }
        output ||= `exited with code ${result.code}`
      } catch (error) {
        output = error.message ?? String(error)
      }
      failures.push([label, tail(output)].filter(Boolean).join('\n'))
      if (!independent) {
        break
      }
    }
  }
  return {
    task,
    ok: failures.length === 0,
    output: failures.join('\n'),
    elapsed: seconds(startedAt)
  }
}

async function runPool(tasks, concurrency, run) {
  const results = []
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
      while (next < tasks.length) {
        results.push(await run(tasks[next++]))
      }
    })
  )
  return results
}

function printTestCommands(tests) {
  const commands = formatTestCommands(tests)
  if (commands.length === 0) {
    return
  }
  console.log(
    `\nTests to run before handoff (${commands.length}; not run here, pass --tests to run them):`
  )
  for (const command of commands) {
    console.log(`  ${command}`)
  }
}

export async function main(root, argv) {
  const startedAt = performance.now()
  const options = parseArgs(argv)
  const { ref, mergeBase } = resolveMergeBase(root, options.base)
  const files = collectChangedFiles(root, mergeBase)
  if (files.length === 0) {
    console.log(`check:changed: no changes against ${ref}.`)
    return 0
  }
  const plan = planChangedChecks(files, {
    scriptsDir: path.join(root, 'config', 'scripts'),
    listDirectory: (directory) => {
      try {
        return readdirSync(path.join(root, directory))
      } catch {
        return []
      }
    },
    // working-tree and merge-base text; null where the file is absent on that side
    readVersions: (file) => [
      existsSync(path.join(root, file)) && statSync(path.join(root, file)).isFile()
        ? readFileSync(path.join(root, file), 'utf8')
        : null,
      gitShow(root, `${mergeBase}:${file}`)
    ]
  })
  const tests = selectDirectTests(root, plan)
  const hash = computePassHash(root, mergeBase, options.tests ? 'tests' : '')
  if (!options.force && readPassHash(root) === hash) {
    console.log('Nothing changed since last passing run.')
    if (!options.tests) {
      printTestCommands(tests)
    }
    return 0
  }

  const env = {
    ...process.env,
    QUIRKY_BACKGROUND_LAUNCH: '1',
    // spawned gates that read the base themselves must use --base too
    QUIRKY_CODE_QUALITY_BASE: mergeBase,
    ...(options.tests ? { QUIRKY_ALLOW_LOCAL_TESTS: '1' } : {}),
    ...(process.stdout.isTTY ? { FORCE_COLOR: '1' } : {})
  }
  if (process.stdout.isTTY) {
    delete env.NO_COLOR
  }
  buildWorkspacePackages(root, env)
  const { runProcess } = await import('@quirky/process-host')
  const tasks = buildTasks(root, plan, {
    files,
    mergeBase,
    maxWorkers: options.maxWorkers,
    tests: options.tests ? tests : null
  })
  console.log(
    `check:changed: ${files.length} changed file(s) since ${ref} (${mergeBase.slice(0, 10)}); running ${tasks.length} check(s).`
  )

  // typecheck and tests lead the queue: they take longest, so the short checks fill in around them
  const concurrency = Math.max(3, Math.floor(availableParallelism() / 3))
  const running = new Map()
  const heartbeat = setInterval(() => {
    const active = [...running].map(([name, taskStartedAt]) => `${name} ${seconds(taskStartedAt)}`)
    console.log(`… ${seconds(startedAt)} elapsed; running: ${active.join(', ')}`)
  }, HEARTBEAT_MS)
  heartbeat.unref()
  const results = await runPool(tasks, concurrency, async (task) => {
    running.set(task.name, performance.now())
    const result = await runTask(task, {
      root,
      env,
      runProcess,
      stepTimeoutMs: options.stepTimeoutMs
    })
    running.delete(task.name)
    if (result.ok) {
      console.log(`✓ ${task.name} (${result.elapsed})`)
    } else {
      console.error(`\n✗ ${task.name} (${result.elapsed})\n${result.output}`)
    }
    return result
  }).finally(() => clearInterval(heartbeat))
  const failed = results.filter((result) => !result.ok)
  if (failed.length > 0) {
    console.error(
      `\n✗ ${failed.length} of ${results.length} check(s) failed in ${seconds(startedAt)}: ${failed.map((result) => result.task.name).join(', ')}`
    )
    if (!options.tests) {
      printTestCommands(tests)
    }
    return 1
  }
  writePassHash(root, hash)
  console.log(`✓ ${results.length} check(s) passed in ${seconds(startedAt)}.`)
  if (!options.tests) {
    printTestCommands(tests)
  }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
    process.exitCode = await main(root, process.argv.slice(2))
  } catch (error) {
    console.error(`check:changed: ${error.message ?? error}`)
    process.exitCode = 1
  }
}

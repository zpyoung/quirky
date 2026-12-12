import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { parse, printParseErrorCode } from 'jsonc-parser'
import { collectChangedFiles } from './check-changed-pass-cache.mjs'
import { runOxlint } from './run-oxlint.mjs'
import { resolveTsrsTypecheckCommand, supportsTsrs } from './tsrs-typecheck-compiler.mjs'

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
const TAIL_LINES = 120

function timeoutMs() {
  const pinned = process.env.QUIRKY_EXPLICIT_CHECK_TIMEOUT_MS
  if (pinned === undefined || pinned === '') {
    return DEFAULT_TIMEOUT_MS
  }
  const parsed = Number(pinned)
  if (!Number.isInteger(parsed) || !(parsed > 0)) {
    throw new Error('QUIRKY_EXPLICIT_CHECK_TIMEOUT_MS must be a positive integer.')
  }
  return parsed
}

function baseCommit(root) {
  for (const ref of ['origin/main', 'main']) {
    const result = spawnSync('git', ['merge-base', 'HEAD', ref], { cwd: root, encoding: 'utf8' })
    if (result.error) {
      throw result.error
    }
    if (result.status === 0) {
      return result.stdout.trim()
    }
  }
  return 'HEAD'
}

function explicitChangedFiles(cwd, args) {
  const root = realpathSync(
    execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trimEnd()
  )
  const changed = new Set(collectChangedFiles(root, baseCommit(root)))
  const files = new Set()
  for (const arg of args) {
    const file = path.resolve(cwd, arg)
    if (
      arg.startsWith('-') ||
      !/\.[cm]?[jt]sx?$/.test(file) ||
      !changed.has(path.relative(root, file)) ||
      !lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
      realpathSync(file) !== file
    ) {
      throw new Error(`Expected a directly named changed source file: ${arg}`)
    }
    files.add(file)
  }
  return { files, root }
}

// The owning program per tree, mirroring TYPECHECK_INPUTS in check-changed-selection.mjs:
// shared, preload, main and config files are homed in the node program, which includes them.
const PROJECTS_BY_PREFIX = [
  ['src/packages/process-host/', 'src/packages/process-host/tsconfig.test.json'],
  ['src/renderer/', 'config/tsconfig.tc.web.json'],
  ['src/cli/', 'config/tsconfig.tc.cli.json'],
  ['tests/', 'config/tsconfig.e2e.json'],
  ['src/main/', 'config/tsconfig.node.json'],
  ['src/preload/', 'config/tsconfig.node.json'],
  ['src/relay/', 'config/tsconfig.node.json'],
  ['src/shared/', 'config/tsconfig.node.json'],
  ['src/types/', 'config/tsconfig.node.json'],
  ['config/', 'config/tsconfig.node.json']
]

function toPosix(file) {
  return file.split(path.sep).join('/')
}

function owningConfig(root, file) {
  const relative = toPosix(path.relative(root, file))
  const mapped =
    PROJECTS_BY_PREFIX.find(([prefix]) => relative.startsWith(prefix))?.[1] ??
    (/^[^/]+\.config\.[cm]?[jt]s$/.test(relative) ? 'config/tsconfig.node.json' : undefined)
  if (mapped && existsSync(path.join(root, mapped))) {
    return mapped
  }
  let dir = path.dirname(file)
  for (;;) {
    const candidate = path.join(dir, 'tsconfig.json')
    if (existsSync(candidate)) {
      return toPosix(path.relative(root, candidate))
    }
    if (dir === root) {
      break
    }
    dir = path.dirname(dir)
  }
  throw new Error(`No tsconfig owns ${relative}; cannot scope its typecheck.`)
}

// The .d.ts subset of one owning include entry: ambient declarations load into the scoped
// program without the entry's ordinary roots becoming roots of it.
function ambientPattern(entry, configDirectory) {
  const absolute = toPosix(path.resolve(configDirectory, entry.replaceAll('\\', '/')))
  if (!absolute.includes('*')) {
    if (absolute.endsWith('.d.ts')) {
      return existsSync(absolute) ? absolute : null
    }
    if (/\.(?:[cm]?[jt]sx?|json)$/.test(absolute)) {
      return null
    }
    return existsSync(absolute) ? `${absolute}/**/*.d.ts` : null
  }
  const recursive = absolute.indexOf('/**')
  if (recursive !== -1) {
    const tree = absolute.slice(0, recursive)
    return existsSync(tree) ? `${tree}/**/*.d.ts` : null
  }
  const prefix = absolute.slice(0, absolute.indexOf('*'))
  const directory = prefix.slice(0, prefix.lastIndexOf('/') + 1)
  return existsSync(directory) ? `${directory}*.d.ts` : null
}

function readTsconfig(configFile) {
  const parseErrors = []
  const parsed = parse(readFileSync(configFile, 'utf8'), parseErrors, {
    allowTrailingComma: true
  })
  if (parseErrors.length > 0) {
    throw new Error(
      parseErrors
        .map(
          (error) =>
            `${configFile}: JSONC parse error ${printParseErrorCode(error.error)} at offset ${error.offset}`
        )
        .join('\n')
    )
  }
  return parsed
}

function ambientPatterns(configFile, seen = new Set()) {
  if (seen.has(configFile) || !existsSync(configFile)) {
    return []
  }
  seen.add(configFile)
  const parsed = readTsconfig(configFile)
  if (Array.isArray(parsed?.include)) {
    const directory = path.dirname(configFile)
    return [
      ...new Set(
        parsed.include
          .filter((entry) => typeof entry === 'string')
          .flatMap((entry) => {
            const pattern = ambientPattern(entry, directory)
            return pattern ? [pattern] : []
          })
      )
    ]
  }
  const bases = [parsed?.extends]
    .flat()
    .flatMap((entry) => (typeof entry === 'string' && entry.startsWith('.') ? [entry] : []))
  for (const base of bases) {
    const candidate = path.resolve(path.dirname(configFile), base)
    const resolved = [candidate, `${candidate}.json`].find(
      (file) => file.endsWith('.json') && existsSync(file)
    )
    if (resolved) {
      return ambientPatterns(resolved, seen)
    }
  }
  return []
}

// The repo node config declares only `electron-vite/node`, replacing the toolkit node's
// `node` types, so an isolated JS root loses the Node ambient declarations it needs.
function nodeScriptTypes(configFile) {
  const declared = readTsconfig(configFile)?.compilerOptions?.types
  if (
    declared !== undefined &&
    (!Array.isArray(declared) || declared.some((entry) => typeof entry !== 'string'))
  ) {
    throw new Error(`${configFile}: compilerOptions.types must be an array of strings.`)
  }
  return [...new Set([...(declared ?? []), 'node'])]
}

// A config that extends the owning project, roots only the named files, and includes only
// the .d.ts subset of that project's trees, so the compiler builds that project's program
// from those roots instead of resolving the nearest (solution) tsconfig and building every
// referenced program (or inherited include) for one file. Extending preserves project paths.
function scopedConfig(root, config, files) {
  const directory = path.join(root, '.cache', 'typecheck', 'scoped')
  mkdirSync(directory, { recursive: true })
  const configFile = path.join(root, config)
  const rel = (target) => {
    const relative = toPosix(path.relative(directory, target))
    return relative.startsWith('.') ? relative : `./${relative}`
  }
  const include = ambientPatterns(configFile).map(rel)
  // JS is a root of no owning program (no allowJs there), so the scoped config opts in for
  // its group only; with include limited to .d.ts, checkJs cannot widen to unrelated JS roots.
  const needsJs = files.some((file) => !/\.(?:[cm]?ts|tsx)$/.test(file))
  // Node-script roots keep the node config's declared types plus `node`; the compiler
  // resolves all other inheritance, and other programs keep their types untouched.
  const nodeTypes =
    needsJs && config === 'config/tsconfig.node.json' ? nodeScriptTypes(configFile) : null
  const identity = createHash('sha256')
    .update([config, ...files, ...include, needsJs ? 'js' : 'ts', ...(nodeTypes ?? [])].join('\n'))
    .digest('hex')
    .slice(0, 16)
  const file = path.join(directory, `${identity}.json`)
  const scoped = {
    extends: rel(configFile),
    files: files.map(rel),
    include,
    // Scoped roots are not built output; composite would demand built declarations for them.
    compilerOptions: {
      composite: false,
      ...(needsJs ? { allowJs: true, checkJs: true } : {}),
      ...(nodeTypes ? { types: nodeTypes } : {})
    }
  }
  writeFileSync(file, `${JSON.stringify(scoped, null, 2)}\n`)
  return file
}

function tail(output) {
  return output.split('\n').slice(-TAIL_LINES).join('\n').trim()
}

const DIAGNOSTIC_LINE = /^(.+?)\((\d+),(\d+)\): (?:error|warning) TS\d+: /

// Complete only when every non-continuation line is an ordinary file diagnostic (or the
// compiler's error-count epilogue); a bare/config/global line makes the output unfilterable.
function parseDiagnostics(output, root) {
  const diagnostics = []
  /** @type {{ file: string; lines: string[] } | null} */
  let current = null
  let complete = true
  for (const line of output.split('\n')) {
    if (!line.trim()) {
      continue
    }
    if (/^Found \d+ errors?(?: in \d+ files?)?\.?\s*$/.test(line)) {
      current = null
      continue
    }
    const match = DIAGNOSTIC_LINE.exec(line)
    if (match) {
      const shown = match[1].replaceAll('\\', '/')
      if (shown.endsWith('.json')) {
        complete = false
      }
      const file = toPosix(path.isAbsolute(shown) ? shown : path.resolve(root, shown))
      current = { file, lines: [line] }
      diagnostics.push(current)
      continue
    }
    if (current && /^\s+\S/.test(line)) {
      current.lines.push(line)
      continue
    }
    complete = false
    current = null
  }
  return { complete, diagnostics }
}

function runScopedTypecheck(root, files, boundMs) {
  let failed = false
  if (!supportsTsrs()) {
    throw new Error(
      `tsrs is unavailable on ${process.platform}/${process.arch}; run the full project typecheck in CI instead.`
    )
  }
  const groups = new Map()
  for (const file of files) {
    const config = owningConfig(root, file)
    groups.set(config, [...(groups.get(config) ?? []), file])
  }
  for (const [config, groupFiles] of groups) {
    const names = groupFiles.map((file) => toPosix(path.relative(root, file)))
    const command = resolveTsrsTypecheckCommand(scopedConfig(root, config, groupFiles), root)
    // Non-pretty output is the parseable diagnostic form; the native check stays type-only.
    command.args.push('--pretty', 'false')
    const result = spawnSync(command.program, command.args, {
      cwd: command.cwd,
      encoding: 'utf8',
      timeout: boundMs,
      killSignal: 'SIGKILL',
      maxBuffer: MAX_OUTPUT_BYTES
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    if (result.error && 'code' in result.error && result.error.code === 'ETIMEDOUT') {
      console.error(
        `typecheck:files timed out after ${boundMs} ms checking ${names.join(', ')} under ${config}.\n${tail(output) || '(no compiler output)'}`
      )
      failed = true
      continue
    }
    if (result.error) {
      console.error(
        `typecheck:files could not run the compiler under ${config}: ${result.error.message}\n${tail(output)}`.trimEnd()
      )
      failed = true
      continue
    }
    if (result.signal) {
      console.error(
        `typecheck:files compiler exited with signal ${result.signal} under ${config} checking ${names.join(', ')}.\n${tail(output) || '(no compiler output)'}`
      )
      failed = true
      continue
    }
    if (result.status === 0) {
      continue
    }
    const parsed =
      result.status === 1 || result.status === 2 ? parseDiagnostics(output, root) : null
    if (parsed === null || !parsed.complete || parsed.diagnostics.length === 0) {
      console.error(
        `typecheck:files failed under ${config} without complete file diagnostics in ${names.join(', ')} (exit ${result.status}).\n${tail(output) || `exited with code ${result.status}`}`
      )
      failed = true
      continue
    }
    const named = new Set(groupFiles.map((file) => toPosix(file)))
    const kept = parsed.diagnostics
      .filter((diagnostic) => named.has(diagnostic.file))
      .flatMap((diagnostic) => diagnostic.lines)
    if (kept.length === 0) {
      continue
    }
    console.error(kept.join('\n'))
    failed = true
  }
  return failed ? 1 : 0
}

try {
  const [mode, ...args] = process.argv.slice(2)
  if (args[0] === '--') {
    args.shift()
  }
  if ((mode !== 'lint' && mode !== 'typecheck') || args.length === 0) {
    throw new Error('Pass explicit changed files to pnpm lint:files or pnpm typecheck:files.')
  }
  const { files, root } = explicitChangedFiles(process.cwd(), args)
  const boundMs = timeoutMs()
  process.exitCode =
    mode === 'lint'
      ? runOxlint(['--threads=2', '--no-ignore', '--', ...files], {
          root,
          environment: { RAYON_NUM_THREADS: '2', TSRS_FAST: '0' },
          timeoutMs: boundMs
        })
      : runScopedTypecheck(root, files, boundMs)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}

import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { matchesGlob, posix, resolve } from 'node:path'
import { readPinnedUnitPlan } from './ci-unit-plan-evidence.mjs'

const require = createRequire(import.meta.url)
const SOURCE_PATH = /^src\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.ts$/
const COMPETING_EXTENSIONS = ['', '.js', '.mjs', '.mts', '.jsx', '.tsx', '.json']

function poolTestPath(file) {
  return (
    typeof file === 'string' &&
    SOURCE_PATH.test(file) &&
    file.endsWith('.test.ts') &&
    !file.split('/').includes('node_modules')
  )
}

function sourceTarget(file, specifier) {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    return posix.join(posix.dirname(file), specifier)
  }
  if (specifier.startsWith('@/') || specifier.startsWith('@renderer/')) {
    return posix.join('src/renderer/src', specifier.slice(specifier.indexOf('/') + 1))
  }
  return undefined
}

/** Certify the whole static dependency closure once, on the checkout publishing the plan. */
export function findVitestPoolFiles(files, root = process.cwd()) {
  const { isVitestPoolableSource } = require('./vitest-poolable-syntax.mjs')
  root = realpathSync(root)
  const resolved = new Map()
  const verdicts = new Map()

  function resolveDependency(file, specifier) {
    const target = sourceTarget(file, specifier)
    if (!target) {
      return undefined
    }
    if (!resolved.has(target)) {
      let candidate = target
      if (!target.endsWith('.ts')) {
        candidate = `${target}.ts`
        if (
          SOURCE_PATH.test(candidate) &&
          COMPETING_EXTENSIONS.some((suffix) =>
            lstatSync(resolve(root, target + suffix), { throwIfNoEntry: false })
          )
        ) {
          candidate = undefined
        }
      }
      resolved.set(target, candidate)
    }
    return resolved.get(target)
  }

  function poolable(file, test = false) {
    if (
      !file ||
      !SOURCE_PATH.test(file) ||
      file.endsWith('.d.ts') ||
      (!test && file.endsWith('.test.ts')) ||
      file.split('/').includes('node_modules')
    ) {
      return false
    }
    if (!verdicts.has(file)) {
      // An in-progress dependency is a cycle, not evidence of purity.
      verdicts.set(file, false)
      const path = resolve(root, file)
      try {
        if (!lstatSync(path, { throwIfNoEntry: false })?.isFile() || realpathSync(path) !== path) {
          return false
        }
        const contents = readFileSync(path, 'utf8')
        // Most impure suites can skip parsing; the proof never relies on this shortcut.
        if (/\b(?:vi|process|globalThis|performance)\s*(?:\.|\[|\?\.)/.test(contents)) {
          return false
        }
        verdicts.set(
          file,
          isVitestPoolableSource(file, contents, test, (specifier) =>
            poolable(resolveDependency(file, specifier))
          )
        )
      } catch (error) {
        if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes(error?.code)) {
          return false
        }
        throw error
      }
    }
    return verdicts.get(file)
  }

  return files.filter((file) => poolTestPath(file) && poolable(file, true)).sort()
}

export function readPlannedVitestPoolFiles(env = process.env) {
  if (env.CI !== 'true' || env.QUIRKY_BALANCE_UNIT_SHARDS !== '1') {
    return []
  }
  const plan = readPinnedUnitPlan(env)
  if (!plan) {
    return []
  }
  const discovered = new Set(Array.isArray(plan.files) ? plan.files : [])
  const eligible = plan.poolFiles
  if (
    !Array.isArray(plan.files) ||
    !Array.isArray(eligible) ||
    new Set(eligible).size !== eligible.length ||
    !eligible.every((file) => poolTestPath(file) && discovered.has(file))
  ) {
    throw new Error('Unit selection plan has invalid Vitest pool files')
  }
  return eligible
}

export function ordinaryVitestPoolFiles(files, nodeRuntimePatterns, measurements) {
  const literals = new Set(measurements)
  const globs = []
  for (const pattern of nodeRuntimePatterns) {
    if (/[*?\[{]/.test(pattern)) {
      globs.push(pattern)
    } else {
      literals.add(pattern)
    }
  }
  return files.filter(
    (file) => !literals.has(file) && !globs.some((pattern) => matchesGlob(file, pattern))
  )
}

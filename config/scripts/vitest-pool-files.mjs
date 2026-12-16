import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { poolTestPath, SOURCE_PATH } from './vitest-pool-plan.mjs'
import { isVitestPoolableSource } from './vitest-poolable-syntax.mjs'

const COMPETING_EXTENSIONS = ['', '.js', '.mjs', '.mts', '.jsx', '.tsx', '.json']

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

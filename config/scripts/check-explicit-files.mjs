import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { collectChangedFiles } from './check-changed-pass-cache.mjs'
import { runOxlint } from './run-oxlint.mjs'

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
  return files
}

try {
  const [mode, ...args] = process.argv.slice(2)
  if (args[0] === '--') {
    args.shift()
  }
  if ((mode !== 'lint' && mode !== 'typecheck') || args.length === 0) {
    throw new Error('Pass explicit changed files to pnpm lint:files or pnpm typecheck:files.')
  }
  const root = process.cwd()
  const files = explicitChangedFiles(root, args)
  process.exitCode = runOxlint(
    [
      '--threads=2',
      '--no-ignore',
      ...(mode === 'typecheck' ? ['--type-check-only'] : []),
      '--',
      ...files
    ],
    { root, environment: { RAYON_NUM_THREADS: '2', TSRS_FAST: '0' } }
  )
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

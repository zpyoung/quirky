import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { resolveOxcCliInvocation } from './oxc-cli-invocation.mjs'

const repoTsrsLint = fileURLToPath(new URL('../../node_modules/.bin/tsrs-lint', import.meta.url))

export function resolveOxlintInvocation(root = process.cwd(), env = process.env) {
  const workspaceTsrsLint = path.join(root, 'node_modules', '.bin', 'tsrs-lint')
  const childEnv = {
    ...env,
    OXLINT_TSGOLINT_PATH:
      workspaceTsrsLint === repoTsrsLint || existsSync(workspaceTsrsLint)
        ? workspaceTsrsLint
        : repoTsrsLint
  }
  // Oxlint forwards these Go-only profiler flags even to an explicitly selected backend.
  delete childEnv.OXLINT_TSGOLINT_TRACE
  delete childEnv.OXLINT_TSGOLINT_CPU
  delete childEnv.OXLINT_TSGOLINT_HEAP
  delete childEnv.OXLINT_TSGOLINT_ALLOCS
  return { ...resolveOxcCliInvocation('oxlint', 'oxlint', root), env: childEnv }
}

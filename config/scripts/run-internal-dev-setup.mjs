#!/usr/bin/env node
import { accessSync, constants, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

function isExecutable(filePath, access = accessSync) {
  try {
    access(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function spawnOptionalSetup(spawn, setupPath, worktreePath) {
  spawn(setupPath, [worktreePath], {
    stdio: 'inherit'
  })
}

export function runInternalDevSetup({
  env = process.env,
  cwd = process.cwd(),
  exists = existsSync,
  access = accessSync,
  spawn = spawnSync
} = {}) {
  const setupPath = env.QUIRKY_INTERNAL_DEV_SETUP?.trim()
  if (!setupPath || !exists(setupPath) || !isExecutable(setupPath, access)) {
    return 0
  }

  // Why: this hook is an optional local accelerator; failures should not block
  // creating a worktree or running the normal dependency install.
  spawnOptionalSetup(spawn, setupPath, env.QUIRKY_WORKTREE_PATH || cwd)

  return 0
}

if (process.argv[1] && resolve(import.meta.filename) === resolve(process.argv[1])) {
  process.exit(runInternalDevSetup())
}

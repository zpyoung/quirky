import { access } from 'node:fs/promises'
import { PrioritySemaphore } from '../shared/priority-semaphore'
import { isDefinitiveAbsence } from '../shared/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../shared/node-bounded-file-reader'
import { resolveRepoConfigPathAsync } from '../shared/repo-config-paths'
import { parseQuirkyYaml } from '../shared/quirky-yaml'
import { MAX_QUIRKY_YAML_BYTES } from '../shared/quirky-yaml-file-limit'
import type { QuirkyHooks } from '../shared/quirky-yaml-hook-types'
import { iterateLfScriptLines } from './setup-runner-script-text'

// Unknown keys suggest a newer config format; let the UI offer an update.
const RECOGNIZED_QUIRKY_YAML_KEYS = new Set([
  'scripts',
  'setupAgentStartupPolicy',
  'issueCommand',
  'defaultTabs',
  'environmentRecipes',
  'worktree',
  'checks'
])

/** True when `quirky.yaml` text has a top-level key this version of Quirky does not handle. */
export function hasUnrecognizedQuirkyYamlContent(content: string): boolean {
  for (const line of iterateLfScriptLines(content)) {
    // A bare key: is valid YAML when its block value follows on the next line.
    const match = line.match(/^([A-Za-z][A-Za-z0-9_-]*):(\s|$)/)
    if (match != null && !RECOGNIZED_QUIRKY_YAML_KEYS.has(match[1])) {
      return true
    }
  }
  return false
}

export type WorkspaceHookInspection = {
  status: 'ok'
  hasHooks: boolean
  hooks: QuirkyHooks | null
  mayNeedUpdate: boolean
}

// Settings checks several repos at once; keep libuv workers free for unrelated I/O.
const hookInspectionSlots = new PrioritySemaphore(2)

/** Reads a repo's quirky.yaml without blocking the main thread, at most two repos at a time. */
export async function inspectWorkspaceHooks(repoPath: string): Promise<WorkspaceHookInspection> {
  const release = await hookInspectionSlots.acquire(0)
  try {
    return await readWorkspaceHookConfig(repoPath)
  } finally {
    release()
  }
}

async function readWorkspaceHookConfig(repoPath: string): Promise<WorkspaceHookInspection> {
  const yamlPath = await resolveRepoConfigPathAsync(repoPath, 'yaml')
  if (!yamlPath) {
    return { status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false }
  }
  let content: string
  try {
    const { buffer } = await readNodeFileWithinLimit(yamlPath, MAX_QUIRKY_YAML_BYTES, {
      regularFileOnly: true
    })
    content = buffer.toString('utf-8')
  } catch (error) {
    const hasHooks =
      !isDefinitiveAbsence(error) &&
      (await access(yamlPath).then(
        () => true,
        () => false
      ))
    return { status: 'ok', hasHooks, hooks: null, mayNeedUpdate: false }
  }
  const hooks = parseQuirkyYaml(content)
  return {
    status: 'ok',
    hasHooks: true,
    hooks,
    mayNeedUpdate: !hooks && hasUnrecognizedQuirkyYamlContent(content)
  }
}

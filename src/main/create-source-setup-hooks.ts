import { waitForPromiseWithSignal } from '../shared/abort-signal-reason'
import type { Repo } from '../shared/repo-types'
import { isFolderRepo } from '../shared/repo-kind'
import { parseQuirkyYaml } from '../shared/quirky-yaml'
import { repoYamlConfigNames } from '../shared/repo-config-paths'
import { gitExecFileAsync } from './git/runner'
import { getDefaultBaseRefAsync } from './git/repo-default-base-ref'
import {
  hasLocalWorktreeBaseRef,
  resolveLocalWorktreeBaseRef,
  resolveWorktreeBaseCommitOid
} from './git/worktree-base-ref-probe'
import { resolveWorktreeCreateBase } from './worktree-create-base'

export async function readCreateSourceSetupHooks(repo: Repo, requestedBaseBranch?: string) {
  if (isFolderRepo(repo)) {
    return undefined
  }
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(), 8_000)
  const options = { signal: controller.signal }
  try {
    const base = await resolveWorktreeCreateBase({
      requestedBaseBranch,
      repoWorktreeBaseRef: repo.worktreeBaseRef,
      resolveDefaultBaseRef: () =>
        waitForPromiseWithSignal(getDefaultBaseRefAsync(repo.path), controller.signal),
      isBaseUsable: (candidate) => hasLocalWorktreeBaseRef(repo.path, candidate, options)
    })
    if (!base || controller.signal.aborted) {
      return undefined
    }
    const ref = await resolveLocalWorktreeBaseRef(repo.path, base, options)
    const commit = await resolveWorktreeBaseCommitOid(repo.path, ref, options)
    if (!commit || controller.signal.aborted) {
      return undefined
    }
    const { stdout: index } = await gitExecFileAsync(
      ['ls-tree', commit, '--', ...repoYamlConfigNames],
      { cwd: repo.path, signal: controller.signal }
    )
    for (const name of repoYamlConfigNames) {
      const row = index.split('\n').find((line) => line.endsWith(`\t${name}`))
      if (!row) {
        continue
      }
      // The checked-out reader follows symlinks; the Git blob would only show the target path.
      if (!row.startsWith('100')) {
        return undefined
      }
      const { stdout } = await gitExecFileAsync(['show', `${commit}:${name}`], {
        cwd: repo.path,
        signal: controller.signal,
        maxBuffer: 1024 * 1024
      })
      return { hasHooks: true, hooks: parseQuirkyYaml(stdout), mayNeedUpdate: false }
    }
    return { hasHooks: false, hooks: null, mayNeedUpdate: false }
  } catch {
    return undefined
  } finally {
    clearTimeout(deadline)
  }
}

import { readFile, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { relativePathInsideRoot } from '../../../shared/cross-platform-path'
import { resolveRepoConfigPathAsync } from '../../../shared/repo-config-paths'
import { matchesAnyGlob, policyInForce, type PolicyCheck } from './check-policy'

export async function readPolicyText(directory: string): Promise<string | null> {
  const path = await resolveRepoConfigPathAsync(directory, 'yaml')
  return path === null ? null : readFile(path, 'utf8')
}

/** The checks a change of any of these files needs. A check's own paths start at `directory`, which
 *  can be a folder inside the chat's workspace, so files are given in full or from there. */
export async function checksCovering(
  directory: string,
  startText: string | null,
  paths: readonly string[]
): Promise<PolicyCheck[]> {
  const { policy } = policyInForce(startText, await readPolicyText(directory))
  const root = await realpath(directory)
  const inside = paths.flatMap((path) => relativePathInsideRoot(root, resolve(root, path)) ?? [])
  return (policy?.checks ?? []).filter((check) =>
    inside.some((path) => matchesAnyGlob(path, check.paths))
  )
}

import { readFile } from 'node:fs/promises'
import { resolveRepoConfigPathAsync } from '../../../shared/repo-config-paths'
import { matchesAnyGlob, policyInForce, type PolicyCheck } from './check-policy'

export async function readPolicyText(directory: string): Promise<string | null> {
  const path = await resolveRepoConfigPathAsync(directory, 'yaml')
  return path === null ? null : readFile(path, 'utf8')
}

/** The checks a change of any of these files needs. */
export async function checksCovering(
  directory: string,
  startText: string | null,
  paths: readonly string[]
): Promise<PolicyCheck[]> {
  const { policy } = policyInForce(startText, await readPolicyText(directory))
  return (policy?.checks ?? []).filter((check) =>
    paths.some((path) => matchesAnyGlob(path, check.paths))
  )
}

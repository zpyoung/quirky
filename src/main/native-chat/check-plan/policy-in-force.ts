import { readFile } from 'node:fs/promises'
import { resolveRepoConfigPathAsync } from '../../../shared/repo-config-paths'
import type { StoredCheckPlan } from './check-plan-records'
import { matchesAnyGlob, readCheckPolicy, type PolicyCheck } from './check-policy'

export async function readPolicyText(directory: string): Promise<string | null> {
  const path = await resolveRepoConfigPathAsync(directory, 'yaml')
  return path === null ? null : readFile(path, 'utf8')
}

/** The list the chat started with stays in force, so an agent can't lower its own bar. */
export function policyInForce(stored: StoredCheckPlan | null, text: string | null) {
  const started = stored?.baseline.policyText ? readCheckPolicy(stored.baseline.policyText) : null
  const current = text === null ? null : readCheckPolicy(text)
  return {
    policy: started ?? current,
    current,
    changed: started?.digest !== current?.digest
  }
}

/** The checks a change of any of these files needs. */
export async function checksCovering(
  directory: string,
  stored: StoredCheckPlan | null,
  paths: readonly string[]
): Promise<PolicyCheck[]> {
  const { policy } = policyInForce(stored, await readPolicyText(directory))
  return (policy?.checks ?? []).filter((check) =>
    paths.some((path) => matchesAnyGlob(path, check.paths))
  )
}

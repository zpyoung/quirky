import { objectivePathMatchesTerritory } from '../../shared/fork-heimdall-objective/plan-schema'
import { isObjectiveMetadataPath, parseObjectiveDirtyPaths } from './content-identity'
import type { ObjectiveSnapshotBinding } from './execution-context'

export function objectiveDirtyPathsByTerritory(
  status: string,
  binding: ObjectiveSnapshotBinding
): { inside: string[]; outside: string[] } {
  const territory = binding.contract.writeTerritory
  const paths = [
    ...new Set(
      parseObjectiveDirtyPaths(status)
        .entries.map((entry) => entry.path)
        .filter((path) => !isObjectiveMetadataPath(path))
    )
  ]
  const inside: string[] = []
  const outside: string[] = []
  for (const path of paths) {
    const candidate = path
    ;(objectivePathMatchesTerritory(candidate, territory) ? inside : outside).push(path)
  }
  return { inside, outside }
}

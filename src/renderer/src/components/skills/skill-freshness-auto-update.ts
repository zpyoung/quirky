import {
  isQuirkySkillLockSource,
  SUPPORTED_GLOBAL_SKILL_TOPOLOGIES,
  skillPlacementParticipatesInGlobalFreshness,
  type SkillFreshnessInventory
} from '../../../../shared/skill-freshness'

/**
 * Names whose every outdated placement is a Quirky-installed copy of bytes Quirky shipped, so
 * the update overwrites no user edit. Each maps to a key for the observed outdated state, which
 * lets the caller try a name once per state and hand a failed one to the prompt.
 */
export function planSilentSkillUpdates(inventory: SkillFreshnessInventory): Map<string, string> {
  const eligible = new Set(inventory.eligibleUpdateNames)
  const placementsByName = new Map<string, SkillFreshnessInventory['installations']>()
  for (const installation of inventory.installations) {
    if (
      !eligible.has(installation.name) ||
      !skillPlacementParticipatesInGlobalFreshness(installation) ||
      !SUPPORTED_GLOBAL_SKILL_TOPOLOGIES.has(installation.topology)
    ) {
      continue
    }
    placementsByName.set(installation.name, [
      ...(placementsByName.get(installation.name) ?? []),
      installation
    ])
  }

  const plan = new Map<string, string>()
  for (const [name, placements] of placementsByName) {
    const outdated = placements.filter((placement) => placement.status === 'outdated')
    if (
      outdated.length > 0 &&
      outdated.every(
        (placement) =>
          placement.releasedCopy === true &&
          placement.physicalIdentity !== null &&
          isQuirkySkillLockSource(placement.lockSource)
      )
    ) {
      plan.set(
        name,
        outdated
          .map((placement) =>
            [placement.physicalIdentity, name, placement.currentPackageDigest].join('\0')
          )
          .sort((left, right) => left.localeCompare(right, 'en'))
          .join('\n')
      )
    }
  }
  return plan
}

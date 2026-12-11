import { createHash } from 'node:crypto'
import {
  isQuirkySkillLockSource,
  skillPlacementParticipatesInGlobalFreshness,
  type GuardedSkillUpdateOffer,
  type SkillFreshnessInstallation
} from '../../shared/skill-freshness'

export function guardedSkillUpdateOffers(
  installations: readonly SkillFreshnessInstallation[],
  eligibleUpdateNames: readonly string[]
): GuardedSkillUpdateOffer[] {
  const eligible = new Set(eligibleUpdateNames)
  const byName = new Map<string, SkillFreshnessInstallation[]>()
  for (const row of installations) {
    if (eligible.has(row.name) && skillPlacementParticipatesInGlobalFreshness(row)) {
      const copies = byName.get(row.name)
      if (copies) {
        copies.push(row)
      } else {
        byName.set(row.name, [row])
      }
    }
  }
  const offers: GuardedSkillUpdateOffer[] = []
  for (const [name, copies] of byName) {
    const canonical = copies.find(({ topology }) => topology === 'canonical-copy')
    if (
      !canonical ||
      !canonical.guardedFileSha256 ||
      !canonical.physicalIdentity ||
      !canonical.resolvedPath ||
      canonical.status !== 'outdated' ||
      copies.some(
        (row) =>
          row.physicalIdentity !== canonical.physicalIdentity ||
          row.resolvedPath !== canonical.resolvedPath ||
          !isQuirkySkillLockSource(row.lockSource) ||
          (row.topology !== 'canonical-copy' && row.topology !== 'provider-alias')
      )
    ) {
      continue
    }
    offers.push({
      name,
      state: createHash('sha256')
        .update(
          JSON.stringify([
            name,
            canonical.physicalIdentity,
            canonical.resolvedPath,
            canonical.guardedFileSha256,
            canonical.currentPackageDigest
          ])
        )
        .digest('hex')
    })
  }
  return offers
}

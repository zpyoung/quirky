import type {
  GuardedSkillUpdateOffer,
  GuardedSkillUpdateResult,
  SkillFreshnessInventory,
  SkillUpdateRun,
  SkillUpdateStartOptions,
  SkillUpdateStartResult
} from '../../shared/skill-freshness'

export type SkillsApi = {
  freshnessInventory: () => Promise<SkillFreshnessInventory>
  applyGuardedUpdates?: (
    offers: readonly GuardedSkillUpdateOffer[]
  ) => Promise<GuardedSkillUpdateResult[]>
  startUpdateRun: (
    names: string[],
    options?: SkillUpdateStartOptions
  ) => Promise<SkillUpdateStartResult>
  cancelUpdateRun: () => Promise<void>
  acknowledgeUpdateRun: () => Promise<void>
  getUpdateRun: () => Promise<SkillUpdateRun>
  /** Whether the host serving `skills.previewDelete`/`skills.delete` supports them. Always
   *  true on desktop; on web the "local" host is a remote server that updates
   *  independently and may predate the capability. */
  deleteSupported: () => Promise<boolean>
  onUpdateRun: (callback: (run: SkillUpdateRun) => void) => () => void
}

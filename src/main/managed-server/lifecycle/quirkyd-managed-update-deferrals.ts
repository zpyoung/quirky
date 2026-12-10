/** The last update each managed server deferred in this session, so status can report it. */
import type { QuirkydManagedDeferral } from '../../../shared/quirkyd-managed-runtime'
import type { QuirkydActivationRecord } from '../activation/quirkyd-activation-record'

type RecordedDeferral = QuirkydManagedDeferral & { deferredAt: string }

/** Which activation a host is on: a version alone repeats when a host moves away and back. */
export type QuirkydIncumbent = Pick<QuirkydActivationRecord, 'active' | 'activatedAt'>

type StoredDeferral = RecordedDeferral & {
  /** The host's activation when the deferral was recorded. */
  incumbentAtDeferral: QuirkydIncumbent
}

const deferrals = new Map<string, StoredDeferral>()

export function recordManagedQuirkydUpdateDeferral(
  environmentId: string,
  deferral: QuirkydManagedDeferral,
  incumbent: QuirkydIncumbent,
  now = new Date()
): void {
  deferrals.set(environmentId, {
    ...deferral,
    deferredAt: now.toISOString(),
    incumbentAtDeferral: { active: incumbent.active, activatedAt: incumbent.activatedAt }
  })
}

export function clearManagedQuirkydUpdateDeferral(environmentId: string): void {
  deferrals.delete(environmentId)
}

/**
 * The deferral, unless the host's activation moved since it was recorded (builds of one release
 * differ only by an unorderable content hash) or the host already runs its candidate.
 */
export function currentManagedQuirkydUpdateDeferral(
  environmentId: string,
  incumbent: QuirkydIncumbent
): RecordedDeferral | null {
  const stored = deferrals.get(environmentId)
  if (!stored) {
    return null
  }
  const { incumbentAtDeferral, ...deferral } = stored
  if (
    incumbent.active === deferral.candidateVersion ||
    incumbentAtDeferral.active !== incumbent.active ||
    incumbentAtDeferral.activatedAt !== incumbent.activatedAt
  ) {
    clearManagedQuirkydUpdateDeferral(environmentId)
    return null
  }
  return deferral
}

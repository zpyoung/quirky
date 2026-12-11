import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { GuardedSkillUpdateOffer } from '../../../../shared/skill-freshness'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import { notifyInstalledAgentSkillsChanged } from '@/hooks/useInstalledAgentSkills'
import { translate } from '@/i18n/i18n'

const NO_OFFERS: readonly GuardedSkillUpdateOffer[] = []

export function useGuardedBundledSkillUpdates(
  offers: readonly GuardedSkillUpdateOffer[] | undefined
): ReadonlySet<string> {
  const apply = window.api?.skills?.applyGuardedUpdates
  const available = apply ? (offers ?? NO_OFFERS) : NO_OFFERS
  const [progress, setProgress] = useState<{
    attempted: ReadonlyMap<string, string>
    active: readonly GuardedSkillUpdateOffer[]
  }>({ attempted: new Map(), active: NO_OFFERS })
  const inFlight = useRef(false)

  useEffect(() => {
    if (!apply || inFlight.current || progress.active.length > 0) {
      return
    }
    const active = available.filter(({ name, state }) => progress.attempted.get(name) !== state)
    if (active.length === 0) {
      return
    }
    inFlight.current = true
    const attempted = new Map(progress.attempted)
    for (const { name, state } of active) {
      attempted.set(name, state)
    }
    setProgress({ attempted, active })
    void apply(active)
      .then((results) => {
        if (results.some(({ status }) => status === 'updated' || status === 'changed')) {
          notifyInstalledAgentSkillsChanged()
        }
        for (const { name, status, recoveryDirectory } of results) {
          if (status !== 'updated' && recoveryDirectory) {
            toast.warning(
              translate(
                'components.skills.guardedUpdate.retained',
                'Quirky kept an earlier copy of {{name}}',
                { name }
              ),
              {
                action: {
                  label: translate('components.skills.guardedUpdate.show', 'Show saved copy'),
                  onClick: () =>
                    void window.api.shell.openPath(recoveryDirectory, LOCAL_EXECUTION_HOST_ID)
                }
              }
            )
          }
        }
      })
      .catch(() => {
        // Unconfirmed guarded writes are never retried; the normal review prompt handles the skill.
      })
      .finally(() => {
        inFlight.current = false
        setProgress({ attempted, active: NO_OFFERS })
      })
  }, [apply, available, progress])

  return useMemo(
    () =>
      new Set([
        ...progress.active.map(({ name }) => name),
        ...available
          .filter(({ name, state }) => progress.attempted.get(name) !== state)
          .map(({ name }) => name)
      ]),
    [available, progress]
  )
}

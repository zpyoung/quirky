import { useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'

/**
 * Switches the workstream's liaison on through its owning host. Turn on and Restart are the same
 * call, since a stopped liaison relaunches when it is enabled; only the failure toast differs.
 */
export function useLiaisonEnable(
  workstreamId: string,
  failure: 'turn-on' | 'restart'
): { pending: boolean; enable: () => void } {
  const [pending, setPending] = useState(false)
  const runWorkstreamMutation = useAppStore((state) => state.runWorkstreamMutation)

  const enable = (): void => {
    setPending(true)
    runWorkstreamMutation(workstreamId, 'setLiaisonEnabled', { id: workstreamId, enabled: true })
      .catch((error: unknown) =>
        toast.error(
          failure === 'restart'
            ? translate(
                'components.fork-workstreams.dashboard.restartFailed',
                'Could not restart the liaison'
              )
            : translate(
                'components.fork-workstreams.dashboard.turnOnFailed',
                'Could not turn on the liaison'
              ),
          { description: error instanceof Error ? error.message : undefined }
        )
      )
      .finally(() => setPending(false))
  }
  return { pending, enable }
}

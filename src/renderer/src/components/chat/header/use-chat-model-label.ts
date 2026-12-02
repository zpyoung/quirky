import { useCallback, useSyncExternalStore } from 'react'
import type { SessionOptionsSurface } from '../../../../../shared/native-chat-session-options'
import { modelAndEffortLabels } from '../composer/settings-options'

/** The model and effort the session reports, as one line; null until it has reported either. */
export function useChatModelLabel(surface: SessionOptionsSurface): string | null {
  const subscribe = useCallback(
    (onChange: () => void) => surface.subscribe(() => onChange()),
    [surface]
  )
  return useSyncExternalStore(subscribe, () => {
    const labels = modelAndEffortLabels(surface.getSnapshot())
    return labels.length > 0 ? labels.join(' · ') : null
  })
}

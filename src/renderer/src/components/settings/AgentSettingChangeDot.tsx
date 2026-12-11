import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { PublicSettingKey } from '../../../../shared/rpc-contract/client-settings-params'
import { translate } from '@/i18n/i18n'
import {
  getUnreadAgentSettingChange,
  readAgentSettingChange,
  subscribeAgentActivity
} from '@/lib/agent-activity-trail-store'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

export function AgentSettingChangeDot({ setting }: { setting: PublicSettingKey }) {
  const read = () => getUnreadAgentSettingChange(setting)
  const change = useSyncExternalStore(subscribeAgentActivity, read, read)
  const dot = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const node = dot.current
    if (!change || !node) {
      return
    }
    const acknowledge = () => readAgentSettingChange(setting, change)
    const row = node.closest('[data-settings-row]')
    let seen = false
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.intersectionRatio === 1 && document.visibilityState === 'visible') {
            seen = true
          } else if (seen && !entry.isIntersecting) {
            acknowledge()
          }
        }
      },
      { threshold: 1 }
    )
    observer.observe(node)
    row?.addEventListener('focusin', acknowledge)
    return () => {
      observer.disconnect()
      row?.removeEventListener('focusin', acknowledge)
      // Keep the dot while the row is being read, but don't show it again on return.
      if (seen) {
        acknowledge()
      }
    }
  }, [change, setting])

  if (!change) {
    return null
  }
  const label = translate('settings.agentChanged', 'Changed by {{caller}}', {
    caller: change.caller.label
  })
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          ref={dot}
          role="img"
          aria-label={label}
          data-agent-changed-setting={setting}
          className="inline-block size-2 shrink-0 rounded-full bg-primary"
        />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

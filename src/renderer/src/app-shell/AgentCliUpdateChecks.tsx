import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { followAgentCliUpdateHosts } from '@/runtime/agent-cli-update-state'

// Leave the initial shell and agent probes time to settle before starting version processes.
const STARTUP_DELAY_MS = 15_000

export function AgentCliUpdateChecks(): null {
  const settingsLoaded = useAppStore((state) => state.settings !== null)
  useEffect(() => {
    if (!settingsLoaded) {
      return
    }
    let dispose: (() => void) | undefined
    const timer = window.setTimeout(() => {
      dispose = followAgentCliUpdateHosts()
    }, STARTUP_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      dispose?.()
    }
  }, [settingsLoaded])
  return null
}

import { Suspense, useState, useSyncExternalStore } from 'react'
import { lazyWithRetry } from '@/lib/lazy-with-retry'
import {
  getSkillFreshnessUpdateDialogRequest,
  subscribeSkillFreshnessUpdateDialog
} from './skill-freshness-update-dialog'

const SkillFreshnessUpdateDialog = lazyWithRetry(() =>
  import('./SkillFreshnessUpdateDialog').then((module) => ({
    default: module.SkillFreshnessUpdateDialog
  }))
)

export function SkillFreshnessUpdateDialogHost(): React.JSX.Element | null {
  const open = useSyncExternalStore(
    subscribeSkillFreshnessUpdateDialog,
    getSkillFreshnessUpdateDialogRequest,
    getSkillFreshnessUpdateDialogRequest
  )
  const [hasOpened, setHasOpened] = useState(open)
  if (open && !hasOpened) {
    setHasOpened(true)
  }
  return open || hasOpened ? (
    <Suspense fallback={null}>
      <SkillFreshnessUpdateDialog />
    </Suspense>
  ) : null
}

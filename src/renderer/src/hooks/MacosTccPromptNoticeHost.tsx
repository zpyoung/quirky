import { Suspense } from 'react'
import { lazyWithRetry } from '@/lib/lazy-with-retry'
import { useMacFolderAccessFixStore } from '@/store/mac-folder-access-fix'
import { useMacosTccPromptNotice } from './useMacosTccPromptNotice'
import { useMacTccAttributionSeveredNotice } from './useMacTccAttributionSeveredNotice'

const MacFolderAccessFixDialog = lazyWithRetry(() =>
  import('@/components/shared/MacFolderAccessFixDialog').then((module) => ({
    default: module.MacFolderAccessFixDialog
  }))
)

export function MacosTccPromptNoticeHost(): React.JSX.Element | null {
  useMacosTccPromptNotice()
  // Why: severed daemon attribution only showed in Settings (#13594); toast the remedy at launch/focus.
  useMacTccAttributionSeveredNotice()
  const openScope = useMacFolderAccessFixStore((state) => state.openScope)
  return openScope ? (
    <Suspense fallback={null}>
      <MacFolderAccessFixDialog />
    </Suspense>
  ) : null
}

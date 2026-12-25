import { lazy, Suspense } from 'react'
import type { MobileHostTool, MobileHostToolPanel } from './bridge/bridge-host-tool-verb'

const Sheet = lazy(() =>
  import('./MobileHostToolSheet').then(({ MobileHostToolSheet }) => ({
    default: MobileHostToolSheet
  }))
)

export function LazyMobileHostToolSheet(props: {
  hostId: string
  tool: MobileHostTool
  panel?: MobileHostToolPanel | undefined
  dismiss: () => void
}) {
  return (
    <Suspense fallback={null}>
      <Sheet {...props} />
    </Suspense>
  )
}

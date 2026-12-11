import { lazy, Suspense } from 'react'
import type { MobileHostTool } from './bridge/bridge-native-verbs'

const Sheet = lazy(() =>
  import('./MobileHostToolSheet').then(({ MobileHostToolSheet }) => ({
    default: MobileHostToolSheet
  }))
)

export function LazyMobileHostToolSheet(props: {
  hostId: string
  tool: MobileHostTool
  dismiss: () => void
}) {
  return (
    <Suspense fallback={null}>
      <Sheet {...props} />
    </Suspense>
  )
}

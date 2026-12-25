import { lazy, Suspense, type ComponentProps } from 'react'

const Page = lazy(() =>
  import('./MobileLiveRunsPage').then(({ MobileLiveRunsPage }) => ({ default: MobileLiveRunsPage }))
)

export function LazyMobileLiveRunsPage(props: ComponentProps<typeof Page>) {
  return (
    <Suspense fallback={null}>
      <Page {...props} />
    </Suspense>
  )
}

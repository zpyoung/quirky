import { lazy, Suspense, type ComponentProps } from 'react'

const Page = lazy(() =>
  import('./MobileSavedViewsPage').then(({ MobileSavedViewsPage }) => ({
    default: MobileSavedViewsPage
  }))
)

export function LazyMobileSavedViewsPage(props: ComponentProps<typeof Page>) {
  return (
    <Suspense fallback={null}>
      <Page {...props} />
    </Suspense>
  )
}

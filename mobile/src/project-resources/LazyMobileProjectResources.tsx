import { lazy, Suspense } from 'react'
import type { ProjectResourcesProps } from './MobileProjectResources'

const Section = lazy(() =>
  import('./MobileProjectResources').then(({ MobileProjectResources }) => ({
    default: MobileProjectResources
  }))
)

/** The existing items of the workspace show without waiting for this. */
export const LazyMobileProjectResources = (props: ProjectResourcesProps) => (
  <Suspense fallback={null}>
    <Section {...props} />
  </Suspense>
)

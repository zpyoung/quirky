import type { ExpectedTeardownScope } from './process-gone-classification'

export function resolveExpectedTeardownScope({
  isQuitting,
  isQuittingForUpdate,
  isExpectedRendererReload
}: {
  isQuitting: boolean
  isQuittingForUpdate: boolean
  isExpectedRendererReload: boolean
}): ExpectedTeardownScope {
  if (isQuitting || isQuittingForUpdate) {
    return 'app-shutdown'
  }
  return isExpectedRendererReload ? 'renderer-reload' : 'none'
}

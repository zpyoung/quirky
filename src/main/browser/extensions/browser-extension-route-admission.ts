import { isBrowserRoutePartition } from '../browser-route-identity'

type RouteBinding = {
  profileId: string
  admitted: () => boolean
  release?: () => void
}

const routes = new Map<string, RouteBinding>()

export function browserExtensionRouteBinding(partition: string): RouteBinding | undefined {
  return routes.get(partition)
}

export function bindBrowserExtensionRoutePartition(
  partition: string,
  profileId: string,
  admitted: () => boolean
): void {
  if (!isBrowserRoutePartition(partition)) {
    return
  }
  const previous = routes.get(partition)
  const release = previous?.profileId === profileId ? previous.release : undefined
  routes.set(partition, { profileId, admitted, release })
  if (previous && previous.profileId !== profileId) {
    previous.release?.()
  }
}

export function unbindBrowserExtensionRoutePartition(partition: string): void {
  const route = routes.get(partition)
  routes.delete(partition)
  route?.release?.()
}

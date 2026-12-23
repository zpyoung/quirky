import type { PreloadApi } from '../../../../preload/api-types'
import { noopUnsubscribe } from './web-storage'

export function createWebWorkspacePortsApi(): Partial<PreloadApi> {
  return {
    workspacePorts: {
      onAdvertisedUrlChanged: () => noopUnsubscribe
    }
  }
}

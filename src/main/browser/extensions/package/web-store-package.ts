import { materializeVerifiedExtension, type WebStoreExtensionMetadata } from './extension-manifest'
import { downloadWebStoreCrx } from './web-store-download'

/** Prepares the signed package in a caller-owned, empty private staging directory. */
export async function prepareWebStoreExtension(
  id: string,
  destination: string,
  signal?: AbortSignal
): Promise<WebStoreExtensionMetadata> {
  const verified = await downloadWebStoreCrx(id, signal)
  return materializeVerifiedExtension(verified, destination, signal)
}

export { summarizeManifestPermissions } from './extension-manifest'
export type { WebStoreExtensionMetadata } from './extension-manifest'

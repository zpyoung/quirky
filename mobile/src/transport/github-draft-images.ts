import {
  GITHUB_DRAFT_IMAGES_RUNTIME_CAPABILITY,
  GITHUB_DRAFT_IMAGES_UPDATE_REQUIRED,
  mightContainGitHubDraftImages
} from '../../../src/shared/github/draft-images'
import { hostStatusProbe, readProbedHostCapabilities } from './host-status-probe-operations'
import type { RpcOperationSender } from './rpc-operation-sender'

export async function assertGitHubDraftImagesSupported(
  client: RpcOperationSender,
  body: string | undefined
): Promise<void> {
  if (!mightContainGitHubDraftImages(body)) {
    return
  }
  const status = await hostStatusProbe.request(client, undefined)
  if (!readProbedHostCapabilities(status)?.includes(GITHUB_DRAFT_IMAGES_RUNTIME_CAPABILITY)) {
    throw new Error(GITHUB_DRAFT_IMAGES_UPDATE_REQUIRED)
  }
}

import {
  GITHUB_DRAFT_IMAGES_RUNTIME_CAPABILITY,
  GITHUB_DRAFT_IMAGES_UPDATE_REQUIRED,
  mightContainGitHubDraftImages
} from '../../../shared/github/draft-images'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { assertRuntimeEnvironmentCapability } from './runtime-rpc-client'

export async function assertGitHubDraftImagePublishSupported(
  target: RuntimeClientTarget,
  body: string | undefined
): Promise<void> {
  if (target.kind === 'environment' && mightContainGitHubDraftImages(body)) {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      GITHUB_DRAFT_IMAGES_RUNTIME_CAPABILITY,
      GITHUB_DRAFT_IMAGES_UPDATE_REQUIRED
    )
  }
}

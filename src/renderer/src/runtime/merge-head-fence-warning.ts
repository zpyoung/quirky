import { MERGE_EXPECTED_HEAD_RUNTIME_CAPABILITY } from '../../../shared/source-control-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'

/** Text for the merge confirmation when the connected host can't verify the reviewed head; null otherwise. */
export async function mergeHeadFenceWarning(target: RuntimeClientTarget): Promise<string | null> {
  if (target.kind !== 'environment') {
    return null
  }
  let supported = true
  try {
    supported = await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      MERGE_EXPECTED_HEAD_RUNTIME_CAPABILITY
    )
  } catch {
    // an unreachable host fails the merge itself; don't warn about a probe failure
  }
  return supported
    ? null
    : translate(
        'auto.runtime.mergeHeadFenceWarning.unsupported',
        "This server can't confirm the PR head hasn't changed since you loaded it."
      )
}

export function withMergeHeadFenceWarning(description: string, warning: string | null): string {
  return warning ? `${description} ${warning}` : description
}

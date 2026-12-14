import { translate } from '@/i18n/i18n'
import type { MercuryRolloutStage } from '../../../../shared/mercury-migration'
import type { MercuryEngine } from '../../../../shared/mercury-profiles'

/** The engine menu in the order and words the rollout stage gives: at preview Claude first and
 *  Mercury marked preview; once an approval makes Mercury the default, Mercury first and
 *  recommended. Claude stays a choice at every stage. */
export function mercuryEngineOptions(
  stage: MercuryRolloutStage | undefined
): { value: MercuryEngine; label: string }[] {
  const claude = { value: 'claude' as const, label: 'Claude' }
  if (stage === 'default') {
    return [
      {
        value: 'mercury',
        label: translate('components.mercury-profile.mercuryRecommended', 'Mercury (recommended)')
      },
      claude
    ]
  }
  return [
    claude,
    {
      value: 'mercury',
      label: translate('components.mercury-profile.mercury', 'Mercury (preview)')
    }
  ]
}

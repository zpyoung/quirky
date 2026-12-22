import { getUpdateInstallBlockGuidance } from './update-install-block-guidance'
import type { UpdateStatus } from '../../../../../shared/update-status-types'
import type { UpdateErrorCardModel } from '../../UpdateErrorCardContent'
import { getReleaseNotesUrlForVersion } from '../../../../../shared/release-channel'
import { translate } from '@/i18n/i18n'
import { isHttp2ProtocolError } from './update-card-visibility'

export function buildUpdateCardErrorModel({
  status,
  isLocalBuild,
  cachedVersion,
  installError,
  compatibilityRelaunching,
  compatibilitySetupError,
  onChooseLocalBuild,
  onEnableHttp1Compatibility,
  onRetryDownload,
  onRecheck,
  onInstallRetry
}: {
  status: UpdateStatus
  isLocalBuild: boolean
  cachedVersion: string | null
  installError: string | null
  compatibilityRelaunching: boolean
  compatibilitySetupError: string | null
  onChooseLocalBuild: () => void
  onEnableHttp1Compatibility: () => void
  onRetryDownload: () => void
  onRecheck: () => void
  onInstallRetry: () => void
}): UpdateErrorCardModel | null {
  if (status.state !== 'error') {
    return installError
      ? {
          title: translate('auto.components.UpdateCard.4cf109845a', 'Update Error'),
          summary: 'Could not restart to install the update.',
          detail: installError,
          releaseUrl: getReleaseNotesUrlForVersion(cachedVersion),
          primaryAction: {
            label: translate('auto.components.UpdateCard.2c2d3e03ca', 'Try Again'),
            onClick: onInstallRetry
          }
        }
      : null
  }
  if (status.installBlock && status.retryAction === 'install' && status.retryable !== false) {
    return {
      variant: 'waiting',
      ...getUpdateInstallBlockGuidance(status.installBlock),
      blockers: status.installBlock.instances,
      detail: status.message,
      deferLabel: translate('updates.installBlock.later', 'Later'),
      footnote: {
        text: translate(
          'updates.installBlock.retainedDownload',
          'Quirky stays open. No need to download again.'
        )
      },
      primaryAction: {
        label: translate('updates.installBlock.retryInstallation', 'Retry installation'),
        onClick: onInstallRetry
      }
    }
  }
  if (status.retryAction === 'install' && status.retryable !== false) {
    return {
      title: translate('auto.components.UpdateCard.4cf109845a', 'Update Error'),
      summary: status.message,
      detail: status.message,
      releaseUrl: getReleaseNotesUrlForVersion(cachedVersion),
      primaryAction: {
        label: translate('auto.components.UpdateCard.2c2d3e03ca', 'Try Again'),
        onClick: onInstallRetry
      }
    }
  }
  if (isLocalBuild) {
    return {
      title: cachedVersion
        ? translate('auto.components.UpdateCard.8cf17b10af', 'Local Build Error')
        : translate('auto.components.UpdateCard.a4650b0dc4', 'Could Not Use Local Build'),
      summary: cachedVersion
        ? translate(
            'auto.components.UpdateCard.b1e390250d',
            'Could not complete the local build switch.'
          )
        : translate(
            'auto.components.UpdateCard.d29740d175',
            'The selected build could not be used.'
          ),
      detail: status.message,
      primaryAction: {
        label: translate('auto.components.UpdateCard.37d45c9ec1', 'Choose Another Build'),
        onClick: onChooseLocalBuild
      }
    }
  }
  if (isHttp2ProtocolError(status.message)) {
    return {
      variant: 'http1Compatibility',
      title: translate('auto.components.UpdateCard.1339b82cee', 'HTTP/2 Download Blocked'),
      summary: 'Quirky can retry through HTTP/1.1 compatibility mode.',
      explainer: translate(
        'auto.components.UpdateCard.90559b14e3',
        'This turns on a process-wide Electron networking switch after restart. Use it for corporate VPNs or proxies that reject HTTP/2 update downloads.'
      ),
      detail: compatibilitySetupError ?? status.message,
      releaseUrl: getReleaseNotesUrlForVersion(cachedVersion),
      primaryAction: {
        label: translate('auto.components.UpdateCard.933c6fdf5b', 'Enable & Restart'),
        pendingLabel: 'Restarting...',
        isPending: compatibilityRelaunching,
        onClick: onEnableHttp1Compatibility
      }
    }
  }
  return {
    title: cachedVersion ? 'Update Error' : 'Update Check Failed',
    summary:
      cachedVersion && status.retryable === false
        ? status.message
        : cachedVersion
          ? 'Could not complete the update.'
          : 'Could not check for updates.',
    detail: status.message,
    releaseUrl: getReleaseNotesUrlForVersion(cachedVersion),
    primaryAction:
      cachedVersion && status.retryable !== false
        ? {
            label: translate('auto.components.UpdateCard.48565a32bc', 'Retry Download'),
            onClick: onRetryDownload
          }
        : !cachedVersion
          ? {
              label: translate('auto.components.UpdateCard.6b0085010d', 'Re-check'),
              onClick: onRecheck
            }
          : undefined
  }
}

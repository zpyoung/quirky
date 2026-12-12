import { useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { LEGACY_GIT_DIFF_RUNTIME_CAPABILITY } from '../../../../shared/source-control-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { GitDiffLegacyEncoding } from '../../../../shared/git-diff-legacy-encoding'
import type { HostOwnedSettingsModel } from './use-host-owned-settings'
import { HostOwnedSettingsNotice } from './HostOwnedSettingsNotice'
import { SearchableSetting } from './SearchableSetting'
import { SettingsRow, SettingsSegmentedControl } from './SettingsFormControls'
import { gitDiffLegacyEncodingSearchEntry } from './git-search'

export function GitDiffLegacyEncodingSetting({
  host,
  target,
  hostName
}: {
  host: HostOwnedSettingsModel
  target: RuntimeClientTarget
  hostName: string | null
}) {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const [support, setSupport] = useState<{ environmentId: string; supported: boolean } | null>(null)
  useEffect(() => {
    if (!environmentId) {
      return
    }
    let current = true
    void runtimeEnvironmentSupportsCapability(
      environmentId,
      LEGACY_GIT_DIFF_RUNTIME_CAPABILITY
    ).then(
      (supported) => {
        if (current) {
          setSupport({ environmentId, supported })
        }
      },
      () => {
        if (current) {
          setSupport({ environmentId, supported: false })
        }
      }
    )
    return () => {
      current = false
    }
  }, [environmentId])
  const entry = gitDiffLegacyEncodingSearchEntry()
  const state =
    environmentId && host.settings.state === 'ready'
      ? support?.environmentId !== environmentId
        ? 'loading'
        : support.supported
          ? 'ready'
          : 'unsupported'
      : host.settings.state
  const options: readonly { value: GitDiffLegacyEncoding; label: string }[] = [
    { value: 'off', label: translate('sourceControl.diff.legacyEncoding.off', 'Off') },
    { value: 'gbk', label: translate('sourceControl.diff.legacyEncoding.gbk', 'GBK') },
    { value: 'big5', label: translate('sourceControl.diff.legacyEncoding.big5', 'Big5') },
    {
      value: 'shift_jis',
      label: translate('sourceControl.diff.legacyEncoding.shiftJis', 'Shift JIS')
    }
  ]
  return (
    <SearchableSetting {...entry}>
      <SettingsRow
        label={entry.title}
        description={entry.description}
        control={
          state === 'ready' && host.settings.state === 'ready' ? (
            <SettingsSegmentedControl
              ariaLabel={entry.title}
              value={host.settings.values.gitDiffLegacyEncoding}
              options={options}
              onChange={(gitDiffLegacyEncoding) => void host.update({ gitDiffLegacyEncoding })}
            />
          ) : null
        }
      />
      <HostOwnedSettingsNotice state={state} hostName={hostName} />
    </SearchableSetting>
  )
}

import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { CodexHistoryDiskUsage as HistoryUsage } from '../../../../shared/codex-history-disk-usage'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { formatBytes } from '../status-bar/workspace-space-format'

export function CodexHistoryDiskUsage({
  target
}: {
  target: RuntimeClientTarget
}): React.JSX.Element | null {
  const t = useTranslate()
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const [usage, setUsage] = useState<HistoryUsage | null>(null)
  useEffect(() => {
    let current = true
    void callRuntimeRpc<HistoryUsage>(
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
      'accounts.codexHistoryDiskUsage',
      undefined,
      { timeoutMs: 15_000 }
    ).then(
      (result) => {
        if (current) {
          setUsage(result)
        }
      },
      () => {
        if (current) {
          setUsage(null)
        }
      }
    )
    return () => {
      current = false
    }
  }, [environmentId])
  if (!usage || (!usage.complete && usage.bytes === 0)) {
    return null
  }
  const size = formatBytes(usage.bytes)
  return (
    <p className="text-xs text-muted-foreground" role="status">
      {usage.complete
        ? t('auto.components.settings.CodexHistoryDiskUsage.size', 'Codex history: {{size}}', {
            size
          })
        : t(
            'auto.components.settings.CodexHistoryDiskUsage.lowerBound',
            'Codex history: at least {{size}}',
            { size }
          )}
    </p>
  )
}

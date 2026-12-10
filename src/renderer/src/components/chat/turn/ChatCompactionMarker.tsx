import { translate } from '@/i18n/i18n'
import {
  describeCompactionTokens,
  type AgentSessionCompactionTokens
} from '../../../../../shared/agent-session-compaction'

export function ChatCompactionMarker({
  compaction
}: {
  compaction?: AgentSessionCompactionTokens
}): React.JSX.Element {
  const label = translate('components.native-chat.notices.compaction', 'Context compacted')
  const size = describeCompactionTokens(compaction)
  const detail =
    size?.kind === 'change'
      ? translate(
          'components.native-chat.notices.compactionChange',
          '{{before}} → {{after}} tokens',
          { before: size.before, after: size.after }
        )
      : size?.kind === 'before'
        ? translate(
            'components.native-chat.notices.compactionBefore',
            'Before: {{countText}} tokens',
            { countText: size.count }
          )
        : size?.kind === 'after'
          ? translate(
              'components.native-chat.notices.compactionAfter',
              'After: {{countText}} tokens',
              { countText: size.count }
            )
          : null
  return (
    <div
      role="separator"
      aria-label={detail ? `${label}, ${detail}` : label}
      className="flex min-w-0 items-center gap-2 py-1 text-xs text-chat-foreground-faint"
    >
      <span className="h-px flex-1 bg-border" />
      <span className="min-w-0 text-center">
        {label}
        {detail && ` · ${detail}`}
      </span>
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}

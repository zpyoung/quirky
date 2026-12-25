import { useContext, useMemo } from 'react'
import type { BehaviorReviewAsk } from '../../../src/shared/behavior-review/follow-behavior-review'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileBehaviorSummary } from './MobileBehaviorSummary'
import { useMobileNativeChatDisclosure } from './mobile-native-chat-disclosure-store'
import { MobileNativeChatItemSourceContext } from './mobile-native-chat-item-read'
import { readMobileTurnBehavior } from './mobile-native-chat-turn-behavior-read'
import type { MobileTurnChanges } from './mobile-native-chat-turn-changes'

/** What a turn's changes do to the code's behavior. Nothing is drawn against an older host. */
export function MobileNativeChatTurnBehavior({
  changes: { turnId, fromTree, toTree },
  disclosureKey,
  fontScale
}: {
  changes: MobileTurnChanges
  disclosureKey: string
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const source = useContext(MobileNativeChatItemSourceContext)
  const [open, setOpen] = useMobileNativeChatDisclosure(disclosureKey, false)
  const client = source?.turnBehavior ? source.client : null
  const sessionId = source?.sessionId
  const read = useMemo(() => {
    if (!client || sessionId === undefined) {
      return null
    }
    const pair = fromTree && toTree ? { fromTree, toTree } : null
    return (ask: BehaviorReviewAsk) =>
      readMobileTurnBehavior({ client, sessionId }, { turnId, pair }, ask)
  }, [client, fromTree, sessionId, toTree, turnId])
  return (
    <MobileBehaviorSummary
      of={JSON.stringify([sessionId, turnId, fromTree, toTree])}
      read={read}
      open={open}
      setOpen={setOpen}
      fontScale={fontScale}
      unavailable={t(
        'session.turnBehavior.unavailable',
        "Behavioral changes can't be shown for this turn."
      )}
    />
  )
}

import { useContext, useMemo, useState } from 'react'
import { ScrollView } from 'react-native'
import type { BehaviorReviewAsk } from '../../../src/shared/behavior-review/follow-behavior-review'
import { REVIEW_BEHAVIOR_RUNTIME_CAPABILITY } from '../../../src/shared/source-control-runtime-capabilities'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileBehaviorSummary } from '../session/MobileBehaviorSummary'
import { MobileSystemExplorerLink } from '../session/MobileSystemExplorerLink'
import type { ReviewScreenState } from '../session/mobile-diff-review-screen-model'
import {
  mobileReviewedVersions,
  readMobileReviewBehavior
} from '../session/mobile-review-behavior-read'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { WorkspaceServerContext } from '../transport/workspace-server-context'

/** How the branch or commit under review behaves differently. */
export function MobileDiffReviewBehavior({
  hostId,
  client,
  hostCapabilities,
  worktreeId,
  screenState
}: {
  hostId: string
  client: RpcClient | null
  hostCapabilities: readonly string[]
  worktreeId: string
  screenState: ReviewScreenState
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  // Each load of the review is a new object, so a reload or a reconnect asks about its versions again.
  const reviewed = useMemo(
    () => mobileReviewedVersions(screenState, worktreeId),
    [screenState, worktreeId]
  )
  const relay = useContext(WorkspaceServerContext)
  // A relaying desktop refuses a phone any call its own build does not know.
  const relayed =
    relay === undefined ||
    relay.desktopCapabilities?.includes(REVIEW_BEHAVIOR_RUNTIME_CAPABILITY) === true
  const capable = relayed && hostCapabilities.includes(REVIEW_BEHAVIOR_RUNTIME_CAPABILITY)
  const read = useMemo(
    () =>
      client && capable && reviewed
        ? (ask: BehaviorReviewAsk) => readMobileReviewBehavior(client, reviewed, ask)
        : null,
    [capable, client, reviewed]
  )
  if (!read) {
    return null
  }
  const uncommitted = screenState.kind === 'ready' && screenState.status.entries.length > 0
  return (
    <ScrollView style={styles.box} contentContainerStyle={styles.content}>
      <MobileBehaviorSummary
        of={JSON.stringify(reviewed?.versions)}
        read={read}
        open={open}
        setOpen={setOpen}
        unavailable={t(
          'session.reviewBehavior.unavailable',
          "Behavioral changes can't be shown for these versions."
        )}
        notesOf={({ moved }) => [
          ...(moved
            ? [
                t(
                  'session.reviewBehavior.moved',
                  'The branch has changed since. This is about the versions in this diff.'
                )
              ]
            : []),
          ...(open && uncommitted
            ? [t('session.reviewBehavior.committedOnly', "Uncommitted changes aren't included.")]
            : [])
        ]}
        // A panel of the paired host knows nothing of a workspace that another server holds.
        after={({ explorer }) =>
          explorer && relay === undefined ? (
            <MobileSystemExplorerLink hostId={hostId} place={explorer} />
          ) : null
        }
      />
    </ScrollView>
  )
}

const styles = themedStyleSheet(() => ({
  // The diff below keeps most of the screen however much there is to tell.
  box: { flexGrow: 0, flexShrink: 0, maxHeight: 240 },
  content: { paddingHorizontal: spacing.lg }
}))

import { View } from 'react-native'
import { WorkstreamMemberStrip } from '../fork-workstreams/WorkstreamMemberStrip'
import { styles } from './mobile-session-styles'
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileSessionContentRow } from './MobileSessionContentRow'
import { MobileSessionHeader } from './MobileSessionHeader'
import { MobileSessionSheets } from './MobileSessionSheets'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export function MobileSessionSurface({ controller }: { controller: MobileSessionController }) {
  useMobileColorScheme()
  const { setMobileSessionRootRef, client, connState, hostCapabilities, hostId, worktreeId } =
    controller
  return (
    <View ref={setMobileSessionRootRef} style={styles.container}>
      <View style={styles.kavInner}>
        <MobileSessionHeader controller={controller} />
        <WorkstreamMemberStrip
          client={client}
          connState={connState}
          hostCapabilities={hostCapabilities}
          hostId={hostId}
          worktreeId={worktreeId}
        />
        {/* Content-row host (KTD2): on wide, content shares this row with the docked panel as the flex-1 left child. */}
        <MobileSessionContentRow controller={controller} />
      </View>
      <MobileSessionSheets controller={controller} />
    </View>
  )
}

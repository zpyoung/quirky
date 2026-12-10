import { View } from 'react-native'
import { WorkstreamMemberStrip } from '../fork-workstreams/WorkstreamMemberStrip'
import { styles } from './mobile-session-styles'
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileSessionContentRow } from './MobileSessionContentRow'
import { MobileSessionHeader } from './MobileSessionHeader'
import { MobileSessionSheets } from './MobileSessionSheets'
import { useSessionSideRail } from './session-side-rail'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useTerminalToolbarModifiers } from './use-terminal-toolbar-modifiers'

export function MobileSessionSurface({ controller }: { controller: MobileSessionController }) {
  useMobileColorScheme()
  const { setMobileSessionRootRef, client, connState, hostCapabilities, hostId, worktreeId } =
    controller
  const modifiers = useTerminalToolbarModifiers(controller.activeHandle, controller.canSend)
  const rail = useSessionSideRail(controller, modifiers)
  return (
    <View ref={setMobileSessionRootRef} style={styles.container}>
      <View style={styles.kavInner}>
        <MobileSessionHeader controller={controller} backInRail={rail.backInRail} />
        <WorkstreamMemberStrip
          client={client}
          connState={connState}
          hostCapabilities={hostCapabilities}
          hostId={hostId}
          worktreeId={worktreeId}
        />
        {/* Content-row host (KTD2): on wide, content shares this row with the docked panel as the flex-1 left child. */}
        <MobileSessionContentRow
          controller={controller}
          keysInRail={rail.keysInRail}
          modifiers={modifiers}
        />
      </View>
      <MobileSessionSheets controller={controller} />
    </View>
  )
}

import { useState } from 'react'
import { View } from 'react-native'
import { RightDrawer } from '../components/RightDrawer'
import { WorkstreamMemberStrip } from '../fork-workstreams/WorkstreamMemberStrip'
import { styles } from './mobile-session-styles'
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileSessionContentRow } from './MobileSessionContentRow'
import { MobileSessionHeader } from './MobileSessionHeader'
import { MobileSessionSheets } from './MobileSessionSheets'
import { MobileSessionTabsSidebar } from './MobileSessionTabsSidebar'
import { useSessionSideRail } from './session-side-rail'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useTerminalToolbarModifiers } from './use-terminal-toolbar-modifiers'

export function MobileSessionSurface({ controller }: { controller: MobileSessionController }) {
  useMobileColorScheme()
  const { setMobileSessionRootRef, client, connState, hostCapabilities, hostId, worktreeId } =
    controller
  const modifiers = useTerminalToolbarModifiers(controller.activeHandle, controller.canSend)
  const rail = useSessionSideRail(controller, modifiers)
  const [tabsOpen, setTabsOpen] = useState(false)
  const docked = controller.canDockPanel && controller.activePanel === null
  const sidebar = (
    <MobileSessionTabsSidebar
      controller={controller}
      onClose={() => setTabsOpen(false)}
      docked={docked}
    />
  )
  return (
    <View ref={setMobileSessionRootRef} style={styles.container}>
      <View style={styles.kavInner}>
        <MobileSessionHeader
          controller={controller}
          backInRail={rail.backInRail}
          tabsOpen={tabsOpen}
          setTabsOpen={setTabsOpen}
        />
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
          rightSidebar={docked && tabsOpen ? sidebar : null}
        />
      </View>
      <RightDrawer visible={!docked && tabsOpen} onClose={() => setTabsOpen(false)}>
        {sidebar}
      </RightDrawer>
      <MobileSessionSheets controller={controller} />
    </View>
  )
}

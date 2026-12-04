import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { MobileConsultRow } from './mobile-native-chat-consult-items'
import { MobileNativeChatDebateRoundRow } from './MobileNativeChatDebateRoundRow'
import { MobileNativeChatOpenPointRow } from './MobileNativeChatOpenPointRow'
import { MobileNativeChatPeerCardRow } from './MobileNativeChatPeerCardRow'

/** The row a consult item draws in place of its plain status line. */
export function MobileNativeChatConsultRow({
  message,
  row,
  fontScale,
  onOpenFile
}: {
  message: NativeChatMessage
  row: MobileConsultRow
  fontScale: number
  onOpenFile?: (relativePath: string) => void
}): React.JSX.Element {
  switch (row.kind) {
    case 'peer-card':
      return (
        <MobileNativeChatPeerCardRow
          message={message}
          item={row.item}
          continueToLead={row.continueToLead}
          fontScale={fontScale}
          onOpenFile={onOpenFile}
        />
      )
    case 'debate-round':
      return (
        <MobileNativeChatDebateRoundRow item={row.item} latest={row.latest} fontScale={fontScale} />
      )
    case 'open-point':
      return <MobileNativeChatOpenPointRow item={row.item} fontScale={fontScale} />
  }
}

import type { ReactNode } from 'react'
import { translate } from '@/i18n/i18n'
import { ChatFullSizeButton } from '../../full-size/ChatFullSize'

/**
 * The zebra table GFM tables and `csv` fences share: a bordered frame that scrolls sideways on its
 * own, with an expand button that opens the same table full size.
 */
export function TableFrame({
  children,
  data
}: {
  /** The table's head and body. */
  children: ReactNode
  /** Set on a fenced data table, which the stylesheet tells apart from a GFM one. */
  data?: 'table'
}): React.JSX.Element {
  return (
    <div
      className="qmd-table-wrapper group/table relative"
      data-streamdown="table-wrapper"
      data-qmd-data={data}
    >
      <div className="qmd-table-scroll">
        <table data-streamdown="table">{children}</table>
      </div>
      <ChatFullSizeButton
        title={translate('components.chat.fullSize.tableTitle', 'Table')}
        className="absolute top-1 right-1 bg-chat-canvas/90 transition-opacity can-hover:opacity-0 group-hover/table:opacity-100 focus-visible:opacity-100"
      >
        {() => <TableFrame data={data}>{children}</TableFrame>}
      </ChatFullSizeButton>
    </div>
  )
}

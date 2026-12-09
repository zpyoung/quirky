import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'

type TabTarget =
  | { kind: 'browser'; browserPageId?: string | null }
  | { kind: 'editor'; filePath?: string }
  | { kind: 'terminal'; terminalTabId: string }
  | { kind: 'chat'; quirkySessionId: string }

export function CopyTabIdMenuItem({
  unifiedTabId,
  target
}: {
  unifiedTabId: string
  target: TabTarget | (() => TabTarget)
}): React.JSX.Element {
  const copyTabId = async (): Promise<void> => {
    try {
      const { kind, ...fields } = typeof target === 'function' ? target() : target
      const lines = [`quirkyTabId: ${unifiedTabId}`, `tabKind: ${kind}`]
      for (const [key, value] of Object.entries(fields)) {
        if (value && !/[\r\n]/.test(value)) {
          lines.push(`${key}: ${value}`)
        }
      }
      await window.api.ui.writeClipboardText(lines.join('\n'))
      toast.success(translate('components.tab.bar.CopyTabIdMenuItem.copied', 'Tab ID copied'))
    } catch {
      toast.error(translate('components.tab.bar.CopyTabIdMenuItem.failed', 'Could not copy tab ID'))
    }
  }

  return (
    <DropdownMenuItem onSelect={() => void copyTabId()}>
      <Copy className="size-3.5" />
      {translate('components.tab.bar.CopyTabIdMenuItem.copy', 'Copy Tab ID')}
    </DropdownMenuItem>
  )
}

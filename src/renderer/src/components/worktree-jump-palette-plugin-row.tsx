import { Bookmark } from 'lucide-react'
import { CommandItem } from '@/components/ui/command'
import { translate } from '@/i18n/i18n'
import type { PluginSearchItem } from '../../../shared/plugins/plugin-search'
import type { PluginSearchPaletteItem } from './worktree-jump-palette-model'
import type { WorktreeJumpPaletteController } from './use-worktree-jump-palette-controller'

function matchReason({ title, matches }: PluginSearchItem): string | null {
  const match = matches.find(({ field, excerpt }) => field !== 'name' || excerpt !== title)
  if (!match) {
    return null
  }
  if (match.use) {
    return translate('worktreeJumpPalette.pluginMatch.use', 'In “{{value0}}”: {{value1}}', {
      value0: match.use,
      value1: match.excerpt
    })
  }
  switch (match.field) {
    case 'address':
      return translate('worktreeJumpPalette.pluginMatch.address', 'Address: {{value0}}', {
        value0: match.excerpt
      })
    case 'text':
      return translate('worktreeJumpPalette.pluginMatch.text', 'Text: {{value0}}', {
        value0: match.excerpt
      })
    case 'note':
      return translate('worktreeJumpPalette.pluginMatch.note', 'Note: {{value0}}', {
        value0: match.excerpt
      })
    default:
      return match.excerpt
  }
}

/** Says apart what people put somewhere and what agents were only seen using. */
function usesOf({ uses, useCount }: PluginSearchItem): string[] {
  const named = (basis: 'curated' | 'observed') =>
    uses
      .filter((use) => use.basis === basis)
      .map(({ name }) => name)
      .join(', ')
  const curated = named('curated')
  const observed = named('observed')
  const more = useCount - uses.length
  return [
    ...(curated
      ? [translate('worktreeJumpPalette.pluginUse.curated', 'In {{value0}}', { value0: curated })]
      : []),
    ...(observed
      ? [
          translate('worktreeJumpPalette.pluginUse.observed', 'Used by {{value0}}', {
            value0: observed
          })
        ]
      : []),
    ...(more > 0
      ? [translate('worktreeJumpPalette.renderCapOverflow', '{{value0}} more', { value0: more })]
      : [])
  ]
}

export function WorktreeJumpPalettePluginRow({
  entry,
  renderKey,
  controller
}: {
  entry: PluginSearchPaletteItem
  renderKey: string
  controller: WorktreeJumpPaletteController
}) {
  const { item, hostLabel } = entry.result
  const reason = matchReason(item)
  return (
    <CommandItem
      value={renderKey}
      onSelect={() => controller.handleSelectItem(entry)}
      selection="palette"
      className="group mx-0.5 cursor-pointer text-left"
    >
      <div className="flex w-full min-w-0 items-center gap-3 py-1">
        <Bookmark className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-semibold text-foreground">{item.title}</div>
          <div className="mt-1 truncate text-xs text-muted-foreground">
            {[item.project, hostLabel, ...usesOf(item)].join(' · ')}
          </div>
          {reason ? (
            <div className="mt-0.5 truncate text-xs text-muted-foreground">{reason}</div>
          ) : null}
        </div>
      </div>
    </CommandItem>
  )
}

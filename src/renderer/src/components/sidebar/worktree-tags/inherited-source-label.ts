import { translate } from '@/i18n/i18n'
import type { InheritedTag } from '../../../../../shared/worktree-tags/inherited-tags'

/** Where an inherited tag comes from; the plain word when a selection inherits it from several places. */
export function inheritedSourceLabel(sources: readonly InheritedTag['source'][]): string | null {
  const [first] = sources
  if (!first) {
    return null
  }
  return sources.every((source) => source.kind === first.kind && source.name === first.name)
    ? translate('auto.components.sidebar.TagsPopover.inheritedFrom', 'From {{name}}', {
        name: first.name
      })
    : translate('auto.components.sidebar.TagsPopover.inherited', 'Inherited')
}

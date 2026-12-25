import type { SupportedUiLocale } from '../../../src/shared/ui-locale'
import type { Translate } from '../i18n/mobile-i18n'
import type { ResourceSummary } from './project-resources-reads'

type Described = Pick<ResourceSummary, 'source' | 'shelf' | 'health' | 'opens'>

export function kindLabel({ source: { kind, itemType, item } }: Described, t: Translate): string {
  switch (itemType ?? item ?? kind) {
    case 'link':
      return t('projectResources.kind.link', 'Link')
    case 'issue':
      return t('projectResources.kind.issue', 'Issue')
    case 'pr':
      return t('projectResources.kind.pr', 'Pull request')
    case 'mr':
      return t('projectResources.kind.mr', 'Merge request')
    case 'snippet':
      return t('projectResources.kind.snippet', 'Text snippet')
    case 'folder':
      return t('projectResources.kind.folder', 'Folder')
    case 'file':
    case 'project-path':
    case 'workspace-path':
      return t('projectResources.kind.file', 'File')
    case 'chat':
      return t('projectResources.kind.chat', 'Part of a chat')
    case 'artifact':
      return t('projectResources.kind.artifact', 'Artifact')
    case 'live':
      return t('projectResources.kind.live', 'Live resource')
    case 'record':
      return t('projectResources.kind.record', 'Record from another plugin')
    default:
      return t('projectResources.kind.other', 'Resource')
  }
}

const shelfLabel = ({ shelf }: Described, t: Translate) => {
  switch (shelf) {
    case null:
      return null
    case 'documentation':
      return t('projectResources.shelf.documentation', 'Documentation')
    case 'dashboards':
      return t('projectResources.shelf.dashboards', 'Dashboards')
    case 'snippets':
      return t('projectResources.shelf.snippets', 'Snippets')
    default:
      return t('projectResources.shelf.pins', 'Pinned')
  }
}

/** What is wrong with it, or null. A state this phone doesn't know says nothing. */
export function problemLabel({ health: { state } }: Described, t: Translate): string | null {
  switch (state) {
    case 'changed':
      return t('projectResources.health.changed', 'This changed after it was saved.')
    case 'missing':
      return t('projectResources.health.missing', "This isn't there any more.")
    case 'inaccessible':
      return t('projectResources.health.inaccessible', "This can't be reached from here.")
    case 'superseded':
      return t('projectResources.health.superseded', 'This was replaced by something newer.')
    case 'ambiguous':
      return t('projectResources.health.ambiguous', 'More than one checkout has this.')
    case 'offline':
      return t('projectResources.health.offline', "Its disk isn't connected or didn't answer.")
    default:
      return null
  }
}

export function checkedLabel(
  { health: { checkedAt }, source }: Described,
  t: Translate,
  locale: SupportedUiLocale
): string | null {
  if (source.kind === 'snippet') {
    return null
  }
  return checkedAt === null
    ? t('projectResources.health.unchecked', 'Never checked')
    : t('projectResources.health.checked', 'Checked {{time}}', {
        time: new Date(checkedAt).toLocaleString(locale, {
          dateStyle: 'medium',
          timeStyle: 'short'
        })
      })
}

export const factsLabel = (resource: Described, t: Translate, locale: SupportedUiLocale) =>
  [kindLabel(resource, t), shelfLabel(resource, t), checkedLabel(resource, t, locale)]
    .filter(Boolean)
    .join(' · ')

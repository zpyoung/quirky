import { translate } from '@/i18n/i18n'
import { GENERAL_SETTING_OWNERS } from './general-setting-anchors'

export type GeneralSubPage = 'folder' | 'worktrees' | 'open-in' | 'editor'

export function getGeneralSubPageTitle(page: GeneralSubPage): string {
  switch (page) {
    case 'folder':
      return translate('settings.general.pages.folder', 'Workspace folder')
    case 'worktrees':
      return translate('settings.general.pages.worktrees', 'Worktrees from other tools')
    case 'open-in':
      return translate('settings.general.pages.openIn', 'Open in')
    case 'editor':
      return translate('settings.general.pages.editor', 'Editor and diffs')
  }
}

export function resolveGeneralSubPage(sectionId?: string): GeneralSubPage | null {
  return sectionId ? (GENERAL_SETTING_OWNERS[sectionId] ?? null) : null
}

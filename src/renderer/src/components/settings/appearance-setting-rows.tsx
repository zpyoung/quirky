import { translate } from '@/i18n/i18n'
import {
  getFollowSymlinkedDirectoriesEntry,
  getLayoutEntries,
  getMenuBarIconEntries,
  getSidebarEntries,
  getSystemTrayEntries,
  getTitlebarEntries
} from './appearance-search'
import { getShowPinnedWorktreesInGroupsEntry } from './appearance-sidebar-search'
import { getSidebarSectionSeparatorEntry } from './fork-sidebar-section-separator/section-separator-search'
import { isSidebarSectionSeparatorEnabled } from '../../../../shared/fork-sidebar-section-separator/sidebar-section-separator-setting'
import { switchRow } from './settings-row-schema'

export const TitlebarAppNameRow = switchRow({
  copy: () => ({
    ...getTitlebarEntries()[0],
    title: translate('auto.components.settings.AppearancePane.9868f39007', 'Titlebar App Name')
  }),
  rowDescription: null,
  read: (settings) => settings.showTitlebarAppName,
  write: (showTitlebarAppName) => ({ showTitlebarAppName })
})

export const MinimizeToTrayRow = switchRow({
  copy: () => ({
    ...getSystemTrayEntries({ showSystemTray: true })[0],
    title: translate(
      'auto.components.settings.AppearancePane.2edf606c46',
      'Minimize to Tray on Close'
    )
  }),
  rowDescription: () =>
    translate(
      'auto.components.settings.AppearancePane.b707773a0d',
      'When enabled, closing the window keeps Quirky running in the system tray instead of quitting.'
    ),
  read: (settings) => settings.minimizeToTrayOnClose === true,
  write: (minimizeToTrayOnClose) => ({ minimizeToTrayOnClose })
})

export const MenuBarIconRow = switchRow({
  copy: () => ({
    ...getMenuBarIconEntries({ showMenuBarIcon: true })[0],
    title: translate('settings.appearance.menuBarIcon.title', 'Show Menu Bar Icon')
  }),
  rowDescription: () =>
    translate(
      'settings.appearance.menuBarIcon.description',
      'Keep an Quirky shortcut and activity indicator in the macOS menu bar.'
    ),
  read: (settings) => settings.showMenuBarIcon !== false,
  write: (showMenuBarIcon) => ({ showMenuBarIcon })
})

export const SidebarSectionSeparatorRow = switchRow({
  copy: getSidebarSectionSeparatorEntry,
  read: isSidebarSectionSeparatorEnabled,
  write: (sidebarSectionSeparators) => ({ sidebarSectionSeparators }),
  className: 'space-y-2 py-2'
})

export const TasksButtonRow = switchRow({
  copy: () => ({
    ...getSidebarEntries()[0],
    title: translate('auto.components.settings.AppearancePane.cf81907069', 'Show Tasks Button')
  }),
  rowDescription: null,
  read: (settings) => settings.showTasksButton !== false,
  write: (showTasksButton) => ({ showTasksButton })
})

export const AutomationsButtonRow = switchRow({
  copy: () => ({
    ...getSidebarEntries()[1],
    title: translate(
      'auto.components.settings.AppearancePane.511f270ebb',
      'Show Automations Button'
    )
  }),
  rowDescription: null,
  read: (settings) => settings.showAutomationsButton !== false,
  write: (showAutomationsButton) => ({ showAutomationsButton })
})

export const MobileButtonRow = switchRow({
  copy: () => ({
    ...getSidebarEntries()[2],
    title: translate(
      'auto.components.settings.AppearancePane.9da1020447',
      'Show Quirky Mobile Button'
    )
  }),
  rowDescription: () =>
    translate(
      'auto.components.settings.AppearancePane.61d842eca0',
      'Show the Quirky Mobile shortcut in the sidebar. It remains available from Toolbox.'
    ),
  read: (settings) => settings.showMobileButton !== false,
  write: (showMobileButton) => ({ showMobileButton })
})

export const PinnedWorktreesInGroupsRow = switchRow({
  copy: getShowPinnedWorktreesInGroupsEntry,
  read: (settings) => settings.showPinnedWorktreesInGroups === true,
  write: (showPinnedWorktreesInGroups) => ({ showPinnedWorktreesInGroups })
})

export const GitIgnoredFilesRow = switchRow({
  copy: () => ({
    ...getLayoutEntries()[0],
    title: translate('auto.components.settings.AppearancePane.0fafabcf35', 'Show Git-Ignored Files')
  }),
  rowDescription: () =>
    translate(
      'auto.components.settings.AppearancePane.gitIgnoredGlossary',
      'Files matched by .gitignore.'
    ),
  read: (settings) => settings.showGitIgnoredFiles ?? true,
  write: (showGitIgnoredFiles) => ({ showGitIgnoredFiles })
})

export const FollowSymlinkedDirectoriesRow = switchRow({
  copy: getFollowSymlinkedDirectoriesEntry,
  read: (settings) => settings.followSymlinkedDirectories ?? false,
  write: (followSymlinkedDirectories) => ({ followSymlinkedDirectories })
})

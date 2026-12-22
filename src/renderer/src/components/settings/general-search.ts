import type { SettingsSearchEntry } from './settings-search'
import { getGeneralEditorSearchEntries } from './general-editor-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from './settings-search-keywords'
import { catalog, catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getGeneralProjectRuntimeSearchEntries } from './general-project-runtime-search'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'

export { getGeneralEditorSearchEntries } from './general-editor-search'

export const getGeneralWorkspaceSearchEntries = catalog(
  'auto.components.settings.general.search.',
  [
    {
      title: ['4c95d08fa2', 'Workspace Directory'],
      description: ['d0bc793689', 'Root directory where workspace folders are created.'],
      keywords: {
        '7baf524b04': 'workspace',
        '7887a2c262': 'folder',
        fb4f338a3d: 'path',
        df10666259: 'worktree'
      },
      targetSectionId: GENERAL_SETTING_ANCHORS.folder
    },
    {
      title: ['externalWorktrees', 'External worktrees'],
      description: [
        'externalWorktreesDescription',
        'Choose whether worktrees created outside Quirky appear by default.'
      ],
      keywords: {
        externalKeyword: 'external',
        visibility: 'visibility',
        sidebar: 'sidebar',
        df10666259: 'worktree'
      },
      targetSectionId: GENERAL_SETTING_ANCHORS.worktrees
    },
    {
      title: ['141f71c69f', 'Nest Workspaces'],
      description: ['b9cffd374d', 'Create workspaces inside a repo-named subfolder.'],
      keywords: {
        ec5049e510: 'nested',
        '9bde064915': 'subfolder',
        '93f6ec5e70': 'directory'
      },
      targetSectionId: GENERAL_SETTING_ANCHORS.nesting
    },
    {
      title: ['913242091d', 'Ask Before Deleting Workspaces'],
      description: ['ae98c9cf36', 'Show a confirmation dialog before deleting a workspace.'],
      keywords: {
        '84c67d0108': 'delete',
        df10666259: 'worktree',
        '9f8558233a': 'confirm',
        ca86dd6e27: 'dialog',
        '7e9b556873': 'skip',
        '0efc9d96ad': 'prompt'
      }
    },
    {
      title: ['d0a65b27fd', 'Ask Before Deleting Automations'],
      description: [
        'a0c44061ee',
        'Show a confirmation dialog before deleting an automation and its run history.'
      ],
      keywords: {
        '84c67d0108': 'delete',
        '7edf4f69e2': 'automation',
        '9f8558233a': 'confirm',
        ca86dd6e27: 'dialog',
        '7e9b556873': 'skip',
        '0efc9d96ad': 'prompt'
      }
    },
    {
      title: ['451d4af994', 'Open In Apps'],
      description: ['a916662068', "Choose apps available from a workspace's Open in menu."],
      keywords: {
        b8093e9a93: 'open in',
        '5a9df5566f': 'open menu',
        e1ee631696: 'editor',
        '8fb00fcd05': 'launcher',
        '0cb3d94f00': 'cursor',
        ebf8f056b5: 'zed',
        'settings.general.openInMenu.keyword.windsurf': 'windsurf',
        'settings.general.openInMenu.keyword.devin': 'devin',
        'settings.general.openInMenu.keyword.devinDesktop': 'devin desktop',
        dbeb1f348e: 'command',
        '68d03d9980': 'vscode',
        c9d9636f24: 'finder',
        '6c2ce8457c': 'file explorer'
      },
      targetSectionId: GENERAL_SETTING_ANCHORS.openIn
    }
  ]
)

export const getGeneralNavigationSearchEntries = catalog(
  'auto.components.settings.general.search.',
  [
    {
      title: ['256d92554d', 'Tab Order'],
      description: ['e53d585ed6', 'Recent or tab strip.'],
      keywords: {
        ca812803ea: 'recent tab order',
        '2a254b725e': 'tab',
        fe62b3f09f: 'ctrl',
        '750420dd9a': 'control',
        '54ba13831a': 'recent',
        '12ecc640a8': 'mru',
        f8f0ac213a: 'sequential',
        fb84767421: 'switch'
      }
    },
    {
      title: [
        'auto.components.settings.GeneralPane.editor_preview_tabs',
        'Reuse a preview tab when browsing files'
      ],
      description: [
        'editor_preview_tabs_short',
        'Browsing files reuses one preview tab instead of opening a new one.'
      ],
      keywords: {
        preview: 'preview',
        '2a254b725e': 'tab',
        reuse: 'reuse',
        replace: 'replace',
        explorer: 'explorer',
        italic: 'italic',
        browsing: 'browsing'
      }
    },
    {
      title: ['161a86a9da', 'Confirm before closing pinned tabs'],
      description: ['8e593f04fc', 'Show a confirmation dialog before a pinned tab is closed.'],
      keywords: {
        '867dddea41': 'pinned',
        '5250cf0e48': 'pin',
        '2a254b725e': 'tab',
        '9f8558233a': 'confirm',
        afa37a34e1: 'close'
      }
    },
    {
      title: [
        'auto.components.settings.GeneralPane.confirm_running_terminal_close',
        'Confirm before closing running terminals'
      ],
      description: [
        'auto.components.settings.GeneralPane.confirm_running_terminal_close_description',
        'Ask before stopping a running agent or command when closing a terminal.'
      ],
      keywords: {
        running_terminal: 'running',
        terminal: 'terminal',
        agent: 'agent',
        command: 'command',
        confirm: 'confirm',
        close: 'close',
        omp: 'OMP'
      }
    }
  ]
)

export const getGeneralCliSearchEntries = catalog('auto.components.settings.general.search.', [
  () =>
    catalogEntry('auto.components.settings.general.search.', {
      title: ['327e3fa70d', 'Quirky CLI'],
      description: ['ca529079bf', 'Register or remove the Quirky CLI command.'],
      keywords: {
        '924a660a78': 'cli',
        fb4f338a3d: 'path',
        '88d3df9ce9': 'terminal',
        dbeb1f348e: 'command',
        '0a00691c06': 'shell command'
      },
      cmdJKeywords: searchKeywords([
        { key: 'auto.components.settings.general.search.924a660a78', fallback: 'cli' },
        { key: 'auto.components.settings.general.search.fb4f338a3d', fallback: 'path' },
        { key: 'auto.components.settings.general.search.dbeb1f348e', fallback: 'command' },
        { key: 'auto.components.settings.general.search.0a00691c06', fallback: 'shell command' }
      ]),
      targetSectionId: 'cli'
    }),
  {
    title: ['2d9f7b42df', 'Agent skill'],
    description: ['244e3fb4c8', 'Install the Quirky skill so agents know to use the Quirky CLI.'],
    keywords: {
      bda108e66c: 'skill',
      baa263d6d8: 'agents',
      '6382fe9724': 'npx'
    }
  }
])

export const getGeneralUpdateSearchEntries = catalog('auto.components.settings.general.search.', [
  {
    title: ['e15af4eb64', 'Check for Updates'],
    description: ['79ff46776e', 'Check for app updates and install a newer Quirky version.'],
    keywords: {
      f89a94773c: 'update',
      '9e86ccd05c': 'version',
      c9d8c1ce66: 'release notes',
      e49e739a59: 'download'
    }
  }
])

type GeneralPaneSearchOptions = {
  includeProjectRuntime?: boolean
}

export const getGeneralImportSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.importFromOrca.settings.title', 'Import from Orca Dev'),
    description: translate(
      'auto.components.importFromOrca.settings.description',
      'Bring over anything new from Orca Dev. Items you removed in Quirky stay removed, and nothing in Quirky is deleted.'
    )
  }
])

export function getGeneralPaneSearchEntries(
  options: GeneralPaneSearchOptions = {}
): SettingsSearchEntry[] {
  return [
    ...getGeneralWorkspaceSearchEntries(),
    ...getGeneralNavigationSearchEntries(),
    ...(options.includeProjectRuntime === false ? [] : getGeneralProjectRuntimeSearchEntries()),
    ...getGeneralEditorSearchEntries(),
    ...getGeneralCliSearchEntries(),
    ...getGeneralUpdateSearchEntries(),
    ...getGeneralImportSearchEntries()
  ]
}

import {
  normalizeEditorEndOfLine,
  type EditorEndOfLine
} from '../../../../shared/editor-end-of-line'
import { translate } from '@/i18n/i18n'
import {
  getEndOfLineSearchEntry,
  getFormatOnSaveSearchEntry,
  getInsertFinalNewlineSearchEntry
} from './general-editor-search'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { catalogEntry } from './settings-search-catalog'
import { segmentedRow, switchRow } from './settings-row-schema'

type SwitchRowSpec = Parameters<typeof switchRow>[0]

/** Off/On segments, for boolean rows that sit among the other segmented editor choices. */
function onOffRow({ read, write, ...spec }: SwitchRowSpec): ReturnType<typeof switchRow> {
  return segmentedRow<'off' | 'on'>({
    ...spec,
    read: (settings) => (read(settings) ? 'on' : 'off'),
    write: (option) => write(option === 'on'),
    options: () => [
      {
        value: 'off',
        label: translate('auto.components.settings.GeneralEditorSettingsSection.bf16ef0af2', 'Off')
      },
      {
        value: 'on',
        label: translate('auto.components.settings.GeneralEditorSettingsSection.3f6892f307', 'On')
      }
    ]
  })
}

export const EditorFormatOnSaveRow = switchRow({
  copy: getFormatOnSaveSearchEntry,
  read: (settings) => settings.editorFormatOnSave === true,
  write: (editorFormatOnSave) => ({ editorFormatOnSave })
})

export const EditorInsertFinalNewlineRow = switchRow({
  copy: getInsertFinalNewlineSearchEntry,
  read: (settings) => settings.editorInsertFinalNewline === true,
  write: (editorInsertFinalNewline) => ({ editorInsertFinalNewline })
})

export const EditorEndOfLineRow = segmentedRow<EditorEndOfLine>({
  copy: getEndOfLineSearchEntry,
  read: (settings) => normalizeEditorEndOfLine(settings.editorEndOfLine),
  write: (editorEndOfLine) => ({ editorEndOfLine }),
  options: () => [
    { value: 'auto', label: translate('settings.editorEndOfLine.auto', 'Auto') },
    { value: 'lf', label: translate('settings.editorEndOfLine.lf', 'LF') },
    { value: 'crlf', label: translate('settings.editorEndOfLine.crlf', 'CRLF') }
  ]
})

export const EditorAutoSaveRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralEditorSettingsSection.', {
      title: ['0df2e4fd12', 'Auto Save Files'],
      description: [
        '70bb30feb1',
        'Save editor and editable diff changes automatically after a short pause.'
      ],
      extraKeywords: ['autosave', 'save']
    }),
  read: (settings) => settings.editorAutoSave,
  write: (editorAutoSave) => ({ editorAutoSave }),
  id: GENERAL_SETTING_ANCHORS.autoSave
})

export const InlineGitBlameRow = switchRow({
  copy: () =>
    catalogEntry('editor.gitBlame.', {
      title: ['inlineTitle', 'Inline git blame'],
      description: ['inlineDescription', 'Show who last changed the cursor line next to the code.'],
      extraKeywords: ['git', 'blame', 'author', 'commit']
    }),
  read: (settings) => settings.inlineGitBlame === true,
  write: (inlineGitBlame) => ({ inlineGitBlame })
})

export const EditorMinimapEnabledRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralEditorSettingsSection.', {
      title: ['6690b1ffb9', 'Minimap'],
      description: ['51161d1647', 'Show the minimap overview when editing a file.'],
      extraKeywords: ['minimap', 'overview', 'code', 'scroll']
    }),
  read: (settings) => settings.editorMinimapEnabled,
  write: (editorMinimapEnabled) => ({ editorMinimapEnabled }),
  id: GENERAL_SETTING_ANCHORS.minimap
})

export const MarkdownReviewToolsEnabledRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralEditorSettingsSection.', {
      title: ['4edc104f0f', 'Markdown Review Notes'],
      description: ['5f02e6fb21', 'Show local markdown review note controls in markdown files.'],
      extraKeywords: ['markdown', 'review', 'notes', 'annotations', 'agents']
    }),
  rowDescription: () =>
    translate(
      'auto.components.settings.GeneralEditorSettingsSection.f80603d293',
      'Show markdown note controls in every markdown view and include markdown notes in agent handoff actions.'
    ),
  read: (settings) => settings.markdownReviewToolsEnabled,
  write: (markdownReviewToolsEnabled) => ({ markdownReviewToolsEnabled }),
  id: GENERAL_SETTING_ANCHORS.reviewNotes
})

export const EditorWordWrapRow = onOffRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralEditorSettingsSection.', {
      title: ['7ddd66fede', 'Editor Word Wrap'],
      description: [
        '9b18de6eea',
        'Wrap long lines in file editors instead of requiring horizontal scrolling.'
      ],
      extraKeywords: ['editor', 'code', 'word wrap', 'wrap', 'horizontal scroll', 'long lines']
    }),
  read: (settings) => settings.editorWordWrap !== false,
  write: (editorWordWrap) => ({ editorWordWrap }),
  id: GENERAL_SETTING_ANCHORS.editorWrap
})

export const DiffDefaultViewRow = segmentedRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralEditorSettingsSection.', {
      title: ['7311f67ee7', 'Default Diff View'],
      description: [
        'b492397d34',
        'Preferred presentation format for showing git diffs by default.'
      ],
      extraKeywords: ['diff', 'view', 'inline', 'side-by-side', 'split']
    }),
  read: (settings) => settings.diffDefaultView,
  write: (diffDefaultView) => ({ diffDefaultView }),
  id: GENERAL_SETTING_ANCHORS.diffView,
  options: () => [
    {
      value: 'inline',
      label: translate('auto.components.settings.GeneralEditorSettingsSection.05b6df93b3', 'Inline')
    },
    {
      value: 'side-by-side',
      label: translate(
        'auto.components.settings.GeneralEditorSettingsSection.12cbc0d0d6',
        'Side-by-side'
      )
    }
  ]
})

export const DiffShowWhitespaceRow = onOffRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralEditorSettingsSection.', {
      title: ['f1b3ceeb98', 'Diff Show Whitespace'],
      description: ['94a479cef3', 'Show leading and trailing whitespace differences in diffs.'],
      extraKeywords: ['diff', 'whitespace', 'spaces', 'tabs', 'trim', 'indentation']
    }),
  read: (settings) => settings.diffShowWhitespace,
  write: (diffShowWhitespace) => ({ diffShowWhitespace }),
  id: GENERAL_SETTING_ANCHORS.diffWhitespace
})

export const CollapseUnchangedRegionsRow = onOffRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralEditorSettingsSection.', {
      title: ['collapseUnchangedTitle', 'Collapse Unchanged Regions'],
      description: [
        'collapseUnchangedDescription',
        'Show only changed lines and a little surrounding context in a file diff, hiding the rest behind expandable bands. The View All Changes diff always collapses this way.'
      ],
      extraKeywords: [
        'diff',
        'collapse',
        'hide unchanged',
        'unchanged lines',
        'fold',
        'context lines',
        'hunk'
      ]
    }),
  read: (settings) => settings.diffCollapseUnchangedRegions === true,
  write: (diffCollapseUnchangedRegions) => ({ diffCollapseUnchangedRegions }),
  id: GENERAL_SETTING_ANCHORS.collapseUnchanged
})

export const DiffWordWrapRow = onOffRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralEditorSettingsSection.', {
      title: ['8f1afdfbd8', 'Diff Word Wrap'],
      description: [
        '4aa4d9fb73',
        'Wrap long lines in diff editors instead of requiring horizontal scrolling.'
      ],
      extraKeywords: ['diff', 'word wrap', 'wrap', 'markdown', 'long lines']
    }),
  read: (settings) => settings.diffWordWrap,
  write: (diffWordWrap) => ({ diffWordWrap }),
  id: GENERAL_SETTING_ANCHORS.diffWrap
})

export const DiffFileTreeRow = segmentedRow<'shown' | 'hidden'>({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralEditorSettingsSection.', {
      title: ['1de48ad940', 'Default Diff File Tree'],
      description: ['1b87897af9', 'Show or hide the file tree when opening combined diff views.'],
      extraKeywords: ['diff', 'tree', 'file tree', 'combined diff', 'sidebar']
    }),
  read: (settings) => (settings.combinedDiffFileTreeVisibleByDefault ? 'shown' : 'hidden'),
  write: (option) => ({ combinedDiffFileTreeVisibleByDefault: option === 'shown' }),
  id: GENERAL_SETTING_ANCHORS.diffTree,
  options: () => [
    {
      value: 'shown',
      label: translate('auto.components.settings.GeneralEditorSettingsSection.73a09aad63', 'Shown')
    },
    {
      value: 'hidden',
      label: translate('auto.components.settings.GeneralEditorSettingsSection.5a1ea6eaa2', 'Hidden')
    }
  ]
})

export const RichMarkdownSpellcheckRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralEditorSettingsSection.', {
      title: ['b82f86d7d2', 'Rich Markdown Spellcheck'],
      description: [
        '5195f0b9ef',
        'Show browser spelling underlines and suggestions while editing rich Markdown.'
      ],
      extraKeywords: ['spellcheck', 'spell check', 'spelling', 'markdown', 'red underline']
    }),
  read: (settings) => settings.richMarkdownSpellcheckEnabled ?? true,
  write: (richMarkdownSpellcheckEnabled) => ({ richMarkdownSpellcheckEnabled }),
  id: GENERAL_SETTING_ANCHORS.spellcheck
})

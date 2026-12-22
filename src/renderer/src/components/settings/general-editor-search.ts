import { catalog, catalogEntry, type LocalizedSearchEntry } from './settings-search-catalog'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'

export function getFormatOnSaveSearchEntry(): LocalizedSearchEntry {
  return catalogEntry('settings.editorFormatOnSave.', {
    title: ['title', 'Format on Save'],
    description: [
      'description',
      'Format text before manual saves and auto save. Configure a formatter command in Settings > Projects. Off by default.'
    ],
    keywords: { keywords: 'formatter format on save prettier biome gofmt' }
  })
}

export function getInsertFinalNewlineSearchEntry(): LocalizedSearchEntry {
  return catalogEntry('settings.editorInsertFinalNewline.', {
    title: ['title', 'Insert Final Newline'],
    description: [
      'description',
      'Add a line break when saving a non-empty code file that does not end with one. Off by default.'
    ],
    keywords: {
      keywordNewline: ['newline', 'final newline', 'trailing newline'],
      keywordEndOfFile: ['end of file', 'eof', 'save']
    }
  })
}

export function getEndOfLineSearchEntry(): LocalizedSearchEntry {
  return catalogEntry('settings.editorEndOfLine.', {
    title: ['title', 'End of line'],
    description: [
      'description',
      'Line ending for new files and files with no line breaks yet. Auto keeps LF. Files with line breaks keep theirs.'
    ],
    keywords: { keywordLineEnding: ['line ending', 'eol', 'lf', 'crlf', 'newline'] }
  })
}

export const getGeneralEditorSearchEntries = catalog('auto.components.settings.general.search.', [
  getFormatOnSaveSearchEntry,
  getInsertFinalNewlineSearchEntry,
  getEndOfLineSearchEntry,
  {
    title: ['ae21e806ce', 'Auto Save Files'],
    description: [
      'e9d948d3c3',
      'Save editor and editable diff changes automatically after a short pause.'
    ],
    keywords: {
      '86f54575c7': 'autosave',
      '4469b6fa4e': 'save'
    },
    targetSectionId: GENERAL_SETTING_ANCHORS.autoSave
  },
  {
    title: ['14e46c745b', 'Auto Save Delay'],
    description: [
      '8ea61ad55c',
      'How long Quirky waits after your last edit before saving automatically.'
    ],
    keywords: {
      '86f54575c7': 'autosave',
      '146728ac2c': 'delay',
      b2799ba622: 'milliseconds'
    },
    targetSectionId: GENERAL_SETTING_ANCHORS.autoSaveDelay
  },
  {
    title: ['editorFontFamily', 'Editor Font Family'],
    description: [
      'editorFontFamilyDesc',
      'Font used by file editors and diff views. Leave empty to follow the terminal font.'
    ],
    keywords: {
      e1ee631696: 'editor',
      editorFontKw: 'font',
      '3ca5ab78a5': 'code'
    },
    targetSectionId: GENERAL_SETTING_ANCHORS.fontFamily
  },
  {
    title: ['e61157e926', 'Editor Word Wrap'],
    description: [
      '005be5c699',
      'Wrap long lines in file editors instead of requiring horizontal scrolling.'
    ],
    keywords: {
      e1ee631696: 'editor',
      '3ca5ab78a5': 'code'
    },
    targetSectionId: GENERAL_SETTING_ANCHORS.editorWrap
  },
  {
    title: ['editor.gitBlame.inlineTitle', 'Inline git blame'],
    description: [
      'editor.gitBlame.inlineDescription',
      'Show who last changed the cursor line next to the code.'
    ],
    keywords: {
      'auto.components.settings.general.editor.search.7f73010a2b': 'git',
      'auto.components.settings.general.editor.search.97afa04b81': 'blame',
      'auto.components.settings.general.editor.search.3e629de883': 'author',
      'auto.components.settings.general.editor.search.eb3896c28b': 'commit'
    }
  },
  {
    title: ['collapseUnchanged', 'Collapse Unchanged Regions'],
    description: [
      'collapseUnchangedDesc',
      'Show only changed lines and a little surrounding context in a file diff, hiding the rest behind expandable bands. The View All Changes diff always collapses this way.'
    ],
    keywords: {
      '3b5733573e': 'diff',
      collapseUnchangedKw: 'collapse',
      hideUnchangedKw: 'hide unchanged',
      foldKw: 'fold'
    },
    targetSectionId: GENERAL_SETTING_ANCHORS.collapseUnchanged
  },
  {
    title: ['2760c9933f', 'Default Diff View'],
    description: ['ecb9415c80', 'Preferred presentation format for showing git diffs by default.'],
    keywords: {
      '3b5733573e': 'diff',
      '2b463f0bf9': 'view',
      '0a5fa65926': 'inline',
      '233f7e2f37': 'side-by-side',
      be24c7cd67: 'split'
    },
    targetSectionId: GENERAL_SETTING_ANCHORS.diffView
  },
  {
    title: ['adec13f2ef', 'Default Diff File Tree'],
    description: ['dec71988f0', 'Show or hide the file tree when opening combined diff views.'],
    keywords: {
      '3b5733573e': 'diff',
      '2f42852568': 'tree',
      '0a02059549': 'file tree',
      '973ed6bfbf': 'combined diff',
      '19baae651b': 'sidebar'
    },
    targetSectionId: GENERAL_SETTING_ANCHORS.diffTree
  },
  {
    title: ['6f584fcb48', 'Minimap'],
    description: ['716a4dfb1f', 'Show the minimap overview when editing a file.'],
    keywords: {
      '9c72990db8': 'minimap',
      e3919429c0: 'overview',
      '3ca5ab78a5': 'code',
      a0014961ae: 'scroll'
    },
    targetSectionId: GENERAL_SETTING_ANCHORS.minimap
  },
  {
    title: ['markdownDefaultView', 'Default Markdown View'],
    description: [
      'markdownDefaultViewDesc',
      'The view Markdown files open in. Right-click the view switcher in a Markdown tab to change it there.'
    ],
    keywords: {
      d05f629d2c: 'markdown',
      '2b463f0bf9': 'view',
      markdownSourceKw: 'source',
      markdownRichKw: 'rich'
    }
  },
  {
    title: ['d2d2d929c0', 'Rich Markdown Spellcheck'],
    description: [
      '4497e2e2bb',
      'Show browser spelling underlines and suggestions while editing rich Markdown.'
    ],
    keywords: {
      f96cdaf37d: 'spellcheck',
      a51d23f4a1: 'spell check',
      '641358460a': 'spelling',
      d05f629d2c: 'markdown',
      d755962089: 'red underline'
    },
    targetSectionId: GENERAL_SETTING_ANCHORS.spellcheck
  },
  {
    title: ['128bc09325', 'Markdown Review Notes'],
    description: ['694613d47f', 'Show local markdown review note controls in rich editor mode.'],
    keywords: {
      d05f629d2c: 'markdown',
      '4dd5684836': 'review',
      '1ff67ba40c': 'notes',
      '22572e99c1': 'annotations',
      baa263d6d8: 'agents'
    },
    targetSectionId: GENERAL_SETTING_ANCHORS.reviewNotes
  }
])

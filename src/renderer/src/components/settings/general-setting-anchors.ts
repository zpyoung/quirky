import type { GeneralSubPage } from './general-sub-pages'

export const GENERAL_SETTING_ANCHORS = {
  folder: 'general-workspace-folder',
  nesting: 'general-workspace-nesting',
  worktrees: 'general-global-worktree-visibility',
  openIn: 'general-open-in-apps',
  autoSave: 'general-auto-save',
  autoSaveDelay: 'general-editor-auto-save-delay',
  fontFamily: 'general-editor-font-family',
  editorWrap: 'general-editor-word-wrap',
  collapseUnchanged: 'general-editor-collapse-unchanged',
  diffView: 'general-editor-diff-view',
  diffWhitespace: 'general-editor-diff-whitespace',
  diffWrap: 'general-editor-diff-wrap',
  diffTree: 'general-editor-diff-tree',
  minimap: 'general-editor-minimap',
  spellcheck: 'general-editor-spellcheck',
  reviewNotes: 'general-editor-review-notes'
} as const

export const GENERAL_SETTING_OWNERS: Readonly<Record<string, GeneralSubPage | null>> = {
  [GENERAL_SETTING_ANCHORS.folder]: 'folder',
  [GENERAL_SETTING_ANCHORS.nesting]: 'folder',
  [GENERAL_SETTING_ANCHORS.worktrees]: 'worktrees',
  [GENERAL_SETTING_ANCHORS.openIn]: 'open-in',
  [GENERAL_SETTING_ANCHORS.autoSave]: null,
  [GENERAL_SETTING_ANCHORS.autoSaveDelay]: 'editor',
  [GENERAL_SETTING_ANCHORS.fontFamily]: 'editor',
  [GENERAL_SETTING_ANCHORS.editorWrap]: 'editor',
  [GENERAL_SETTING_ANCHORS.collapseUnchanged]: 'editor',
  [GENERAL_SETTING_ANCHORS.diffView]: 'editor',
  [GENERAL_SETTING_ANCHORS.diffWhitespace]: 'editor',
  [GENERAL_SETTING_ANCHORS.diffWrap]: 'editor',
  [GENERAL_SETTING_ANCHORS.diffTree]: 'editor',
  [GENERAL_SETTING_ANCHORS.minimap]: 'editor',
  [GENERAL_SETTING_ANCHORS.spellcheck]: 'editor',
  [GENERAL_SETTING_ANCHORS.reviewNotes]: 'editor',
  'general-editor-settings': 'editor'
}

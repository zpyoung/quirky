const RECORD_KINDS = {
  issue: 'Issue',
  decision: 'Decision',
  view: 'Saved view',
  run: 'Pipeline run',
  output: 'Pipeline output'
}

export const recordKind = (type) => RECORD_KINDS[type] ?? 'Record from another plugin'

const PICKED_KINDS = {
  page: 'Link',
  chat: 'Part of a chat',
  terminal: 'Terminal output',
  artifact: 'Artifact'
}

export const pickedKind = ({ kind, type }) => PICKED_KINDS[kind] ?? recordKind(type)

/** A saved source that its host or its plugin opens. */
export const isOrigin = ({ source }) => ['chat', 'artifact', 'record'].includes(source.kind)

/** Why a saved chat, artifact or record did not open. */
export const ORIGIN_PROBLEMS = {
  missing: "This isn't there any more.",
  changed: 'This changed after it was saved.',
  unsupported: "This can't be opened from here."
}

/** What the user should know before they decide whether to keep a copy of the text. */
export function copyHint({ source }) {
  switch (source.kind) {
    case 'terminal':
      return 'Nothing leads back to terminal output. It can only be saved as a copy.'
    case 'chat':
      return 'Without a copy, only a link to the chat is saved. The chat can be deleted later.'
    default:
      return 'Without a copy, only the reference is saved.'
  }
}

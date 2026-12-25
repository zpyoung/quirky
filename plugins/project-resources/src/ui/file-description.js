const FILE_KINDS = {
  'project-path': { file: 'File in any checkout', folder: 'Folder in any checkout' },
  'workspace-path': { file: 'File in one checkout', folder: 'Folder in one checkout' },
  'external-item': { file: 'File outside the project', folder: 'Folder outside the project' }
}
const PATH_KINDS = { 'project-path': 'Project path', 'workspace-path': 'Workspace path' }

export const isFile = ({ source }) => Object.hasOwn(FILE_KINDS, source.kind)

export function fileKind({ source, scope }) {
  const { kind, item } = source
  if (!item) {
    return PATH_KINDS[kind]
  }
  // A plain folder has no checkouts to tell apart.
  if (kind !== 'external-item' && scope?.projectKey.startsWith('folder:')) {
    return { file: 'File', folder: 'Folder' }[item]
  }
  return FILE_KINDS[kind][item]
}

const PROBLEMS = {
  changed: 'This changed after it was saved.',
  'changed/lines': 'These lines changed after they were saved.',
  'changed/lines/gone': 'The file now ends before these lines.',
  'changed/replaced': 'Something else is there now.',
  'changed/outside': 'This path now leads outside its checkout.',
  missing: "This isn't there any more.",
  'missing/workspace': 'Its checkout was removed.',
  ambiguous: 'More than one checkout has this. Choose which one to open.',
  offline: "Its disk isn't connected or didn't answer.",
  unsupported: "This can't be opened from here.",
  'unsupported/remote': 'Its checkout is on another computer.',
  'unsupported/too_large': 'This file is too large to compare its lines.',
  'unsupported/secret': "This file may hold secrets, so its lines aren't compared."
}

/** What is wrong with a checked file, or null when nothing is. */
export function fileProblem({ state, reason, lines }) {
  const gone = reason === 'lines' && lines === null ? '/gone' : ''
  return PROBLEMS[`${state}/${reason}${gone}`] ?? PROBLEMS[state] ?? null
}

export function repairLabel({ repair, lines }) {
  switch (repair) {
    case 'accept':
      return lines ? 'Use the current lines' : 'Keep the whole file'
    case 'any_checkout':
      return 'Use any checkout'
    case 'choose':
      return 'Choose again'
    case 'retry':
      return 'Check again'
    default:
      return null
  }
}

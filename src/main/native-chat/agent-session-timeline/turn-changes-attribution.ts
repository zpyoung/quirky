import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import type { TurnChangesFile } from '../../../shared/agent-session-journal-v1-items'
import { CHANGE_IMPACT_TOOL_NAMES } from '../../../shared/harness-bridge/change-impact-contract'
import { LANGUAGE_TOOL_NAMES } from '../../../shared/harness-bridge/language-tools-contract'
import { PROJECT_KNOWLEDGE_TOOL_NAME } from '../../../shared/harness-bridge/project-knowledge-contract'
import { GRANTED_READ_PREFIX } from '../../../shared/harness-bridge/tool-selection-contract'
import { isReadOnlyShellCommand } from './read-only-shell-command'
import { shellCommandOf } from './test-result-derivation'
import { editedPathsOfItem, editToolFiles, isEditToolName } from './turn-edit-tool-paths'

const READ_ONLY_TOOL_NAMES = new Set<string>([
  'askuserquestion',
  'enterplanmode',
  'exitplanmode',
  'find',
  'glob',
  'grep',
  'ls',
  'read',
  'skill',
  'think',
  'todoread',
  'todowrite',
  'toolsearch',
  'view',
  'web_fetch',
  'web_search',
  'webfetch',
  'websearch',
  // What Quirky's own Pi extension adds.
  'present',
  'quirky_find_tools',
  'quirky_recall_output',
  PROJECT_KNOWLEDGE_TOOL_NAME,
  ...LANGUAGE_TOOL_NAMES,
  ...CHANGE_IMPACT_TOOL_NAMES
])

const GIT_INVOCATION = /(?:^|[\s;&|(/])git(?=\s)/

/** What a turn's own rows say about which files it may have written. */
export type TurnWriteEvidence = {
  /** Paths the turn's edit tools and diffs name, as written by the agent. */
  editedPaths: string[]
  /** A call ran that can write files no edit tool names: a shell command not known to only read,
   *  a tool this host cannot classify, or an edit whose paths it cannot read. */
  writesBeyondEditTools: boolean
  /** One of those shell commands runs git, so the turn may have moved HEAD itself. */
  mayMoveHead: boolean
}

function onlyReads(tool: string): boolean {
  return READ_ONLY_TOOL_NAMES.has(tool.toLowerCase()) || tool.startsWith(GRANTED_READ_PREFIX)
}

/** Reads the write evidence from every row the turn owns. */
export function turnWriteEvidence(items: readonly AgentJournalItemBody[]): TurnWriteEvidence {
  const evidence: TurnWriteEvidence = {
    editedPaths: [],
    writesBeyondEditTools: false,
    mayMoveHead: false
  }
  for (const body of items) {
    const edited = editedPathsOfItem(body)
    if (edited.length > 0) {
      evidence.editedPaths.push(...edited)
      continue
    }
    if (body.kind === 'diff') {
      // a row an older build wrote names only how many files changed
      evidence.writesBeyondEditTools = true
      continue
    }
    if (body.kind !== 'tool-call') {
      continue
    }
    if (isEditToolName(body.name)) {
      // a completed edit whose path this host cannot read still wrote something
      evidence.writesBeyondEditTools ||= body.state === 'completed'
      continue
    }
    if (onlyReads(body.name)) {
      continue
    }
    const command = shellCommandOf(body)
    if (command !== null && isReadOnlyShellCommand(command)) {
      continue
    }
    evidence.writesBeyondEditTools = true
    evidence.mayMoveHead ||= command !== null && GIT_INVOCATION.test(command)
  }
  return evidence
}

/** Whether any command tool ran in the turn, however it ended. */
export function turnRanCommand(items: readonly AgentJournalItemBody[]): boolean {
  return items.some((body) => body.kind === 'tool-call' && shellCommandOf(body) !== null)
}

/**
 * Narrows the files two whole-workspace snapshots differ in to the ones this turn plausibly
 * changed, because a worktree shared with other sessions changes under the turn too. A file an
 * edit tool named always stays. Without a call that can write beyond edit tools nothing else does,
 * so a read-only turn lists nothing. Otherwise a file stays unless HEAD moved during the turn,
 * the turn ran no git itself, and the move is what changed it.
 *
 * `roots` are the workspace directory spellings an agent may have named paths under (the
 * directory and its realpath); `headChanges` holds both paths of each file the HEAD move changed.
 */
export function attributeTurnChanges(
  files: readonly TurnChangesFile[],
  evidence: TurnWriteEvidence,
  roots: readonly string[],
  headChanges: ReadonlySet<string>
): TurnChangesFile[] {
  const edited = new Set(
    roots.flatMap((root) => editToolFiles(evidence.editedPaths, root).map((file) => file.path))
  )
  return files.filter((file) => {
    if (edited.has(file.path) || (file.oldPath !== undefined && edited.has(file.oldPath))) {
      return true
    }
    if (!evidence.writesBeyondEditTools) {
      return false
    }
    return evidence.mayMoveHead || !headChanges.has(file.path)
  })
}

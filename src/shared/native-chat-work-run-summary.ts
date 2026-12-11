// A work run's one-line summary, counted from the same steps its rail draws, so the counts and
// the category dots can never disagree with what opens under them.

import {
  categorizeNativeChatTool,
  type NativeChatToolCategory
} from './fork-native-chat-coloring/native-chat-tool-category'
import { toolFilePath } from './native-chat-tool-summary'
import {
  nativeChatWorkRunStepFailed,
  nativeChatWorkRunStepRunning,
  type NativeChatWorkRunStep
} from './native-chat-work-run-steps'

export type NativeChatWorkRunSummary = {
  thoughts: number
  skills: number
  allowed: number
  denied: number
  /** Answered approvals whose option names neither allow nor deny. */
  decided: number
  /** Approvals withdrawn without an answer. */
  cancelled: number
  commands: number
  reads: number
  searches: number
  fetches: number
  /** Calls no shared category claims: counted, but neutral and without a glyph. */
  otherTools: number
  /** Distinct files edited, by path. */
  editedFiles: number
  /** Edits that name no path, counted as operations. */
  editOperations: number
  failed: number
  /** Steps still running; never counted among the finished. */
  running: number
  /** Each tool category the run's finished calls use, once, in the order first used, so every
   *  dot has a count beside it. */
  categories: NativeChatToolCategory[]
}

/**
 * Counts a run's steps. A live run counts only finished steps, and draws dots only for them, so
 * its line never repeats the step in progress as done. Commands count per call, edits by distinct known path, and edits without
 * a path as operations; thoughts, skills and permission decisions count apart from calls.
 */
export function summarizeNativeChatWorkRun(
  steps: readonly NativeChatWorkRunStep[]
): NativeChatWorkRunSummary {
  const summary: NativeChatWorkRunSummary = {
    thoughts: 0,
    skills: 0,
    allowed: 0,
    denied: 0,
    decided: 0,
    cancelled: 0,
    commands: 0,
    reads: 0,
    searches: 0,
    fetches: 0,
    otherTools: 0,
    editedFiles: 0,
    editOperations: 0,
    failed: 0,
    running: 0,
    categories: []
  }
  const editedPaths = new Set<string>()
  for (const step of steps) {
    if (nativeChatWorkRunStepRunning(step)) {
      summary.running += 1
      continue
    }
    if (step.kind === 'tool') {
      const category = categorizeNativeChatTool(step.name)
      if (category && !summary.categories.includes(category)) {
        summary.categories.push(category)
      }
    }
    if (nativeChatWorkRunStepFailed(step)) {
      summary.failed += 1
    }
    switch (step.kind) {
      case 'thought':
        summary.thoughts += 1
        break
      case 'skill':
        summary.skills += 1
        break
      case 'approval':
        if (step.decision === 'allowed') {
          summary.allowed += 1
        } else if (step.decision === 'denied') {
          summary.denied += 1
        } else if (step.decision === 'cancelled') {
          summary.cancelled += 1
        } else {
          summary.decided += 1
        }
        break
      case 'tool':
        switch (categorizeNativeChatTool(step.name)) {
          case 'exec':
            summary.commands += 1
            break
          case 'read':
            summary.reads += 1
            break
          case 'search':
            summary.searches += 1
            break
          case 'net':
            summary.fetches += 1
            break
          case 'write': {
            const path = toolFilePath(step.input)
            if (path === null) {
              summary.editOperations += 1
            } else {
              editedPaths.add(path)
            }
            break
          }
          case null:
            summary.otherTools += 1
            break
        }
        break
    }
  }
  summary.editedFiles = editedPaths.size
  return summary
}

/** One phrase of a run's line; each client words it in its own language. */
export type NativeChatWorkRunPhrase =
  | 'thought'
  | 'ranCommands'
  | 'readFiles'
  | 'editedFiles'
  | 'madeEdits'
  | 'searched'
  | 'fetched'
  | 'usedTools'
  | 'usedSkills'
  | 'allowed'
  | 'denied'
  | 'decided'
  | 'cancelled'

/** The phrases a summary reads as, in a fixed order, each with its count. */
export function nativeChatWorkRunPhrases(
  summary: NativeChatWorkRunSummary
): { phrase: NativeChatWorkRunPhrase; count: number }[] {
  const all: [NativeChatWorkRunPhrase, number][] = [
    ['thought', summary.thoughts],
    ['usedSkills', summary.skills],
    ['readFiles', summary.reads],
    ['searched', summary.searches],
    ['editedFiles', summary.editedFiles],
    ['madeEdits', summary.editOperations],
    ['ranCommands', summary.commands],
    ['fetched', summary.fetches],
    ['usedTools', summary.otherTools],
    ['allowed', summary.allowed],
    ['denied', summary.denied],
    ['decided', summary.decided],
    ['cancelled', summary.cancelled]
  ]
  return all.flatMap(([phrase, count]) => (count > 0 ? [{ phrase, count }] : []))
}

/** English wording, shared by the phone and by tests; desktop routes the same keys through its
 *  translations. */
export function nativeChatWorkRunPhraseEnglish(
  phrase: NativeChatWorkRunPhrase,
  count: number
): string {
  const n = (one: string, many: string): string => `${count} ${count === 1 ? one : many}`
  switch (phrase) {
    case 'thought':
      return count === 1 ? 'thought' : `thought ${count} times`
    case 'ranCommands':
      return `ran ${n('command', 'commands')}`
    case 'readFiles':
      return `read ${n('file', 'files')}`
    case 'editedFiles':
      return `edited ${n('file', 'files')}`
    case 'madeEdits':
      return `made ${n('edit', 'edits')}`
    case 'searched':
      return `searched ${n('pattern', 'patterns')}`
    case 'fetched':
      return `fetched ${n('page', 'pages')}`
    case 'usedTools':
      return `used ${n('other tool', 'other tools')}`
    case 'usedSkills':
      return `used ${n('skill', 'skills')}`
    case 'allowed':
      return `allowed ${n('request', 'requests')}`
    case 'denied':
      return `denied ${n('request', 'requests')}`
    case 'decided':
      return `answered ${n('request', 'requests')}`
    case 'cancelled':
      return `cancelled ${n('request', 'requests')}`
  }
}

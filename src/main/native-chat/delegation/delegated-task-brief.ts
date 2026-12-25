// What a specialist is told. The rules here only explain what the host already holds it to.

import type { DelegatedTaskRequest } from '../../../shared/delegation/delegated-task'
import { clampUtf8TextPrefix } from '../../../shared/utf8-byte-limits'

/** What a review looks at, which its program can't work out without a shell. */
export type ReviewSubject = { title: string | null; files: readonly string[]; patch: string }

const PATCH_BYTES = 48 * 1024
const LISTED_FILES = 200
const VERDICT_LINES = /^\W*verdict\W+(accept|change)\b/gim

export function reviewVerdict(reply: string): 'accept' | 'change' | null {
  const said = [...reply.matchAll(VERDICT_LINES)].at(-1)?.[1]?.toLowerCase()
  return said === 'accept' || said === 'change' ? said : null
}

function subjectText({ title, files, patch }: ReviewSubject): string {
  const shown = clampUtf8TextPrefix(patch, PATCH_BYTES)
  return [
    title === null
      ? 'You review the uncommitted changes in the workspace.'
      : `You review the proposal “${title}”. Your workspace is a copy with it applied.`,
    `Changed files: ${files.slice(0, LISTED_FILES).join(', ') || 'none'}`,
    ...(shown === '' ? [] : [`\`\`\`diff\n${shown}\n\`\`\``]),
    ...(shown.length < patch.length ? ['The patch is cut here. Read the files for the rest.'] : [])
  ].join('\n\n')
}

export function delegatedTaskBrief(
  task: DelegatedTaskRequest,
  { tools, subject }: { tools: readonly string[]; subject: ReviewSubject | null }
): string {
  const { kind, question, deliverable, paths, minutes } = task
  return [
    'The lead agent of another chat delegated one bounded task to you. It stays responsible for the work; you answer it once.',
    question,
    `What to deliver: ${deliverable}`,
    ...(subject ? [subjectText(subject)] : []),
    [
      'Limits, which Quirky enforces:',
      `- You have ${minutes} minutes.`,
      `- Your tools: ${tools.join(', ')}. There is no shell.`,
      `- You may use ${paths.length === 0 ? 'the files of your workspace' : `only ${paths.join(', ')}`}.`,
      ...(kind === 'edit'
        ? [
            '- You work in a copy without Git history, installed packages or ignored files. Leave your changes in it: Quirky takes them from there and the lead decides about them.'
          ]
        : ['- You can’t change anything.'])
    ].join('\n'),
    kind === 'review'
      ? 'You did not write what you review. Judge it on what you read, name each file and line your findings rest on, and end with one line: “Verdict: accept” or “Verdict: change”.'
      : 'Name the files and lines your answer rests on, and say what you could not check.'
  ].join('\n\n')
}

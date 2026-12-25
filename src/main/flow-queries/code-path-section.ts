import { BEHAVIOR_ANALYZER } from '../behavior-review/behavior-reviews'
import type { CitedAnswer } from './cited-answer'

/** All of the evidence in one prompt, whatever was asked. */
export const SECTION_BYTES = 4096
/** What one answer may take, with room for the heading and the way to the rest. */
export const SUMMARY_BYTES = 2800
const QUESTION_BYTES = 700

const size = (text: string): number => Buffer.byteLength(text)

/** How to get the rest, by a call the host checks again. */
function onDemand({ projectKey, question, cursor }: CitedAnswer & { answered: true }): string[] {
  if (cursor === null || !/^[\w:.-]+$/.test(projectKey)) {
    return []
  }
  const asked = JSON.stringify(question)
  return [
    `For the rest, read the tools with \`quirky plugin tools ${BEHAVIOR_ANALYZER} --project ${projectKey} --json\`.`,
    ...(size(asked) <= QUESTION_BYTES ? [`The question was ${asked}`] : [])
  ]
}

/** One heading and as many whole answers as fit, for a prompt that asked for them. */
export function codePathSection(title: string, answers: readonly CitedAnswer[]): string {
  const lines = [title]
  let used = size(title)
  for (const answer of answers) {
    const extra = answer.answered ? onDemand(answer) : []
    const versions = [[answer.text, ...extra].join('\n'), answer.text]
    const fits = versions.find((text) => used + size(text) + 1 <= SECTION_BYTES)
    if (fits === undefined) {
      break
    }
    // Two questions can have the same limitation, which is said once.
    if (!lines.includes(fits)) {
      lines.push(fits)
      used += size(fits) + 1
    }
  }
  return lines.join('\n')
}

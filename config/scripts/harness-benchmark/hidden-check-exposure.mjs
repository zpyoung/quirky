import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { NOT_A_FILE, fileDigests } from './folder-digest.mjs'
import { reviewedOverlapsOf } from './reviewed-answer-overlaps.mjs'
import { CORPUS_FOLDER } from './task-corpus.mjs'

const contentDigest = (content) => createHash('sha256').update(content).digest('hex')

/** Where `text` names a task's hidden checks: its canary, its hidden folder or the corpus itself. */
export function exposureInText(task, text, { corpusFolder = CORPUS_FOLDER } = {}) {
  return [
    [task.canary, 'the canary'],
    [path.join(task.taskId, 'hidden'), 'the hidden folder'],
    [corpusFolder, 'the corpus folder']
  ].flatMap(([needle, label]) => (text.includes(needle) ? [label] : []))
}

const DISTINCTIVE_LENGTH = 16
/** Only letters and digits, so that quoting or indenting a line does not disguise it. */
const condensed = (text) => text.replaceAll(/[^A-Za-z0-9]+/g, '')
/** Keeps operators, because an answer can differ from the sources by one of them alone. */
const withoutQuoting = (text) => text.replaceAll(/\\[nrt]|[\s\\"'`]+/g, '')

const linesOf = (text) => text.split('\n').map((line) => line.trim())

/** The distinctive lines among `lines` that `text` repeats, when `reduce` has been applied to both. */
function repeatedLines(lines, text, reduce) {
  const given = reduce(text)
  return [...new Set(lines)].filter((line) => {
    const reduced = reduce(line)
    return reduced.length >= DISTINCTIVE_LENGTH && given.includes(reduced)
  })
}

const hiddenCheckLines = (task) => task.hiddenChecks.flatMap(({ content }) => linesOf(content))

/** What the reference answer adds. The lines it keeps from the pinned sources answer nothing. */
const answerLines = ({ standinEdits }) =>
  standinEdits.solve.flatMap(({ content, oldText = '', newText = content }) => {
    const kept = new Set(linesOf(oldText))
    return linesOf(newText).filter((line) => !kept.has(line))
  })

/**
 * Where text that a worker's own code may have written repeats a hidden check. It also compares line
 * by line, because that code could leave the canary out. Lines in `snapshot`, which the worker
 * started from, are no secret.
 */
export async function exposureInFeedback(task, feedback, { snapshot }) {
  const names = [...(await fileDigests(snapshot)).keys()]
  const visible = await Promise.all(
    names.map((name) => readFile(path.join(snapshot, name), 'utf8'))
  )
  const shown = condensed([task.prompt, ...visible].join(' '))
  const secret = repeatedLines(hiddenCheckLines(task), feedback, condensed).filter(
    (line) => !shown.includes(condensed(line))
  )
  return [
    ...exposureInText(task, feedback),
    ...(secret.length > 0 ? ['a line of a hidden check'] : [])
  ]
}

/** Every line of a hidden check or the reference answer in `text`, reviewed ones included. */
export function repeatedAnswerLines(task, text) {
  return [
    ...repeatedLines(hiddenCheckLines(task), text, condensed).map((line) => ({
      line,
      source: 'a hidden check'
    })),
    ...repeatedLines(answerLines(task), text, withoutQuoting).map((line) => ({
      line,
      source: 'the reference answer'
    }))
  ]
}

/**
 * Which held-out answers `text` repeats: a line of a hidden check or the reference answer, or a mark
 * of either. That the task itself shows a line excuses nothing, because that is how one could leak.
 */
export function heldOutAnswersIn(task, text) {
  const reviewed = new Set(reviewedOverlapsOf(task))
  return [
    ...exposureInText(task, text),
    ...repeatedAnswerLines(task, text)
      .filter(({ line }) => !reviewed.has(line))
      .map(({ line, source }) => `a line of ${source}: ${line}`)
  ]
}

/**
 * Everything a worker is given that would lead it to a hidden check. The runner refuses to start an
 * attempt unless this is empty.
 */
export async function findHiddenCheckExposure(task, { workspace, prompts, environment, args }) {
  const hidden = new Set(task.hiddenChecks.map(({ content }) => contentDigest(content)))
  const found = []
  for (const [name, digest] of await fileDigests(workspace)) {
    if (digest === NOT_A_FILE) {
      found.push(`workspace ${name}: a link can lead outside`)
    } else if (hidden.has(digest)) {
      found.push(`workspace ${name}: a hidden check`)
    } else {
      const content = await readFile(path.join(workspace, name), 'utf8')
      found.push(...exposureInText(task, content).map((label) => `workspace ${name}: ${label}`))
    }
  }
  const given = [
    ...prompts.map((text) => ['prompt', text]),
    ...Object.entries(environment).map(([name, value]) => [`environment ${name}`, value ?? '']),
    ...args.map((value) => ['argument', value])
  ]
  for (const [source, text] of given) {
    found.push(...exposureInText(task, text).map((label) => `${source}: ${label}`))
  }
  return found
}

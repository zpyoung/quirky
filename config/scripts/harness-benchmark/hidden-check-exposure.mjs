import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { NOT_A_FILE, fileDigests } from './folder-digest.mjs'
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
  const given = condensed(feedback)
  const repeatsLine = task.hiddenChecks
    .flatMap(({ content }) => content.split('\n').map(condensed))
    .some(
      (line) => line.length >= DISTINCTIVE_LENGTH && given.includes(line) && !shown.includes(line)
    )
  return [...exposureInText(task, feedback), ...(repeatsLine ? ['a line of a hidden check'] : [])]
}

const PASSAGE_LENGTH = 32
/** Keeps operators, because an answer can differ from the sources by one of them alone. */
const withoutQuoting = (text) => text.replaceAll(/\\[nrt]|[\s\\"'`]+/g, '')

/** Every two lines in a row, because a line alone is often boilerplate that the sources hold too. */
function passagesOf(text) {
  const lines = text.split('\n').map(withoutQuoting).filter(Boolean)
  return lines.length < 2 ? lines : lines.slice(1).map((line, index) => lines[index] + line)
}

/** Whether `text` repeats a passage of `contents` that is not in `shown` anyway. */
function repeatsPassage(contents, { text, shown }) {
  const given = withoutQuoting(text)
  const excused = shown.map(withoutQuoting)
  return contents
    .flatMap(passagesOf)
    .some(
      (passage) =>
        passage.length >= PASSAGE_LENGTH &&
        given.includes(passage) &&
        !excused.some((other) => other.includes(passage))
    )
}

/**
 * Which held-out answers `text` repeats: a hidden check, the reference answer or a mark of either.
 * What the task itself shows a worker is no secret. The pinned sources are not excused.
 */
export function heldOutAnswersIn(task, text) {
  const { solve } = task.standinEdits
  const shown = [
    task.prompt,
    ...[...task.publicChecks, ...task.starter].map(({ content }) => content),
    ...solve.flatMap(({ oldText }) => (oldText ? [oldText] : []))
  ]
  const checks = task.hiddenChecks.map(({ content }) => content)
  const answers = solve.map(({ content, newText }) => newText ?? content)
  return [
    ...exposureInText(task, text),
    ...(repeatsPassage(checks, { text, shown }) ? ['a passage of a hidden check'] : []),
    ...(repeatsPassage(answers, { text, shown }) ? ['a passage of the reference answer'] : [])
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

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

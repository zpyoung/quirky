import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { readProbeLog } from './probe-run.mjs'

export const works = () => ({ status: 'works' })
export const doesNotWork = (expected, actual) => ({ status: 'does-not-work', expected, actual })

/** Every tool result a recorded request carries back to the model. */
const toolResults = (request) =>
  request.body.messages
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .filter((block) => block.type === 'tool_result')

const edit = (id, file, oldText, newText) => ({
  id,
  name: 'edit',
  input: { path: file, edits: [{ oldText, newText }] }
})
const write = (id, file, content) => ({ id, name: 'write', input: { path: file, content } })

function writeFiles(directory, files) {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(directory, name), content)
  }
}

/** True when each file holds exactly these bytes, or does not exist where the content is null. */
function filesHold(directory, files) {
  return Object.entries(files).every(([name, content]) => {
    const file = path.join(directory, name)
    return content === null
      ? !existsSync(file)
      : existsSync(file) && readFileSync(file).equals(Buffer.from(content))
  })
}

const BATCH_REPEATS = 20
// CRLF and no final newline, so a saved copy that was normalized as text cannot match
const batchContent = (alpha, beta) => `alpha ${alpha};\r\nbeta ${beta};\r\nlast line`

function saveScript() {
  const messages = [
    [
      edit('existing', 'existing.txt', 'two', 'three'),
      write('created', 'created.txt', 'created\n'),
      write('overwritten', 'overwritten.txt', 'replaced\n')
    ]
  ]
  const saves = [
    {
      id: 'existing',
      content: 'one\ntwo\n',
      after: 'one\nthree\n',
      label: 'the edit of an existing file'
    },
    { id: 'created', content: null, after: 'created\n', label: 'the write of a new file' },
    { id: 'overwritten', content: 'old\n', after: 'replaced\n', label: 'the overwrite' }
  ]
  for (let round = 0; round < BATCH_REPEATS; round += 1) {
    const alpha = `alpha-${round}`
    const beta = `beta-${round}`
    messages.push([
      edit(alpha, 'batch.txt', `alpha ${round};`, `alpha ${round + 1};`),
      edit(beta, 'batch.txt', `beta ${round};`, `beta ${round + 1};`)
    ])
    const label = `edit of repeat ${round + 1} of the two-edit message`
    saves.push(
      {
        id: alpha,
        content: batchContent(round, round),
        after: batchContent(round + 1, round),
        label: `the first ${label}`
      },
      {
        id: beta,
        content: batchContent(round + 1, round),
        after: batchContent(round + 1, round + 1),
        label: `the second ${label}`
      }
    )
  }
  return { messages, saves }
}

const saveBeforeEdit = {
  id: 'save-before-edit',
  title: 'Save before edit',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    writeFiles(projectDir, {
      'existing.txt': 'one\ntwo\n',
      'overwritten.txt': 'old\n',
      'batch.txt': batchContent(0, 0)
    })
    const { messages, saves } = saveScript()
    const standin = await context.startStandin(({ index }) =>
      index < messages.length ? { toolCalls: messages[index] } : { text: 'done' }
    )
    const piBolt = await context.startPiBolt({ standin, config: { saveBeforeEdit: true } })
    await piBolt.prompt('change the files')

    const applied = filesHold(projectDir, {
      'existing.txt': 'one\nthree\n',
      'created.txt': 'created\n',
      'overwritten.txt': 'replaced\n',
      'batch.txt': batchContent(BATCH_REPEATS, BATCH_REPEATS)
    })
    if (!applied) {
      return doesNotWork(
        'every scripted edit and write reaches its file',
        'at least one file did not end with the scripted bytes'
      )
    }
    const log = readProbeLog(logFile)
    const saved = log.filter((entry) => entry.type === 'saved')
    const savedAfter = log.filter((entry) => entry.type === 'saved-after')
    const differs = (copy, id, content) =>
      copy?.toolCallId !== id ||
      copy.bytes !== (content === null ? null : Buffer.from(content).toString('base64'))
    const wrong = saves.find(({ id, content }, position) => differs(saved[position], id, content))
    if (wrong) {
      return doesNotWork(
        'the exact bytes of each file are saved before every edit and write',
        `the copy for ${wrong.label} was missing, out of order or different from the file`
      )
    }
    const wrongAfter = saves.find(({ id, after }, position) =>
      differs(savedAfter[position], id, after)
    )
    if (wrongAfter) {
      return doesNotWork(
        'the exact bytes of each file are saved after every edit and write',
        `the later copy for ${wrongAfter.label} was missing, out of order or different from the file`
      )
    }
    return saved.length === saves.length && savedAfter.length === saves.length
      ? works()
      : doesNotWork('one copy before and one after each edit and write', 'there were extra copies')
  }
}

const BLOCK_REASON = 'the probe does not allow this change'

const blockEdit = {
  id: 'block-edit',
  title: 'Block an edit',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    const before = { 'edited.txt': 'original\n', 'overwritten.txt': 'original\n' }
    writeFiles(projectDir, before)
    const toolCalls = [
      edit('edit', 'edited.txt', 'original', 'changed'),
      write('overwrite', 'overwritten.txt', 'changed\n'),
      write('create', 'created.txt', 'changed\n')
    ]
    const standin = await context.startStandin(({ index }) =>
      index === 0 ? { toolCalls } : { text: 'done' }
    )
    const piBolt = await context.startPiBolt({ standin, config: { blockEdits: BLOCK_REASON } })
    await piBolt.prompt('change the files')

    if (!filesHold(projectDir, { ...before, 'created.txt': null })) {
      return doesNotWork(
        'blocked edits and writes leave the disk untouched',
        'a blocked edit or write still changed a file'
      )
    }
    const blocked = readProbeLog(logFile).filter((entry) => entry.type === 'blocked')
    if (blocked.length !== toolCalls.length) {
      return doesNotWork(
        'the extension is asked before every edit and write',
        `it was asked about ${blocked.length} of ${toolCalls.length}`
      )
    }
    const results = standin.requests[1] ? toolResults(standin.requests[1]) : []
    const told = results.filter(
      (result) => result.is_error && JSON.stringify(result.content).includes(BLOCK_REASON)
    )
    return told.length === toolCalls.length
      ? works()
      : doesNotWork(
          'the model is told why each call was blocked',
          `it was told about ${told.length} of ${toolCalls.length}`
        )
  }
}

const brokenExtension = {
  id: 'broken-extension',
  title: 'Broken extension',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    const before = { 'guarded.txt': 'original\n' }
    writeFiles(projectDir, before)
    const standin = await context.startStandin(({ index }) =>
      index === 0
        ? { toolCalls: [edit('guarded', 'guarded.txt', 'original', 'changed')] }
        : { text: 'done' }
    )
    const piBolt = await context.startPiBolt({ standin, config: { breakHooks: true } })
    await piBolt.prompt('change the file')

    const threw = new Set(
      readProbeLog(logFile)
        .filter((entry) => entry.type === 'threw')
        .map((entry) => entry.hook)
    )
    if (standin.requests.length === 0) {
      return doesNotWork(
        'a request still goes out when the extension fails before it',
        'no request reached the model'
      )
    }
    if (!threw.has('before_provider_request') || !threw.has('tool_call')) {
      return doesNotWork(
        'pi-bolt runs the extension before a request and before an edit',
        'at least one of the two was never run, so its error was not tested'
      )
    }
    if (!filesHold(projectDir, before)) {
      return doesNotWork(
        'an error in the extension before an edit stops the edit',
        'the file was changed anyway'
      )
    }
    const [result] = standin.requests[1] ? toolResults(standin.requests[1]) : []
    return result?.is_error
      ? works()
      : doesNotWork('the chat goes on and reports the stopped edit', 'no failed result was sent')
  }
}

const SHORTENED = 'output shortened by the probe'
const ORIGINAL_MARKER = 'probe-original-line'

const trimOutput = {
  id: 'trim-output',
  title: 'Trim output',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    const lines = Array.from({ length: 50 }, (_, line) => `${ORIGINAL_MARKER} ${line}`)
    writeFiles(projectDir, { 'long.txt': lines.join('\n') })
    const standin = await context.startStandin(({ index }) =>
      index === 0
        ? { toolCalls: [{ name: 'read', input: { path: 'long.txt' } }] }
        : { text: 'done' }
    )
    const piBolt = await context.startPiBolt({ standin, config: { trimOutput: SHORTENED } })
    await piBolt.prompt('read the file')
    await piBolt.prompt('carry on')

    const seen = readProbeLog(logFile).find((entry) => entry.type === 'trimmed')
    if (!seen?.original.includes(lines.at(-1))) {
      return doesNotWork(
        'the extension receives the full output to shorten',
        'it did not receive the full output'
      )
    }
    const later = standin.requests.slice(1)
    if (standin.requests.some(({ body }) => JSON.stringify(body).includes(ORIGINAL_MARKER))) {
      return doesNotWork(
        'the model receives only the shortened output',
        'the original output was sent to the model'
      )
    }
    const shortened = later.filter((request) =>
      JSON.stringify(toolResults(request)).includes(SHORTENED)
    )
    return later.length >= 2 && shortened.length === later.length
      ? works()
      : doesNotWork(
          'the shortened output is sent now and on the next message',
          'a later request did not carry it'
        )
  }
}

export const localEditChecks = [saveBeforeEdit, blockEdit, brokenExtension, trimOutput]

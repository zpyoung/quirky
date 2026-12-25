import { doesNotWork, hookGap, works } from './check-outcomes.mjs'
import { edit, filesHold, toolResults, writeFiles } from './local-edit-checks.mjs'
import { readProbeLog } from './probe-run.mjs'

const hookIds = (log, name) =>
  log.filter((entry) => entry.type === 'hook' && entry.name === name).map((e) => e.toolCallId)

const sameIds = (found, expected) =>
  JSON.stringify(found.toSorted()) === JSON.stringify(expected.toSorted())

const errorFlags = (entries, ids) =>
  ids.map((id) => entries.find(({ toolCallId }) => toolCallId === id)?.isError)

const toolAttribution = {
  id: 'tool-attribution',
  title: 'Tool call attribution',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    writeFiles(projectDir, { 'same.txt': 'same\n' })
    const read = (id, file) => ({ id, name: 'read', input: { path: file } })
    // two identical calls can only be told apart by id
    const ran = [read('first', 'same.txt'), read('second', 'same.txt'), read('gone', 'gone.txt')]
    const calls = [...ran, { id: 'unknown', name: 'probe_unknown_tool', input: {} }]
    const standin = await context.startStandin(({ index }) =>
      index === 0 ? { toolCalls: calls } : { text: 'done' }
    )
    const piBolt = await context.startPiBolt({ standin, config: { observeHooks: true } })
    const { events } = await piBolt.prompt('read the files')

    const log = readProbeLog(logFile)
    const gap = hookGap(log, ['tool_execution_start', 'tool_call', 'tool_execution_end'])
    if (gap) {
      return gap
    }
    const allIds = calls.map(({ id }) => id)
    const ranIds = ran.map(({ id }) => id)
    if (!sameIds(hookIds(log, 'tool_call'), ranIds)) {
      return doesNotWork(
        'tool_call runs once per call, with the id the model gave it',
        'an id was missing, repeated or different'
      )
    }
    const ended = log.filter(({ name }) => name === 'tool_execution_end')
    if (!sameIds(hookIds(log, 'tool_execution_end'), allIds)) {
      return doesNotWork(
        'every call has one completion event with the same id, even an unknown tool',
        'an id was missing, repeated or different'
      )
    }
    const failed = JSON.stringify([false, false, true, true])
    if (JSON.stringify(errorFlags(ended, allIds)) !== failed) {
      return doesNotWork(
        'the completion event says which calls failed',
        'at least one call had the wrong outcome'
      )
    }
    const overRpc = events.filter(({ type }) => type === 'tool_execution_end')
    return JSON.stringify(errorFlags(overRpc, allIds)) === failed
      ? works()
      : doesNotWork('RPC reports the same outcome for each id', 'at least one differed')
  }
}

const ROUNDS = 5
const SHARED_EDITS = 6
const OTHER_FILES = 4
const sharedText = (round) =>
  Array.from({ length: SHARED_EDITS }, (_, line) => `line ${line} is ${round};\n`).join('')

const parallelEdits = {
  id: 'parallel-edits',
  title: 'Parallel edits',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    const others = Array.from({ length: OTHER_FILES }, (_, file) => `other-${file}.txt`)
    const filesAt = (round) => ({
      'shared.txt': sharedText(round),
      ...Object.fromEntries(others.map((name) => [name, `${name} is ${round};\n`]))
    })
    writeFiles(projectDir, filesAt(0))
    const messages = Array.from({ length: ROUNDS }, (_, round) => [
      ...Array.from({ length: SHARED_EDITS }, (_unused, line) =>
        edit(
          `shared-${round}-${line}`,
          'shared.txt',
          `line ${line} is ${round};`,
          `line ${line} is ${round + 1};`
        )
      ),
      ...others.map((name) =>
        edit(`${name.slice(0, -4)}-${round}`, name, `is ${round};`, `is ${round + 1};`)
      )
    ])
    const standin = await context.startStandin(({ index }) =>
      index < messages.length ? { toolCalls: messages[index] } : { text: 'done' }
    )
    const piBolt = await context.startPiBolt({ standin, config: { observeHooks: true } })
    await piBolt.prompt('change the files')

    if (!filesHold(projectDir, filesAt(ROUNDS))) {
      return doesNotWork(
        'no edit is lost when one message holds many',
        'at least one edit did not reach its file'
      )
    }
    const answered = messages.every((calls, round) => {
      const results = toolResults(standin.requests[round + 1]).slice(-calls.length)
      return calls.every(({ id }, at) => results[at]?.tool_use_id === id && !results[at].is_error)
    })
    if (!answered) {
      return doesNotWork(
        'the model receives one result per edit, in the order it asked',
        'a result was missing, failed or out of order'
      )
    }
    const log = readProbeLog(logFile)
    const gap = hookGap(log, ['tool_call', 'tool_result'])
    if (gap) {
      return gap
    }
    const ids = messages.flat().map(({ id }) => id)
    return ['tool_call', 'tool_result'].every((name) => sameIds(hookIds(log, name), ids))
      ? works()
      : doesNotWork('each edit runs its hooks once', 'a hook was missed, repeated or misattributed')
  }
}

const BLOCK_REASON = 'the probe blocked this call'

const blockedCalls = {
  id: 'blocked-calls',
  title: 'Blocked calls',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    writeFiles(projectDir, { 'allowed.txt': 'before\n', 'blocked.txt': 'before\n' })
    const calls = [
      edit('blocked-edit', 'blocked.txt', 'before', 'after'),
      edit('allowed-edit', 'allowed.txt', 'before', 'after'),
      { id: 'blocked-shell', name: 'bash', input: { command: 'echo ran > shell.txt' } }
    ]
    const blockedIds = ['blocked-edit', 'blocked-shell']
    const standin = await context.startStandin(({ index }) =>
      index === 0 ? { toolCalls: calls } : { text: 'done' }
    )
    const piBolt = await context.startPiBolt({
      standin,
      config: { observeHooks: true, blockCalls: { ids: blockedIds, reason: BLOCK_REASON } }
    })
    const { events } = await piBolt.prompt('change the files')

    const log = readProbeLog(logFile)
    const gap = hookGap(log, ['tool_call'])
    if (gap) {
      return gap
    }
    if (!filesHold(projectDir, { 'blocked.txt': 'before\n', 'shell.txt': null })) {
      return doesNotWork('a blocked call does nothing', 'a blocked call still ran')
    }
    if (!filesHold(projectDir, { 'allowed.txt': 'after\n' })) {
      return doesNotWork('the other calls in the message still run', 'the allowed edit did not run')
    }
    const ended = events.filter(({ type }) => type === 'tool_execution_end')
    const ids = calls.map(({ id }) => id)
    if (JSON.stringify(errorFlags(ended, ids)) !== JSON.stringify([true, false, true])) {
      return doesNotWork(
        'each blocked call completes as an error under its own id',
        'a completion event was missing or had the wrong outcome'
      )
    }
    const withResult = hookIds(log, 'tool_result')
    // a build without tool_result can still guard calls, and parallel-edits reports the gap
    if (withResult.length > 0 && !sameIds(withResult, ['allowed-edit'])) {
      return doesNotWork(
        'tool_result runs once, and only for the call that ran',
        withResult.some((id) => blockedIds.includes(id))
          ? 'it ran for a blocked call'
          : 'it ran more than once'
      )
    }
    const told = toolResults(standin.requests[1])
      .filter(({ content }) => JSON.stringify(content).includes(BLOCK_REASON))
      .map((result) => result.tool_use_id)
    return sameIds(told, blockedIds)
      ? works()
      : doesNotWork('the model is told which calls were blocked', 'it was told about other calls')
  }
}

export const localToolCallChecks = [toolAttribution, parallelEdits, blockedCalls]

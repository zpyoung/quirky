import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { FOLDER_GRANT, grantIssuesPlugin } from './granted-plugin.mjs'
import { buildExtension, eventually, loadHost, openHost } from './harness-bridge-host.mjs'
import { readVersions } from './probe-run.mjs'

const call = (name, input) => ({ name, input })
const find = (query) => call('quirky_find_tools', { query })
const shell = (command) => call('bash', { command })
const READ = call('read', { path: 'notes.txt' })
const GREP = call('grep', { pattern: 'alpha' })
const WRITE = call('write', { path: 'new.txt', content: 'beta\n' })
const EDIT = call('edit', { path: 'notes.txt', edits: [{ oldText: 'alpha', newText: 'gamma' }] })

/**
 * The same work twice: what the model is told to call with every tool on, and with the module.
 * A turn is `{ task, calls }`; `selected` are the calls it takes with the module when they differ.
 */
const TASKS = [
  { name: 'no task chosen', turns: [{ task: 'all', calls: [READ, GREP] }] },
  { name: 'explore', turns: [{ task: 'explore', calls: [READ, GREP, READ] }] },
  { name: 'edit', turns: [{ task: 'edit', calls: [READ, EDIT, WRITE] }] },
  { name: 'verify', turns: [{ task: 'verify', calls: [shell('true'), READ] }] },
  { name: 'review', turns: [{ task: 'review', calls: [GREP, READ] }] },
  {
    name: 'edit, then a command that was held back',
    turns: [
      {
        task: 'edit',
        calls: [EDIT, shell('true')],
        selected: [EDIT, find('run a command'), shell('true')]
      }
    ]
  },
  {
    name: 'edit, then a held-back command the first search misses',
    turns: [
      {
        task: 'edit',
        calls: [EDIT, shell('true')],
        selected: [EDIT, find('reproduce the crash'), find('bash'), shell('true')]
      }
    ]
  },
  {
    name: 'explore, edit, then verify in one chat',
    turns: [
      { task: 'explore', calls: [READ, GREP] },
      { task: 'edit', calls: [EDIT] },
      { task: 'verify', calls: [shell('true')] }
    ]
  },
  {
    name: 'ten questions while exploring',
    turns: Array.from({ length: 10 }, () => ({ task: 'explore', calls: [READ] }))
  },
  {
    name: 'read a granted issue',
    // Without the module there is nothing to call, so this shows only what it costs.
    turns: [
      {
        task: 'explore',
        calls: [],
        selected: [find('show issue'), call('quirky__issues__show', { id: 'A-1' })]
      }
    ]
  }
]

/** How a provider takes a changed prompt or tool list in the middle of a chat. */
const PROVIDERS = [
  { name: 'sends the whole request again', compat: {} },
  {
    name: 'accepts changes in the conversation',
    compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true }
  }
]

const bytes = (value) => (value === undefined ? 0 : Buffer.byteLength(JSON.stringify(value)))

/** A request in the order a prompt cache reads it: tools, system prompt, then messages. */
function cacheBlocks({ tools = [], system = [], messages }) {
  const parts = [
    ...tools,
    ...(typeof system === 'string' ? [{ type: 'text', text: system }] : system),
    ...messages.flatMap(({ role, content }) =>
      (typeof content === 'string' ? [{ type: 'text', text: content }] : content).map((block) => ({
        role,
        ...block
      }))
    )
  ]
  return parts.map(({ cache_control: marked, ...block }) => ({
    text: JSON.stringify(block),
    marked: marked !== undefined
  }))
}

/** The bytes before the last cache mark of `previous` that `next` repeats unchanged. */
function reusableBytes(previous, next) {
  let at = 0
  let reusable = 0
  for (const [index, block] of cacheBlocks(previous).entries()) {
    if (cacheBlocks(next)[index]?.text !== block.text) {
      break
    }
    at += Buffer.byteLength(block.text)
    reusable = block.marked ? at : reusable
  }
  return reusable
}

const toolErrors = (body) =>
  body.messages.flatMap(({ content }) =>
    Array.isArray(content)
      ? content.filter((block) => block.type === 'tool_result' && block.is_error)
      : []
  )

/** The tools a request offers: its list, then what the conversation adds and takes away. */
function offeredTools({ tools = [], messages }) {
  const names = new Set(tools.filter((tool) => !tool.defer_loading).map(({ name }) => name))
  for (const { type, tool } of messages.flatMap(({ content }) => content)) {
    if (type === 'tool_addition') {
      names.add(tool.definition?.name ?? tool.name)
    } else if (type === 'tool_removal') {
      names.delete(tool.name)
    }
  }
  return names
}

/** Calls to a tool the model wasn't shown. One that is held back still runs, so no error shows it. */
function callsToUnlistedTools(bodies) {
  return bodies.slice(1).flatMap(({ messages }, index) => {
    const offered = offeredTools(bodies[index])
    const { content = [] } = messages.findLast(({ role }) => role === 'assistant') ?? {}
    return content.filter(({ type, name }) => type === 'tool_use' && !offered.has(name))
  }).length
}

function measured(bodies) {
  const errors = toolErrors(bodies.at(-1))
  const sum = (count) => bodies.reduce((total, body, index) => total + count(body, index), 0)
  const cacheable = sum((body) =>
    cacheBlocks(body).reduce((total, { text }) => total + Buffer.byteLength(text), 0)
  )
  const reusable = sum((body, index) => (index > 0 ? reusableBytes(bodies[index - 1], body) : 0))
  return {
    requests: bodies.length,
    firstRequest: {
      bytes: bytes(bodies[0]),
      toolBytes: bytes(bodies[0].tools),
      promptBytes: bytes(bodies[0].system)
    },
    allRequestBytes: sum(bytes),
    reusableBytes: reusable,
    newBytes: cacheable - reusable,
    callsThatFailed: errors.length,
    callsToUnlistedTools: callsToUnlistedTools(bodies)
  }
}

/** The command works once Quirky has answered the extension, so it is given until it does. */
const chooseTask = (chat, task) =>
  eventually(`the tools for ${task}`, async () => {
    const status = async () => (await chat.agentData('status:quirky:tool-selection'))?.head
    await chat.send(`/quirky-tools ${task}`, status)
    return (await status()).startsWith(`Tools for: ${task}.`)
  })

/** Runs the turns of one task in a chat of its own and returns the requests the model received. */
async function runTask(host, { command, extension, withModule, compat, turns }) {
  const issues = grantIssuesPlugin(host, [FOLDER_GRANT])
  let calls = []
  const chat = await openHost(host, {
    command,
    extension,
    capabilities: issues.capabilities,
    model: { compat },
    reply: () => (calls.length > 0 ? { toolCalls: [calls.shift()] } : { text: 'done' })
  })
  try {
    if (withModule) {
      await chat.decide('extension', { modules: ['tool-selection'], allowUntested: true })
    }
    // The chat's own folder has a random name, which would make two runs differ.
    const own = path.resolve(chat.extensionFile, '../../..')
    writeFileSync(path.join(own, 'project/notes.txt'), 'alpha\n')
    await chat.start()
    let current
    for (const [index, turn] of turns.entries()) {
      if (withModule && turn.task !== current) {
        current = turn.task
        await chooseTask(chat, current)
      }
      calls = [...((withModule && turn.selected) || turn.calls)]
      await chat.send(`question ${index + 1}`)
    }
    return chat.requests.map(({ body }) =>
      JSON.parse(JSON.stringify(body).replaceAll(own, '/chat'))
    )
  } finally {
    await chat.close()
  }
}

async function measureToolSelection(command) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-tool-measure-'))
  try {
    const host = await loadHost(folder)
    const extension = await buildExtension()
    const tasks = []
    for (const { name: provider, compat } of PROVIDERS) {
      for (const { name, turns } of TASKS) {
        const run = async (withModule) =>
          measured(await runTask(host, { command, extension, withModule, compat, turns }))
        tasks.push({
          provider,
          task: name,
          everyTool: await run(false),
          selected: await run(true)
        })
      }
    }
    const { piBoltVersion, piVersion, platform } = await readVersions(command)
    return {
      piBoltVersion,
      piVersion,
      platform,
      model: 'stand-in',
      notMeasured: [
        'which tool a real model picks, and how often it picks wrong',
        'whether a real model finishes a task as well with fewer tools',
        'tokens and cache reads as a provider bills them'
      ],
      tasks
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

const change = (before, after) =>
  `${before} → ${after} (${Math.round((after / before - 1) * 100)}%)`

function printMeasurements({ tasks, notMeasured }) {
  for (const provider of PROVIDERS) {
    console.log(`\nA provider that ${provider.name}:`)
    for (const { task, everyTool, selected } of tasks.filter((t) => t.provider === provider.name)) {
      console.log(
        [
          `  ${task}`,
          `requests ${everyTool.requests} → ${selected.requests}`,
          `first request ${change(everyTool.firstRequest.bytes, selected.firstRequest.bytes)} bytes`,
          `all ${change(everyTool.allRequestBytes, selected.allRequestBytes)}`,
          `not reusable ${change(everyTool.newBytes, selected.newBytes)}`,
          `calls to unlisted tools ${selected.callsToUnlistedTools}, failed ${everyTool.callsThatFailed} → ${selected.callsThatFailed}`
        ].join('\n    ')
      )
    }
  }
  console.log(`\nNot measured with a stand-in model: ${notMeasured.join('; ')}.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { save: { type: 'string' } }
  })
  if (!positionals[0]) {
    console.error('Usage: measure-tool-selection.mjs <pi-bolt program> [--save <folder>]')
    process.exit(2)
  }
  const measurements = await measureToolSelection(path.resolve(positionals[0]))
  printMeasurements(measurements)
  if (values.save) {
    const { piBoltVersion, platform } = measurements
    const file = path.join(path.resolve(values.save), `${piBoltVersion}-${platform}.json`)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(measurements, null, 2)}\n`)
  }
  const wrong = measurements.tasks.filter(
    ({ selected }) => selected.callsThatFailed > 0 || selected.callsToUnlistedTools > 0
  )
  process.exitCode = wrong.length === 0 ? 0 : 1
}

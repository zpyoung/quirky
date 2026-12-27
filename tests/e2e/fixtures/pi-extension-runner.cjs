'use strict'

// Runs a real Pi extension inside the Pi-Bolt stand-in: the hooks, tools and statuses Quirky's own
// extension uses, and nothing more of Pi.

const { pathToFileURL } = require('node:url')

/** The extension in `file`, or one that does nothing when there is none. `ownTools` names the tools
 *  the program itself starts with. */
async function runPiExtension(file, { sessionFile, entries, setStatus, ownTools, sessionReason }) {
  const listeners = new Map()
  const tools = new Map()
  let active = new Set(ownTools)
  const context = {
    sessionManager: {
      getSessionFile: () => sessionFile,
      getBranch: entries,
      getEntries: entries,
      getEntry: (id) => entries().find((entry) => entry.id === id),
      getLeafId: () => entries().at(-1)?.id ?? null
    },
    cwd: process.cwd(),
    ui: { setStatus }
  }
  let aborted = false
  context.abort = function () {
    aborted = true
  }
  const pi = {
    on: (name, listener) => listeners.set(name, [...(listeners.get(name) ?? []), listener]),
    registerCommand: () => {},
    registerTool(tool) {
      tools.set(tool.name, tool)
      active.add(tool.name)
    },
    getAllTools: () => [
      ...(ownTools ?? []).map((name) => ({
        name,
        sourceInfo: { source: 'builtin', path: `builtin:${name}` }
      })),
      ...[...tools.values()].map(({ name }) => ({
        name,
        sourceInfo: { source: 'extension', path: '' }
      }))
    ],
    getActiveTools: () => [...active],
    setActiveTools: (names) => {
      active = new Set(names)
    }
  }
  const emit = async (name, event = {}) => {
    if (name === 'agent_start') {
      aborted = false
    }
    for (const listener of listeners.get(name) ?? []) {
      await listener(event, context)
    }
  }
  if (file) {
    const { default: extension } = await import(pathToFileURL(file).href)
    await extension(pi)
    await emit('session_start', { reason: sessionReason ?? 'startup' })
  }
  return {
    emit,
    aborted() {
      return aborted
    },
    /** The messages of one model request, as the extension leaves them. */
    async messagesFor(sent) {
      let current = sent
      for (const listener of listeners.get('context') ?? []) {
        current = (await listener({ messages: current }, context))?.messages ?? current
      }
      return current
    },
    has: (name) => tools.has(name) && active.has(name),
    call: (name, toolCallId, args) =>
      tools.get(name).execute(toolCallId, args, undefined, undefined, context)
  }
}

module.exports = { runPiExtension }

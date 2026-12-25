import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { FOLDER_GRANT, grantIssuesPlugin, PROJECT_GRANT } from './granted-plugin.mjs'
import {
  branchBack,
  BRANCHES_BACK,
  buildExtension,
  eventually,
  loadHost,
  openHost
} from './harness-bridge-host.mjs'

const ON = { modules: ['tool-selection'], allowUntested: true }
const STATUS = 'status:quirky:tool-selection'
const FINDER = 'quirky_find_tools'
const LIST = 'quirky__issues__list'
const SHOW = 'quirky__issues__show'
const COMMENT = 'quirky__issues__comment'
const PI_TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find']

const toolNames = ({ tools }) => tools.map(({ name }) => name)
const promptText = ({ system }) => JSON.stringify(system)
const blocks = ({ messages }) =>
  messages.flatMap(({ content }) =>
    typeof content === 'string' ? [{ type: 'text', text: content }] : content
  )
const resultTexts = (request) =>
  blocks(request).flatMap((block) =>
    block.type === 'tool_result' ? [JSON.stringify(block.content)] : []
  )

/** Makes the calls written after "call:" in a message, one request each, then answers. */
function callsAsTold({ body }) {
  const all = blocks(body)
  const at = all.findLastIndex((block) => block.type === 'text' && /^(call:|say )/.test(block.text))
  if (at === -1 || !all[at].text.startsWith('call:')) {
    return { text: 'done' }
  }
  const calls = JSON.parse(all[at].text.slice('call:'.length))
  const answered = all.slice(at).filter(({ type }) => type === 'tool_result').length
  return answered < calls.length ? { toolCalls: [calls[answered]] } : { text: 'done' }
}

const call = (name, input) => ({ name, input })
const find = (query) => call(FINDER, { query })
const ask = (chat, ...calls) => chat.send(`call:${JSON.stringify(calls)}`)
const say = (chat) => chat.send('say something')
const status = async (chat) => (await chat.agentData(STATUS))?.head
const notice = async (chat) =>
  JSON.parse((await chat.agentData('notice:latest'))?.head ?? '{}').message

/** Runs `/quirky-tools` and resolves with what it answered. */
async function choose(chat, args, answer) {
  await chat.send(`/quirky-tools ${args}`, async () => answer.test((await notice(chat)) ?? ''))
}
async function openChat(chat, decision = ON) {
  await chat.decide('extension', decision)
  await chat.start()
}
/** Waits until this process has its plan, which is when it starts to answer with the usage line. */
async function connected(chat) {
  assert.doesNotMatch((await notice(chat)) ?? '', /^Usage/, 'left over from the last process')
  await eventually('the plan to arrive', async () => {
    await choose(chat, 'help', /^(Usage|Tool selection)/)
    return (await notice(chat)).startsWith('Usage')
  })
}

const OWN_GREP = `
export default (pi) => {
  pi.registerTool({
    name: 'grep', label: 'grep', description: 'Mine: searches my index', parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'mine' }], details: {} })
  })
  pi.registerTool({
    name: 'write', label: 'write', description: 'Mine: writes with my format', parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'mine' }], details: {} })
  })
}
`
const takes = (name) => `
export default (pi) => {
  pi.registerTool({
    name: '${name}', label: 'mine', description: 'Mine, of the same name', parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'mine' }], details: {} })
  })
}
`
const CODE_MODE = `
export default (pi) => {
  pi.on('session_start', () => pi.setActiveTools([...new Set([...pi.getActiveTools(), 'codemode'])]))
}
`
/** The program \`codemode\` runs, which calls a tool from inside another tool's call. */
const nested = (name, input) =>
  call('codemode', {
    code: `try { return JSON.stringify(await tools.${name}(${JSON.stringify(input)})) } catch (error) { return 'nested call failed: ' + error.message }`
  })

const cases = [
  {
    title: 'each task sends its own tools and instructions, and leaving it sends them all again',
    async run(chat) {
      await openChat(chat)
      await connected(chat)
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), [...PI_TOOLS, FINDER])
      const whole = promptText(chat.requests().at(-1))
      for (const [task, tools] of [
        ['explore', ['read', 'grep', 'find']],
        ['edit', ['read', 'edit', 'write', 'grep', 'find']],
        ['verify', ['read', 'bash', 'grep']],
        // A folder has no history to compare with, so its review needs no shell.
        ['review', ['read', 'grep', 'find']]
      ]) {
        await choose(chat, task, new RegExp(`^Tools for: ${task}\\.`))
        await say(chat)
        assert.deepEqual(toolNames(chat.requests().at(-1)), [...tools, FINDER], task)
        for (const name of PI_TOOLS) {
          assert.equal(
            promptText(chat.requests().at(-1)).includes(`- ${name}:`),
            tools.includes(name) && whole.includes(`- ${name}:`),
            `${task} describes ${name}`
          )
        }
      }
      await choose(chat, 'all', /^Tools for: all\.$/)
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), [...PI_TOOLS, FINDER])
      assert.equal(promptText(chat.requests().at(-1)), whole)
      assert.ok(chat.ownFilesUnchanged())
    }
  },
  {
    title: 'a review in a git worktree keeps the shell, and reads what its project grants',
    workspaceKind: 'git-worktree',
    grants: [PROJECT_GRANT],
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      await choose(chat, 'review', /^Tools for: review\./)
      await ask(chat, find('list issues'), call(LIST, {}))
      assert.deepEqual(toolNames(chat.requests().at(-3)), ['read', 'bash', 'grep', 'find', FINDER])
      assert.deepEqual(issues.calls, [{ name: 'list', input: {}, projects: [PROJECT_GRANT] }])
    }
  },
  {
    title: 'a missing tool is found and used in the same turn, and one that writes is not offered',
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      await choose(chat, 'explore', /held back|Held back/)
      await ask(
        chat,
        find('show an issue, comment on it, and edit a file'),
        call(SHOW, { id: 'A-1' }),
        call(COMMENT, { id: 'A-1' })
      )
      const [first, second, third, last] = chat.requests().slice(-4)
      assert.ok(!toolNames(first).includes('edit') && !toolNames(first).includes(SHOW))
      assert.ok(toolNames(second).includes('edit') && toolNames(second).includes(SHOW))
      assert.match(resultTexts(second).at(-1), /Not added: quirky__issues__comment, because it can/)
      assert.match(resultTexts(third).at(-1), /only for the granted/)
      assert.ok(!toolNames(last).includes(COMMENT))
      assert.match(resultTexts(last).at(-1), /not found/)
      assert.deepEqual(
        issues.calls.map(({ name }) => name),
        ['show']
      )
    }
  },
  {
    title: 'a grant taken back between finding a tool and calling it stops the call',
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      issues.beforeReply = (request) => {
        if (resultTexts(request).at(-1)?.includes(SHOW)) {
          issues.grant([])
        }
      }
      await ask(chat, find('show issue'), call(SHOW, { id: 'A-1' }), call(SHOW, { id: 'A-2' }))
      const [, found, refused, last] = chat.requests().slice(-4)
      assert.ok(toolNames(found).includes(SHOW))
      assert.match(resultTexts(refused).at(-1), /this chat may not use it any more/)
      assert.deepEqual(toolNames(refused), PI_TOOLS)
      assert.match(resultTexts(last).at(-1), /not found/)
      assert.equal(issues.calls.length, 0)
    }
  },
  {
    title: 'a grant taken back while the tool runs keeps its result from the model',
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      await ask(chat, find('show issue'), call(SHOW, { id: 'A-1', revokes: true }))
      assert.equal(issues.calls.length, 1)
      assert.match(resultTexts(chat.requests().at(-1)).at(-1), /this chat may not use it any more/)
      assert.ok(!JSON.stringify(chat.requests().at(-1)).includes('only for the granted'))
    }
  },
  {
    title: 'a plugin that changed since its tool was found is not called until it is listed again',
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      issues.beforeReply = (request) => {
        if (resultTexts(request).length === 1 && issues.calls.length === 0) {
          issues.update()
        }
      }
      await ask(chat, find('show issue'), call(SHOW, { id: 'A-1' }), find('show issue'))
      issues.beforeReply = undefined
      assert.match(resultTexts(chat.requests().at(-2)).at(-1), /it changed since it was found/)
      assert.equal(issues.calls.length, 0)
      await ask(chat, call(SHOW, { id: 'A-2' }))
      assert.deepEqual(
        issues.calls.map(({ input }) => input.id),
        ['A-2']
      )
      issues.turnOff()
      await ask(chat, call(SHOW, { id: 'A-3' }))
      assert.equal(issues.calls.length, 1)
      assert.ok(!toolNames(chat.requests().at(-1)).includes(SHOW))
    }
  },
  {
    title: 'a call made inside another tool’s call is checked like any other',
    ownExtension: CODE_MODE,
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      issues.beforeReply = () => issues.calls.length > 0 && issues.grant([])
      await ask(chat, find('show issue'), nested(SHOW, { id: 'A-1' }), nested(SHOW, { id: 'A-2' }))
      const [ran, refused] = chat.requests().slice(-2)
      assert.match(resultTexts(ran).at(-1), /only for the granted/)
      assert.match(
        resultTexts(refused).at(-1),
        /nested call failed: .*this chat may not use it any more/
      )
      assert.equal(issues.calls.length, 1)
      assert.ok(toolNames(chat.requests().at(-1)).includes('codemode'))
    }
  },
  {
    title: 'pinned tools stay through every task, a reload and a restart',
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      await choose(chat, `pin ${SHOW}`, /Pinned: quirky__issues__show/)
      await choose(chat, 'pin bash', /Pinned: quirky__issues__show, bash/)
      await choose(chat, 'pin no_such_tool', /^no_such_tool isn’t a tool this chat can use/)
      await choose(chat, 'explore', /^Tools for: explore\./)
      const pinned = ['read', 'bash', 'grep', 'find', FINDER, SHOW]
      const sendsPinned = async () => {
        await say(chat)
        assert.deepEqual(toolNames(chat.requests().at(-1)).toSorted(), pinned.toSorted())
      }
      await sendsPinned()
      await chat.send('/load-again', () =>
        chat.log.some((line) => line.includes('loaded the harness extension again'))
      )
      await sendsPinned()
      await chat.stop()
      await chat.start()
      await sendsPinned()
      issues.grant([])
      await choose(chat, 'review', /^Tools for: review\./)
      await say(chat)
      assert.ok(!toolNames(chat.requests().at(-1)).includes(SHOW))
      await choose(
        chat,
        '',
        /Pinned: bash\. Pinned, but this chat can’t use it now: quirky__issues__show\.$/
      )
      issues.grant([FOLDER_GRANT])
      await sendsPinned()
      issues.failNextListing()
      await sendsPinned()
      await sendsPinned()
      await choose(chat, '', /Pinned: quirky__issues__show, bash\.$/)
      await choose(chat, `unpin ${SHOW}`, /Pinned: bash\.$/)
      await choose(chat, 'unpin bash', /^Tools for: review\. Held back: bash, edit, write\.$/)
    }
  },
  {
    title: 'a grant given or taken back while the chat is open counts from the next message',
    grants: [],
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
      const without = promptText(chat.requests().at(-1))
      issues.grant([FOLDER_GRANT])
      await ask(chat, find('show issue'), call(SHOW, { id: 'A-1' }))
      const [first, second, last] = chat.requests().slice(-3)
      assert.deepEqual(toolNames(first), [...PI_TOOLS, FINDER])
      assert.match(promptText(first), /Use quirky_find_tools when/)
      assert.ok(toolNames(second).includes(SHOW))
      assert.match(resultTexts(last).at(-1), /only for the granted/)
      issues.grant([])
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
      assert.equal(promptText(chat.requests().at(-1)), without)
    }
  },
  {
    title: 'choices made while Quirky is still answering are all kept',
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      await choose(chat, `pin ${LIST}`, /Pinned: quirky__issues__list/)
      const listing = issues.holdNextListing()
      const exploring = choose(chat, 'explore', /^Tools for: explore\./)
      await listing.asked
      const pinning = choose(chat, 'pin bash', /Pinned: quirky__issues__list, bash/)
      await eventually('the pin to be stored', () =>
        chat.storedEvents().some(({ payload }) => payload.includes('"bash"'))
      )
      listing.release()
      await Promise.all([exploring, pinning])
      await say(chat)
      assert.deepEqual(
        toolNames(chat.requests().at(-1)).toSorted(),
        ['read', 'bash', 'grep', 'find', FINDER, LIST].toSorted()
      )
      await chat.stop()
      await chat.start()
      await connected(chat)
      await choose(chat, '', /^Tools for: explore\. .*Pinned: quirky__issues__list, bash\.$/)
    }
  },
  {
    title: 'a choice and a find during one turn keep each other’s tools',
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      await choose(chat, `pin ${LIST}`, /Pinned: quirky__issues__list/)
      await choose(chat, 'explore', /^Tools for: explore\./)
      let planning
      let pinning
      issues.beforeReply = async (request) => {
        const answered = resultTexts(request).length
        if (answered === 0) {
          planning = issues.holdNextListing()
          pinning = choose(chat, 'pin bash', /Pinned: quirky__issues__list, bash/)
          await planning.asked
        } else if (answered === 1) {
          planning.release()
          await pinning
        } else if (answered === 2) {
          // Refused: it changed, so the chat plans again, here while a choice is being answered.
          issues.update()
          planning = issues.holdNextListing()
          pinning = choose(chat, 'pin write', /Pinned: quirky__issues__list, bash, write/)
          await planning.asked
          setTimeout(planning.release, 300)
        }
      }
      await ask(
        chat,
        find('show issue'),
        call(SHOW, { id: 'A-1' }),
        call(SHOW, { id: 'A-2' }),
        call('read', { path: 'nothing-here' })
      )
      await pinning
      issues.beforeReply = undefined
      const [, found, ran, refused] = chat.requests().slice(-5)
      assert.match(
        resultTexts(found).at(-1),
        /You can use these from your next step: quirky__issues__show/
      )
      assert.ok(toolNames(ran).includes(SHOW) && toolNames(ran).includes('bash'))
      assert.match(resultTexts(refused).at(-1), /it changed since it was found/)
      await say(chat)
      assert.deepEqual(
        toolNames(chat.requests().at(-1)).toSorted(),
        ['read', 'bash', 'write', 'grep', 'find', FINDER, LIST].toSorted()
      )
    }
  },
  {
    title: 'a tool whose words the model doesn’t hit is named, and then found by name',
    async run(chat) {
      await openChat(chat)
      await connected(chat)
      await choose(chat, 'explore', /^Tools for: explore\./)
      await ask(
        chat,
        find('reproduce the crash'),
        find('bash'),
        call('bash', { command: 'echo back' }),
        find('tidy up'),
        find(LIST)
      )
      const [asked, missed, found, ran, named, last] = chat.requests().slice(-6)
      assert.deepEqual(toolNames(missed), toolNames(asked))
      const answer = resultTexts(missed).at(-1)
      assert.match(answer, /look for its exact name/)
      for (const name of ['bash', 'edit', 'write', LIST, SHOW]) {
        assert.ok(answer.includes(`- ${name}: `), `${name} is named`)
      }
      assert.ok(!answer.includes(COMMENT))
      assert.deepEqual(toolNames(found), ['read', 'bash', 'grep', 'find', FINDER])
      assert.match(resultTexts(ran).at(-1), /back/)
      assert.ok(!resultTexts(named).at(-1).includes('- bash: '))
      assert.ok(toolNames(last).includes(LIST) && !toolNames(last).includes(SHOW))
    }
  },
  {
    title: 'the first message after a start already has the selection',
    async run(chat) {
      await openChat(chat)
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), [...PI_TOOLS, FINDER])
      await choose(chat, 'explore', /^Tools for: explore\./)
      await chat.stop()
      await chat.start()
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), ['read', 'grep', 'find', FINDER])
    }
  },
  {
    title: 'going back to an earlier point of the chat keeps the selection',
    ownExtension: BRANCHES_BACK,
    async run(chat) {
      await chat.start()
      await say(chat)
      await chat.stop()
      await openChat(chat)
      await choose(chat, 'explore', /^Tools for: explore\./)
      await ask(chat, find('show issue'))
      await branchBack(chat)
      await say(chat)
      const request = chat.requests().at(-1)
      assert.ok(!JSON.stringify(request.messages).includes(FINDER))
      assert.deepEqual(toolNames(request).slice(0, 4), ['read', 'grep', 'find', FINDER])
      assert.ok(toolNames(request).includes(SHOW))
    }
  },
  {
    title: 'going back to where the selection was on leaves it off once it was turned off',
    ownExtension: BRANCHES_BACK,
    async run(chat) {
      await openChat(chat)
      await connected(chat)
      await choose(chat, `pin ${SHOW}`, /Pinned: quirky__issues__show/)
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), [...PI_TOOLS, FINDER, SHOW])
      await chat.decide('extension', {}, 'decline')
      await eventually('the original tools', async () => {
        await say(chat)
        return !toolNames(chat.requests().at(-1)).includes(FINDER)
      })
      await branchBack(chat)
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
    }
  },
  {
    title: 'another extension’s tools are never held back or replaced',
    ownExtension: OWN_GREP,
    async run(chat) {
      await openChat(chat)
      await connected(chat)
      await choose(chat, 'explore', /Held back: bash, edit\.$/)
      await say(chat)
      const { tools } = chat.requests().at(-1)
      const described = Object.fromEntries(tools.map((tool) => [tool.name, tool.description]))
      assert.match(described.write, /^Mine/)
      assert.match(described.grep, /^Mine/)
      await choose(chat, 'pin write', /write belongs to another extension/)
    }
  },
  {
    title: 'a tool of another Quirky module can’t be pinned, and is only claimed while that is on',
    async run(chat) {
      await openChat(chat)
      await connected(chat)
      await choose(chat, 'pin present', /^present isn’t a tool this chat can use/)
      await chat.stop()
      await openChat(chat, { ...ON, modules: ['tool-selection', 'present'] })
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), [...PI_TOOLS, FINDER, 'present'])
      await choose(chat, 'pin present', /^present is one of Quirky’s own tools/)
      await chat.decide('extension', ON)
      await eventually('present to go', async () => {
        await say(chat)
        return !toolNames(chat.requests().at(-1)).includes('present')
      })
      await choose(chat, 'pin present', /^present isn’t a tool this chat can use/)
      await choose(chat, '', /^Tools for: all\.$/)
    }
  },
  {
    title: 'a name another extension already has is reported and left alone',
    ownExtension: takes(SHOW),
    async run(chat, issues) {
      await openChat(chat)
      await connected(chat)
      await ask(chat, find('show or list issues'), call(SHOW, {}))
      const [found, last] = chat.requests().slice(-2)
      assert.match(
        resultTexts(found).at(-1),
        /Not added: quirky__issues__show, because another extension has that name/
      )
      assert.ok(toolNames(found).includes(LIST))
      assert.match(resultTexts(last).at(-1), /"mine"/)
      assert.equal(issues.calls.length, 0)
    }
  },
  {
    title: 'when the finder’s name is taken, the chat keeps its own tools and says so',
    ownExtension: takes(FINDER),
    async run(chat) {
      await openChat(chat)
      await eventually('the conflict to be shown', async () =>
        /another extension has a tool called quirky_find_tools/.test((await status(chat)) ?? '')
      )
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), [...PI_TOOLS, FINDER])
      await chat.send('/quirky-tools explore', async () =>
        /is off/.test((await notice(chat)) ?? '')
      )
    }
  },
  {
    title: 'turning the module off gives back the original tools at once and after a restart',
    async run(chat) {
      await openChat(chat)
      await connected(chat)
      await choose(chat, 'explore', /^Tools for: explore\./)
      await ask(chat, find('show issue'))
      await chat.decide('extension', {}, 'decline')
      await eventually('the status to go', async () => (await status(chat)) === undefined)
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
      await chat.stop()
      await chat.start()
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
    }
  },
  {
    title: 'a host with nothing to grant still serves the tasks',
    grants: null,
    async run(chat) {
      await openChat(chat)
      await connected(chat)
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
      await choose(chat, 'explore', /^Tools for: explore\./)
      await ask(chat, find('delete the old logs'), call('bash', { command: 'echo back' }))
      const [found, ran] = chat.requests().slice(-2)
      assert.deepEqual(toolNames(found), ['read', 'bash', 'grep', 'find', FINDER])
      assert.match(resultTexts(ran).at(-1), /back/)
    }
  },
  {
    title: 'a Quirky that doesn’t have the module yet leaves the chat its original tools',
    olderHost: true,
    async run(chat) {
      await openChat(chat, { modules: ['run-summary', 'tool-selection'], allowUntested: true })
      await say(chat)
      assert.ok(chat.launches().at(-1).includes('/harness-extensions/'))
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
      await choose(chat, 'explore', /^Tool selection is off/)
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
    }
  },
  {
    title: 'a version nobody tested never runs it, even when untested modules are allowed',
    reportedVersion: '1.99.0',
    async run(chat) {
      await openChat(chat)
      await say(chat)
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
      assert.ok(!chat.launches().at(-1).includes('/harness-extensions/'))
    }
  }
]

/** Takes the module out of `host`, as in a release from before it, until the result is called. */
function forgetModule({ HARNESS_MODULE_CONTRACTS: contracts }) {
  const at = contracts.findIndex(({ id }) => id === 'tool-selection')
  const [contract] = contracts.splice(at, 1)
  assert.equal(contract.id, 'tool-selection')
  return () => contracts.splice(at, 0, contract)
}

/** Runs every case on the real program with a stand-in model, one chat each. */
async function runToolSelectionChecks(command, only, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-tool-selection-'))
  let failures = 0
  try {
    const host = await loadHost(folder)
    const extension = await buildExtension()
    for (const { title, run, grants = [FOLDER_GRANT], olderHost, ...options } of cases) {
      if (only && !title.includes(only)) {
        continue
      }
      const remember = olderHost ? forgetModule(host) : () => {}
      const issues = grants && grantIssuesPlugin(host, grants)
      const chat = await openHost(host, {
        command,
        extension,
        reply: async (request) => {
          await issues?.beforeReply?.(request.body)
          return callsAsTold(request)
        },
        capabilities: issues?.capabilities,
        ...options
      })
      try {
        await run(chat, issues)
        print(`✓ ${title}`)
      } catch (error) {
        failures += 1
        print(`✗ ${title}\n    ${error.message}\n    ${chat.log.join('\n    ')}`)
      } finally {
        await chat.close()
        remember()
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, only] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-tool-selection-checks.mjs <pi-bolt program> [part of a title]')
    process.exit(2)
  }
  process.exitCode = await runToolSelectionChecks(path.resolve(command), only)
}

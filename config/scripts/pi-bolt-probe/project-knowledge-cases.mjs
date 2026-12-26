import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { plays } from './check-correction-cases.mjs'
import { FILES } from './check-plan-cases.mjs'
import { commitAll, eventually, loadHost } from './harness-bridge-host.mjs'
import { agentRequests, received } from './pinned-context-checks.mjs'
import { ask, blocks, callsAsTold } from './told-tool-calls.mjs'

export const TOOL = 'project_knowledge'
const BASIC = ['pinned-context', 'project-knowledge']
export const ON = { modules: BASIC, allowUntested: true }
const WITH_CHECKS = { modules: [...BASIC, 'check-plan'], allowUntested: true }
export const LESSON = 'retryImport must write fixed, or the importer loops for ever.'
export const ASKS = 'Why does retryImport loop in the importer?'
const REASONING = `First I wondered whether the importer was slow, then whether the network was, and in the end I settled on the loop, which nobody had looked at before today.`

const thinks = {
  start: { type: 'thinking', thinking: '', signature: '' },
  deltas: [
    { type: 'thinking_delta', thinking: REASONING },
    { type: 'signature_delta', signature: 'c2ln' }
  ]
}

const call = (chat, name, input) => chat.send(JSON.stringify({ name, input }))
export const propose = (chat, more = {}) =>
  call(chat, TOOL, {
    action: 'propose',
    kind: 'failure-mode',
    text: LESSON,
    confidence: 'high',
    paths: ['src/**'],
    symbols: ['retryImport'],
    ...more
  })
export const lastReceived = (chat) => received(agentRequests(chat).at(-1))
export const answers = (chat) => JSON.stringify(chat.requests().at(-1).messages.at(-1).content)

/** The ids and origins of the knowledge the last request held, and that the inspector agrees. */
export async function knowledgeSent(chat) {
  const text = lastReceived(chat) ?? ''
  const context = await eventually('the inspector to have the last request', async () => {
    const { lastRequest, nextDigest } = await chat.inspect()
    const sent = text ? createHash('sha256').update(text).digest('hex') : null
    return lastRequest?.digest === sent && { nextDigest, sent }
  })
  assert.equal(context.nextDigest, context.sent)
  const sent = [...text.matchAll(/<quirky-entry id="(kn_[^"]+)".*? from="([^"]+)"/g)]
  const { entries } = await chat.knowledge()
  for (const { id, use, sent: count } of entries) {
    assert.equal(use === 'sent-next', count === 1, `${id} is ${use} and was sent ${count} times`)
  }
  return sent.map(([, , from]) => from)
}

const only = async (chat) => {
  const { entries } = await chat.knowledge()
  assert.equal(entries.length, 1, JSON.stringify(entries))
  return entries[0]
}
export async function changed(chat, change) {
  const outcome = await chat.changeKnowledge(change)
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
}

/** A second worktree of the chat's repository on a branch of its own, and a chat in it. */
async function besideOn(chat, branch) {
  const directory = path.join(path.dirname(chat.project), branch)
  execFileSync(
    'git',
    ['-c', 'maintenance.auto=false', 'worktree', 'add', '--quiet', '-b', branch, directory],
    {
      cwd: chat.project,
      stdio: 'ignore'
    }
  )
  return {
    directory,
    chat: await chat.openIn(`chat-on-${branch}`, `repo-1::/${branch}`, directory)
  }
}

export const linked = (id, text, revision) => ({
  kind: 'add',
  id,
  entry: {
    kind: 'guidance',
    text,
    confidence: 'medium',
    scope: { paths: [], symbols: ['retryImport'] },
    resource: {
      locator: `resource:${id}`,
      revision,
      digest: 'a'.repeat(64),
      provenance: { label: 'Importer guide' }
    }
  }
})

const write = (content) => ({
  name: 'write',
  input: { path: 'src/retry.js', content: `retryImport() // ${content}\n` }
})
const CHECK = { name: 'bash', input: { command: 'sh check.sh src/retry.js' } }

/** Resolves once Quirky stored that the check passed, whatever it makes of that. */
const passStored = (chat) =>
  eventually('the pass to be stored', () => {
    const rows = chat.database.prepare('SELECT record FROM journal_check_results').all()
    return JSON.parse(rows.at(-1).record).result.status === 'passed'
  })

/** A Quirky from before this module, which knows every other one. */
const WITHOUT_KNOWLEDGE = {
  name: 'without-knowledge',
  setup(build) {
    build.onLoad(
      { filter: /harness-bridge\/(?:harness-module-contracts|host-modules)\.ts$/ },
      (file) => {
        const source = readFileSync(file.path, 'utf8')
        const contents = source.replace(
          /,\n +(?:PROJECT_KNOWLEDGE_CONTRACT|projectKnowledge)\n( *\])/,
          '\n$1'
        )
        assert.notEqual(contents, source)
        return { contents, loader: 'ts' }
      }
    )
  }
}

export function projectKnowledgeCases({ untestedVersion }) {
  /** Stands in for the owner of linked resources, by locator. */
  const sources = new Map()
  return [
    {
      title: 'a fixed regression teaches a second worktree, not a branch against it or a stranger',
      chat: { files: FILES, worktree: true },
      async run(chat) {
        await chat.decide('extension', WITH_CHECKS)
        commitAll(chat.project)
        await chat.start()
        await call(chat, 'write', { path: 'src/retry.js', content: 'retryImport() // broken\n' })
        await call(chat, 'bash', { command: 'sh check.sh src/retry.js' })
        await propose(chat, { check_id: 'retry-tests' })
        assert.match(answers(chat), /No chat uses it until the person approves it or that check/)
        assert.equal((await only(chat)).status, 'provisional')
        await eventually('the chat to say one waits', async () =>
          (await chat.statusRows()).includes('Project knowledge: 1 proposal waits for your review.')
        )
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), [])
        await call(chat, 'write', { path: 'src/retry.js', content: 'retryImport() // fixed\n' })
        await call(chat, 'bash', { command: 'sh check.sh src/retry.js' })
        const learned = await eventually('the check to show it', async () => {
          const entry = await only(chat)
          return entry.status === 'active' && entry
        })
        assert.equal(learned.basis, 'verified')
        assert.equal(learned.evidence.checkId, 'retry-tests')
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), ['verified'])

        commitAll(chat.project)
        const second = await besideOn(chat, 'second')
        await second.chat.start()
        await second.chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(second.chat), ['verified'])
        assert.ok(lastReceived(chat).includes(LESSON))
        assert.equal((await only(second.chat)).origin.sameWorkspace, false)

        const branch = await besideOn(chat, 'branch')
        const rule = 'retryImport must write nothing on this branch.'
        writeFileSync(path.join(branch.directory, 'AGENTS.md'), `${rule}\n`)
        await branch.chat.start()
        await branch.chat.send(ASKS)
        const conflict = { action: 'report_conflict', id: learned.id, where: 'AGENTS.md' }
        await call(branch.chat, TOOL, { ...conflict, quote: 'words nobody wrote in there' })
        assert.match(answers(chat), /didn’t find those exact words/)
        await branch.chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(branch.chat), ['verified'])
        await call(branch.chat, TOOL, { ...conflict, quote: rule })
        await branch.chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(branch.chat), [])
        assert.equal((await only(branch.chat)).holds[0].reason, 'conflicts')
        await second.chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(second.chat), ['verified'])

        // The same words in another project, and the entry's own id, bring nothing.
        const strange = path.join(path.dirname(chat.project), 'strange')
        mkdirSync(strange)
        const stranger = await chat.openIn('chat-elsewhere', 'folder:folder-2', strange)
        await stranger.start()
        await stranger.send(ASKS)
        assert.equal(lastReceived(chat), null)
        await call(stranger, TOOL, { ...conflict, quote: rule })
        assert.match(answers(chat), /No entry with that id/)
        assert.deepEqual((await stranger.knowledge()).entries, [])

        writeFileSync(path.join(second.directory, 'src/retry.js'), 'renamedImport()\n')
        await second.chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(second.chat), [])
        const stale = await only(second.chat)
        assert.equal(stale.holds[0].reason, 'symbol-gone')
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), ['verified'])

        // Still true there says nothing about the first worktree, which goes on watching its own.
        const { id, revision } = stale
        await changed(second.chat, { kind: 'confirm', id, revision })
        await second.chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(second.chat), ['verified'])
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), ['verified'])
        writeFileSync(path.join(chat.project, 'src/retry.js'), 'renamedImport()\n')
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), [])
      }
    },
    {
      title:
        'a proposal waits for the person, keeps out secrets, and deleting it removes its words',
      chat: {
        reply: ({ body }) => {
          const last = body.messages.at(-1).content.at(-1)
          const said = last.type === 'text' ? last.text : null
          return {
            blocks: [thinks],
            ...(said?.startsWith('{') ? { toolCalls: [JSON.parse(said)] } : { text: 'answered' })
          }
        }
      },
      async run(chat) {
        await chat.decide('extension', ON)
        await chat.start()
        await propose(chat, {
          text: 'Sign in with postgres://admin:hunter2secret@db.internal/prod'
        })
        assert.match(answers(chat), /password or key/)
        await propose(chat, { text: `The importer loops. ${REASONING}` })
        assert.match(answers(chat), /private reasoning/)
        await propose(chat, { stale_when_changed: ['src/**'] })
        assert.match(answers(chat), /single files/)
        assert.deepEqual((await chat.knowledge()).entries, [])

        const marked = `${LESSON} canary-of-the-proposal`
        await propose(chat, { text: marked, check_id: 'no-such-check' })
        const { id, revision } = await only(chat)
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), [])
        await changed(chat, { kind: 'approve', id, revision })
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), ['approved'])
        const corrected = 'retryImport stops after three tries. canary-of-the-correction'
        const words = {
          kind: 'failure-mode',
          text: corrected,
          confidence: 'high',
          scope: { paths: [], symbols: ['retryImport'] }
        }
        await changed(chat, { kind: 'correct', id, revision: 2, entry: words })
        await chat.stop()
        await chat.start()
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), ['approved'])
        assert.ok(lastReceived(chat).includes('canary-of-the-correction'))
        assert.ok(chat.storedBytes().includes('canary-of-the-correction'))
        const past = (await chat.knowledge(id)).history.events
        assert.deepEqual(
          past.map(({ what }) => what),
          ['proposed', 'approved', 'corrected']
        )
        await changed(chat, { kind: 'delete', id })
        await chat.send(ASKS)
        assert.equal(lastReceived(chat), null)
        assert.ok(!chat.storedBytes().includes('canary-of-the-correction'))
        assert.deepEqual((await chat.knowledge(id)).history.events, [])
      }
    },
    {
      title: 'knowledge from a resource waits for a yes, and its source can only put it in doubt',
      chat: {
        knowledgeSources: async (locators) =>
          new Map(
            locators.flatMap((each) => (sources.has(each) ? [[each, sources.get(each)]] : []))
          )
      },
      async run(chat) {
        const says = (id, state, revision) =>
          sources.set(`resource:${id}`, { state, revision, digest: null })
        const text = 'retryImport takes its limit from the importer settings.'
        says('kn_rejected-1', 'current', 'r1')
        says('kn_approved-1', 'current', 'r1')
        await chat.decide('extension', ON)
        await chat.start()
        await changed(chat, linked('kn_rejected-1', 'retryImport never needs a limit.', 'r1'))
        await changed(chat, linked('kn_approved-1', text, 'r1'))
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), [])
        await changed(chat, { kind: 'reject', id: 'kn_rejected-1', revision: 1 })
        await changed(chat, { kind: 'approve', id: 'kn_approved-1', revision: 1 })
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), ['approved'])

        const approved = async () =>
          (await chat.knowledge('kn_approved-1')).entries.find(({ id }) => id === 'kn_approved-1')
        const { revision: seen } = await approved()
        says('kn_approved-1', 'current', 'r2')
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), [])
        const late = { kind: 'confirm', id: 'kn_approved-1', revision: seen }
        assert.equal((await chat.changeKnowledge(late)).reason, 'changed')
        const doubted = await approved()
        assert.deepEqual(doubted.holds, [{ reason: 'source', state: 'changed' }])
        assert.deepEqual([doubted.text, doubted.status], [text, 'active'])
        await changed(chat, { kind: 'confirm', id: doubted.id, revision: doubted.revision })
        says('kn_approved-1', 'missing', null)
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), ['approved'])
        const { history } = await chat.knowledge('kn_approved-1')
        const what = history.events.map((event) => event.what)
        assert.ok(what.includes('approved') && what.includes('confirmed'), what.join())
      }
    },
    (() => {
      let during
      const repair = [[write('fixed')], [CHECK]]
      return {
        title: 'a check that is being corrected teaches nothing and brings nothing back yet',
        chat: { files: FILES, reply: plays(repair, () => during()) },
        async run(chat) {
          const replies = []
          during = async () => {
            if (replies.length === repair.length) {
              await passStored(chat)
            }
            const { status, holds } = await only(chat)
            replies.push([status, holds[0]?.reason, lastReceived(chat)])
          }
          const does = (...steps) => chat.send(JSON.stringify(steps))
          await chat.decide('extension', { modules: [...BASIC, 'check-correction'] })
          await chat.start()
          const proposal = {
            action: 'propose',
            kind: 'failure-mode',
            text: LESSON,
            confidence: 'high',
            paths: ['src/**'],
            symbols: ['retryImport'],
            check_id: 'retry-tests'
          }
          await does([write('broken')], [CHECK], [{ name: TOOL, input: proposal }])
          assert.deepEqual(
            replies.splice(0),
            [1, 2, 3].map(() => ['provisional', undefined, null])
          )
          const isVerified = async () => (await only(chat)).basis === 'verified'
          await eventually('the check to show it once the turn has ended', isVerified)
          await chat.send(ASKS)
          assert.deepEqual(await knowledgeSent(chat), ['verified'])

          await does([write('broken again')], [CHECK])
          assert.deepEqual(
            replies,
            [1, 2, 3].map(() => ['active', 'check-failing', null])
          )
          await chat.send(ASKS)
          assert.deepEqual(await knowledgeSent(chat), ['verified'])
        }
      }
    })(),
    {
      title: 'a check that passes after a restart still shows a proposal made before it',
      chat: { files: FILES },
      async run(chat) {
        const does = ({ name, input }) => call(chat, name, input)
        await chat.decide('extension', WITH_CHECKS)
        await chat.start()
        await does(write('broken'))
        await does(CHECK)
        await propose(chat, { check_id: 'retry-tests' })
        await does(write('fixed'))
        assert.equal((await only(chat)).status, 'provisional')
        await chat.stop()
        await chat.start()
        await does(CHECK)
        await eventually(
          'the check to show it',
          async () => (await only(chat)).basis === 'verified'
        )
        await chat.send(ASKS)
        assert.deepEqual(await knowledgeSent(chat), ['verified'])
      }
    },
    {
      title: 'what the agent thought before a restart is still kept out of a proposal',
      chat: {
        reply: (request) =>
          blocks(request.body).at(-1).text === ASKS
            ? { blocks: [thinks], text: 'answered' }
            : callsAsTold(request)
      },
      async run(chat) {
        const copies = { action: 'propose', kind: 'decision', text: REASONING, confidence: 'high' }
        await chat.decide('extension', ON)
        await chat.start()
        await chat.send(ASKS)
        await chat.stop()
        await chat.start()
        await ask(chat, { name: TOOL, input: copies })
        assert.match(answers(chat), /private reasoning/)
        assert.deepEqual((await chat.knowledge()).entries, [])
      }
    },
    {
      title: 'shorter output leaves an entry whole when a tool printed the same words',
      chat: { reply: callsAsTold },
      async run(chat) {
        // The longest entry there can be, which is also the shortest read that is ever left out.
        const rules = Array.from({ length: 34 }, (_, at) => `rule ${at + 10}: a retry has to end`)
        const text = rules.join('\n').padEnd(1_200, '.')
        writeFileSync(path.join(chat.project, 'rules.md'), text)
        await chat.decide('extension', {
          modules: [...BASIC, 'shorter-output'],
          allowUntested: true
        })
        await chat.start()
        const scope = { paths: [], symbols: [] }
        const entry = { kind: 'preference', text, confidence: 'high', scope }
        await changed(chat, { kind: 'add', id: 'kn_rules-of-mine', entry })
        const read = { name: 'read', input: { path: 'rules.md' } }
        await ask(chat, read, read)
        const shown = blocks(chat.requests().at(-1)).filter(({ type }) => type === 'tool_result')
        assert.deepEqual(
          shown.map(({ content }) => JSON.stringify(content).includes('[Left out: rules.md')),
          [false, true]
        )
        assert.deepEqual(await knowledgeSent(chat), ['approved'])
        assert.ok(lastReceived(chat).includes(`\n${text}\n</quirky-entry>`))
      }
    },
    {
      title: 'an older Quirky never turns the module on, and its pins work as before',
      async run(_chat, { openAnother }) {
        const folder = mkdtempSync(path.join(tmpdir(), 'quirky-older-'))
        try {
          const chat = await openAnother({}, await loadHost(folder, [WITHOUT_KNOWLEDGE]))
          await chat.decide('extension', ON)
          await chat.start()
          const pin = { kind: 'pin', id: 'pin-1', text: 'pin: as before', scope: 'chat' }
          assert.ok((await chat.change({ ...pin, section: 'working', required: false })).ok)
          await chat.send(ASKS)
          const { tools } = agentRequests(chat).at(-1)
          assert.ok(!tools.some(({ name }) => name === TOOL))
          assert.ok(lastReceived(chat).includes('pin: as before'))
          assert.ok(
            (await chat.statusRows()).includes(
              'project-knowledge is off because this Quirky doesn’t have it.'
            )
          )
        } finally {
          rmSync(folder, { recursive: true, force: true })
        }
      }
    },
    {
      title: 'knowledge stays off until its module is on, and on a version nobody tested',
      chat: { reportedVersion: untestedVersion },
      async run(chat) {
        const offered = () =>
          agentRequests(chat)
            .at(-1)
            .tools.some(({ name }) => name === TOOL)
        await changed(chat, {
          kind: 'add',
          id: 'kn_entry-of-mine',
          entry: {
            kind: 'guidance',
            text: LESSON,
            confidence: 'high',
            scope: { paths: [], symbols: ['retryImport'] }
          }
        })
        await chat.decide('extension', { modules: ['run-summary'], allowUntested: true })
        await chat.start()
        await chat.send(ASKS)
        assert.equal(offered(), false)
        assert.deepEqual((await chat.knowledge()).standing, { state: 'off', reason: 'turned-off' })
        await chat.decide('extension', ON)
        await chat.stop()
        await chat.start()
        await chat.send(ASKS)
        assert.equal(offered(), false)
        assert.equal(lastReceived(chat), null)
        const { standing, entries } = await chat.knowledge()
        assert.deepEqual([standing.state, standing.reason], ['off', 'not-tested'])
        assert.equal(entries[0].use, 'off')
      }
    }
  ]
}

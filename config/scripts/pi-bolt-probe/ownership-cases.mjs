import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import {
  ALL_MODULES,
  CHECK,
  correctionsIn,
  DELEGATE,
  FINDER,
  KNOWLEDGE,
  LOGGED_FILES,
  RECALL
} from './all-modules-cases.mjs'
import { eventually } from './harness-bridge-host.mjs'
import { toolNames, toolResults, uses } from './delegating-chat.mjs'
import { change, edits, FILES, git, ownedChat, OWNERS, plans, runs, status } from './owned-chat.mjs'
import { OWNERSHIP, withOwnership } from './running-ownership.mjs'

const AGREED = 'Save the attempt before it is sent'
const RULE = 'Spelling in notes needs nobody.'
const FIRST_EDIT = 'Another repair of lost launches'

const planCase = {
  title:
    'a plan names its owners, rules and conflicts, and asks at once only the owners no rule answers for',
  async run(rig) {
    const { plugins } = rig
    const chat = await ownedChat(rig)
    const { id } = await plugins.call('ownership_rule_propose', {
      domain: 'notes',
      text: RULE,
      paths: ['plugins/notes/'],
      mechanisms: []
    })
    await plugins.act({ action: 'rule.accept', ruleId: id })
    const other = `${chat.project}-other`
    git(chat.project, 'worktree', 'add', '-q', '--detach', other)
    plugins.addWorktree('repo-1::/other', other)
    await plugins.call('ownership_plan', {
      title: FIRST_EDIT,
      workspaceId: 'worktree:repo-1::/other',
      changes: [
        {
          id: 'one',
          behavior: 'launch-intent',
          paths: [FILES.issues],
          contracts: [],
          newMechanism: null
        }
      ],
      consult: false
    })

    const together = plugins.ownersMeet(2)
    const [planned] = await chat.does(
      plans(
        'Resume a lost launch',
        { ...change(FILES.issues), behavior: 'launch-intent' },
        change(FILES.pipelines),
        change(FILES.workstreams),
        change(FILES.notes)
      )
    )
    await chat.asksOnly('Pipelines', 'Workstreams')
    assert.match(planned, /Issues \[issues\], advice only: a person was asked/)
    assert.ok(await together, 'the second owner waited for the first')
    assert.match(planned, /Notes \[notes\], advice only: a standing rule covers this/)
    assert.match(planned, /Pipelines \[pipelines\], advice only: its owner was asked/)
    assert.match(planned, /Keep to: .*Never launch again under a new one/)
    assert.ok(
      planned.includes(`Another open change edits the same behavior: “${FIRST_EDIT}”`),
      planned
    )

    await chat.answer('pipelines', { outcome: 'constrain', constraints: [AGREED] })
    // A second plan with the same files is the same question, which was answered.
    const [again] = await chat.does(
      plans('Resume a lost launch', change(FILES.pipelines), change(FILES.notes))
    )
    assert.match(again, /Pipelines \[pipelines\], advice only: its owner or a person agreed/)
    assert.ok(again.includes(AGREED), again)
    assert.equal(plugins.launches.length, 2)
    await chat.says(AGREED)
  }
}

const unplannedCase = {
  title:
    'an unplanned edit asks its owner while the work goes on, and advice holds nothing afterwards',
  async run(rig) {
    const { plugins } = rig
    const chat = await ownedChat(rig)
    const asked = `${chat.project}-asked`
    const works = runs(`for i in $(seq 300); do [ -e ${asked} ] && break; sleep 0.2; done`)
    const working = chat.does(edits(FILES.pipelines), works)
    await eventually('the owner to be asked', () => plugins.launches.length > 0, 60_000)
    assert.equal((await chat.ended()).length, 0, 'the owner heard of it only afterwards')
    writeFileSync(asked, '')
    const [edited] = await working
    assert.match(edited, /Successfully wrote[^]*Pipelines \[pipelines\], advice only/)
    // Asked about the edit, and again about the files that came of it.
    await chat.asksOnly('Pipelines', 'Pipelines')
    await chat.says('Pipelines (advice): its owner was asked')
    assert.deepEqual(await chat.items(), {})
    await chat.answer('pipelines', { outcome: 'constrain', constraints: [AGREED] })
    // The answer reaches the agent in the next result of any tool that keeps its text whole.
    const read = uses('read', { path: FILES.notes })
    const [ran, listed] = await chat.does(runs('sleep 4'), read)
    assert.ok(!ran.includes(AGREED), ran)
    assert.ok(listed.includes(AGREED), listed)
    // Advice isn't bought a third time.
    const [quiet] = await chat.does(read, edits(FILES.pipelines, 'changed again\n'))
    assert.ok(!quiet.includes(AGREED), quiet)
    await chat.says('Pipelines (advice): the approval was for earlier files')
    await chat.asksOnly('Pipelines', 'Pipelines')
    assert.deepEqual(await chat.items(), {})
  }
}

const works = async (chat, text) => {
  const [asked] = await chat.does(edits(FILES.pipelines), runs('true'))
  assert.equal(asked, `Successfully wrote to ${FILES.pipelines}`)
  assert.deepEqual(await chat.items(), {})
  if (text) {
    await eventually(`"${text}" in the strip`, async () => (await chat.strip())?.includes(text))
  }
  const tools = chat
    .requests()
    .at(-1)
    .tools.map(({ name }) => name)
  assert.ok(!tools.includes(OWNERS), tools.join())
}

const optionalCase = {
  title: 'a chat works as before without the plugin, its grant, its current version or the module',
  async run(rig) {
    const { plugins, host, packed } = rig
    const enforced = ['pipelines']
    await works(await ownedChat(rig, { enforced, modules: ['check-plan'] }))
    const chat = await ownedChat(rig, { hasMap: false, consults: false, grants: [] })
    await works(chat, 'no grant for this project')
    assert.deepEqual(plugins.launches, [])
    const { [OWNERSHIP]: current, ...others } = packed.releases
    const alone = { ...packed, releases: others }
    await withOwnership(host, alone, async (without) => {
      const missing = await ownedChat(
        { ...rig, plugins: without },
        { hasMap: false, consults: false }
      )
      await works(missing, 'it needs the Ownership plugin')
      await missing.close()
    })
    const old = { ...packed, releases: { ...others, [OWNERSHIP]: rig.olderThan(current) } }
    await withOwnership(host, old, async (earlier) => {
      const outdated = await ownedChat(
        { ...rig, plugins: earlier },
        { hasMap: false, consults: false }
      )
      await works(outdated, 'update the Ownership plugin')
      await outdated.close()
    })
  }
}

const folderCase = {
  title: 'a folder workspace holds what was planned, and never says it saw every change',
  async run(rig) {
    const chat = await ownedChat(rig, { worktree: false, enforced: ['pipelines'] })
    const [planned] = await chat.does(
      plans('Resume a lost launch', change(FILES.pipelines)),
      edits(FILES.pipelines)
    )
    assert.match(planned, /Pipelines \[pipelines\], needs a decision/)
    await chat.holds({ pipelines: 'ownership_waiting' })
    const [asked] = await chat.does(status)
    assert.match(asked, /a person was asked and hasn’t answered yet/)
    await chat.asksOnly('Pipelines')
  }
}

const OWN_TOOLS = ['present', RECALL, FINDER, DELEGATE, OWNERS, KNOWLEDGE]
const allModulesCase = {
  title: 'every module works beside the owners, whose decision no correction tries to repair',
  async run(rig) {
    const chat = await ownedChat(rig, {
      modules: ALL_MODULES,
      moreFiles: LOGGED_FILES,
      enforced: ['pipelines']
    })
    const toolsLeft = () => {
      const names = toolNames(chat.requests().at(-1))
      return OWN_TOOLS.filter((name) => names.includes(name))
    }
    const written = uses('write', { path: 'src/retry.js', content: 'fixed\n' })
    const [planned, , , checked] = await chat.does(
      plans('Resume a lost launch', change(FILES.pipelines)),
      edits(FILES.pipelines),
      written,
      { toolCalls: [CHECK] }
    )
    assert.match(planned, /Pipelines \[pipelines\], needs a decision[^:]*: its owner was asked/)
    assert.match(checked, /^\[Shortened: /)
    await chat.holds({ pipelines: 'ownership_waiting' })
    const { items } = await chat.checklist()
    assert.equal(items.find(({ id }) => id === 'check:retry-tests').status, 'passed')
    assert.deepEqual(correctionsIn(chat), [])
    assert.deepEqual(toolsLeft(), OWN_TOOLS)

    await chat.answer('pipelines', { outcome: 'constrain', constraints: [AGREED] })
    const [, listed] = await chat.does(runs('sleep 4'), uses('read', { path: FILES.notes }))
    assert.ok(listed.includes(AGREED), listed)
    await chat.holds({ pipelines: 'passed' })
    // It stays where it was said, once, while the log above it goes out shorter.
    const told = toolResults(chat.requests().at(-1)).filter((text) => text.includes(AGREED))
    assert.deepEqual(told, [listed])

    const modules = ALL_MODULES.filter((id) => id !== 'ownership')
    await chat.decide('extension', { modules, allowUntested: true })
    await chat.does(edits(FILES.pipelines, 'changed again\n'))
    assert.deepEqual(
      toolsLeft(),
      OWN_TOOLS.filter((name) => name !== OWNERS)
    )
    await chat.holds({})
    // Asked about the plan and about its files, but not about an edit made with the module off.
    await chat.asksOnly('Pipelines', 'Pipelines')
  }
}

export const ownershipCases = [planCase, unplannedCase, optionalCase, folderCase, allModulesCase]

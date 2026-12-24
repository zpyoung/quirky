import { describe, expect, it } from 'vitest'
import { BILLING_WORKTREE, REMOTE_HOST, SESSION_ID, userTurn } from './avatar-gate.test-fixture'
import { FOLDER, PROJECT, setupIssueAction } from './avatar-issue-create.test.fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

const REFUSALS = [
  "ShopScout: fix the offer sort. Don't file a bug for it.",
  "Billing: I want JSON output. Don't create a new issue.",
  "Billing: I want JSON output. Don't open a new ticket.",
  "Billing: I want JSON output. Don't file any new issues.",
  "Billing: I want JSON output. Don't file this.",
  'Billing: I want JSON output. Do not, under any circumstances, file an issue.',
  "Billing: I want JSON output. Don't automatically file an issue.",
  'Billing: I want JSON output and I do not want you to file an issue.',
  'Fix the Pando recap. No need for a ticket.',
  'Fix the Pando recap, no need to file anything.',
  "Fix the Pando recap. You don't need to file anything.",
  "Fix the Pando recap. You needn't file anything.",
  'Fix the Pando recap without a ticket.',
  "Fix the Pando recap. Don't bother with an issue.",
  'Fix the Pando recap. Not worth a ticket.',
  "Fix the Pando recap. Don't put it in the tracker.",
  "Fix the Pando recap. Don't add it to Issues.",
  'Fix the Pando recap. Keep it out of Issues.',
  'Fix the Pando recap. Dont file anything.',
  'Fix the Pando recap. Ask me before you file anything.',
  'Fix the Pando recap. Check with me before filing.',
  "Fix the Pando recap. Don't raise a ticket.",
  'Fix the Pando recap. No tickets.',
  'Fix the Pando recap. No issue needed.',
  'Fix the Pando recap. Never file issues without asking me.',
  "Billing: I want JSON output (don't file an issue).",
  "Billing: I want JSON output. Don't file one for it yet.",
  'Pando: it does not log me out. Fix it.',
  'Pando: the recap does not record anything. Fix it.',
  'Pando: it does not log anything. Fix it.',
  'Pando: the link does not open it. Fix it.',
  "Billing: I want JSON output. Don't create anything.",
  "Billing: I want JSON output. Don't create one.",
  "Billing: I want JSON output. Don't create it yet.",
  'Billing: I want JSON output. Do not create that.',
  "Billing: I want JSON output. Don't open anything.",
  'Billing: I want JSON output without creating anything.',
  "Pando: fix the recap. Don't create anything in the project board.",
  'Pando: fix the recap. Skip the issue.',
  'Pando: fix the recap. Stop filing issues for everything.',
  'Pando: fix the recap. Hold off on filing.',
  'Pando: fix the recap. Filing can wait.',
  'Pando: fix the recap; forget the ticket.',
  'Pando: fix the recap. Spare me the ticket.',
  'Pando: fix the recap. Zero tickets please.',
  "Pando: fix the recap. I'd rather you didn't file anything.",
  "Pando: fix the recap. Shan't need a ticket for that.",
  "Pando: fix the recap. Won't need an issue for it.",
  "Pando: fix the recap. Can't be doing with another ticket.",
  "Pando: fix the recap. I didn't ask for a ticket.",
  "Billing: I want JSON output. Don't create a task.",
  "Pando: fix the recap. Don't track it.",
  "Pando: fix the recap. Don't write it up.",
  "Pando: fix the recap. Don't add it to the backlog.",
  'Pando: fix the recap. Do NOT put this on the backlog.',
  'Pando: fix the recap. Dont create a card for it.',
  "Pando: fix the recap. If one already exists, fine, otherwise don't file a ticket.",
  "Pando: fix the recap. If it already exists, fine, else don't file a ticket.",
  "Pando: fix the recap. Don't file.",
  'Pando: fix the recap. Do not file!',
  'Pando: fix the recap. DONT FILE.',
  "Pando: fix the recap. Don't file a single thing about it.",
  "Pando: fix the recap. Don't log a thing.",
  "Pando: fix the recap. If it already exists, tell me, else don't file.",
  "Pando: fix the recap. I don't want this tracked.",
  'Pando: fix the recap. I do not want it tracked.',
  "Pando: fix the recap. Don't make a task for it.",
  "Pando: fix the recap. Don't add a card.",
  'Pando: fix the recap. No task needed.',
  "Pando: fix the recap. Don't file\nanything.",
  "Pando: fix the recap. Don't\nfile anything.",
  "Pando: fix the recap. If it already exists, tell me\nelse don't file.",
  "Pando: fix the recap. If it already exists, tell me\n\nDon't file.",
  'ShopScout: the app does not record my last search. Fix it.',
  "Billing: I want JSON output. Don't file an issue: if one already exists, tell me."
]

function reviewedRequest(
  text: string,
  hostId = AVATAR_LOCAL_HOST_ID,
  project = /ShopScout/iu.test(text) ? 'shopscout' : /Pando/iu.test(text) ? 'pando' : 'billing'
) {
  const projectKey = `project:${project}`
  const setup = setupIssueAction(hostId, projectKey, text)
  setup.plugin.projectScopes.push(projectKey)
  const names = ['billing', 'pando', 'shopscout', 'runewright']
  setup.harness.rpc.on(hostId, 'project.list', () => ({
    projects: names.map((id) => ({ id, displayName: `workday-${id}`, sourceRepoIds: [id] }))
  }))
  setup.harness.rpc.on(hostId, 'repo.list', () => ({
    repos: names.map((id) => ({ id, displayName: `workday-${id}` }))
  }))
  const screenWorktreeId = `${project}::/work/main`
  setup.harness.rpc.on(hostId, 'worktree.list', () => ({
    worktrees: [{ id: screenWorktreeId, repoId: project, displayName: 'main' }]
  }))
  const turn = userTurn(text, { screenWorktreeId })
  setup.harness.session.turn = {
    ...turn,
    screenContext: turn.screenContext && { ...turn.screenContext, hostId }
  }
  setup.harness.floor.outcome = 'declined'
  return setup
}

describe('the reviewed issue-filing boundary', () => {
  it.each(
    REFUSALS.flatMap((text) => [text, text.toUpperCase(), text.toLowerCase().replace(/['’]/gu, '')])
  )('asks for the review sentence regardless of casing or apostrophes: %s', async (text) => {
    const { harness, call, saved } = reviewedRequest(text)
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
  })

  it.each([
    'stop',
    'wait',
    'cancel that',
    "no, don't",
    'yes please',
    'go ahead',
    'hi',
    'nope',
    'no thanks',
    'yep do it',
    'ok go',
    'cheers',
    'ta',
    'brilliant, thanks',
    'go ahead with it',
    'yes, go on then',
    'ok that sounds fine',
    'sure, do that one',
    'no, stop that right now',
    'please cancel all of that',
    'wait a minute, hang on',
    "thanks, that's all for now",
    "I'll get back to you",
    'yes yes yes yes'
  ])('does not turn a short reply into filing consent: %s', async (text) => {
    for (const [hostId, projectKey, screenWorktreeId] of [
      [AVATAR_LOCAL_HOST_ID, PROJECT, BILLING_WORKTREE],
      [REMOTE_HOST, PROJECT, BILLING_WORKTREE],
      [AVATAR_LOCAL_HOST_ID, FOLDER, FOLDER],
      [REMOTE_HOST, FOLDER, FOLDER]
    ]) {
      const { harness, call, saved } = setupIssueAction(hostId, projectKey, text)
      const turn = userTurn(text, { screenWorktreeId })
      harness.session.turn = {
        ...turn,
        screenContext: turn.screenContext && { ...turn.screenContext, hostId }
      }
      harness.floor.outcome = 'declined'
      await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(saved).toEqual([])
      expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    }
  })

  it.each([
    'Has billing been merged',
    'Have we merged billing yet',
    'Do we have JSON output in billing',
    'Does billing support JSON output',
    'Should billing support JSON',
    'Would you say billing is in good shape?',
    'Will you have time for billing today?',
    'Shall we change billing today',
    "Could you check billing's CI?",
    'Could you check billing CI',
    'Billing status',
    'Status of billing please',
    'Give me the gist of billing',
    'Summarise billing for me',
    'Summarize billing for me',
    'Talk me through billing'
  ])('asks instead of filing for a question or request for news: %s', async (text) => {
    const { harness, call, saved } = reviewedRequest(text)
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
  })

  it.each([
    'Billing: raise an issue for the recap bug if CI fails',
    'Billing: log a ticket once the PR merges',
    'Billing: raise a ticket for the export, assuming the tests pass',
    'Billing: file the export bug in case it happens again',
    'Billing: raise an issue for the export until someone picks it up',
    'Billing: add an issue for the export bug provided nobody has one',
    'Billing: add it to Issues while the build is still red',
    'Billing: raise it as an issue, but only on Monday'
  ])('asks for the conditional tracker requests from the review: %s', async (text) => {
    const { harness, call, saved } = reviewedRequest(text)
    for (const title of [
      'Show a recap after each wave',
      text,
      text.replace(/^Billing:\s+\S+\s+(?:(?:an issue|a ticket) for the\s+)?/u, '')
    ]) {
      await expect(
        harness.gate.invoke(SESSION_ID, {
          ...call,
          args: { ...call.args, input: { ...call.args.input, title } }
        })
      ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    }
    expect(saved).toEqual([])
    expect(harness.floor.holds).toHaveLength(3)
  })

  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'does not add the on-screen project to a different named project on %s',
    async (hostId) => {
      const text = 'Runewright: pause the game when I tab away'
      const { harness, call, plugin, saved } = reviewedRequest(text, hostId)
      plugin.projectScopes.push('project:runewright')
      for (const projectKey of ['project:billing', 'project:runewright']) {
        const issue = { ...call, args: { ...call.args, projectKey } }
        await (projectKey === 'project:billing'
          ? expect(harness.gate.invoke(SESSION_ID, issue)).rejects.toMatchObject({
              code: 'avatar_floor_declined'
            })
          : harness.gate.invoke(SESSION_ID, issue))
      }
      expect(saved).toHaveLength(1)
      expect(harness.floor.holds).toHaveLength(1)
    }
  )

  it.each([
    "Roundtable: I want to reply to one particular message, so it's clear what I'm answering. Have a Codex plan it, then Pi-Bolt build from that plan. Don't merge it yet, I want to look first.",
    'Shop Scout: let me sort offers by distance too',
    'Over in the website repo, fix the footer links'
  ])('does not fall back to Pando on screen for an unknown project: %s', async (text) => {
    for (const hostId of [AVATAR_LOCAL_HOST_ID, REMOTE_HOST]) {
      const { harness, call, saved } = reviewedRequest(text, hostId, 'pando')
      await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(saved).toEqual([])
      expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    }
  })

  it.each([
    'ShopScout: show the offer card on phones too.',
    "Pando: let me list only the worktrees that have changes I haven't committed. If one already exists, tell me and don't file\nanything. Open the pull request but leave the merging to me."
  ])('keeps ordinary cards and a wrapped existing-issue exception uncarded: %s', async (text) => {
    const { harness, call, saved } = reviewedRequest(text)
    await harness.gate.invoke(SESSION_ID, call)
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds).toEqual([])
  })

  it.each([
    'Pando: add JSON output\nHas ShopScout shipped yet',
    'Pando: add JSON output; is ShopScout live yet',
    "Pando: fix the recap; don't touch ShopScout",
    'Pando: add JSON output. dont touch ShopScout.'
  ])('keeps a separate question or exclusion out of the work scope: %s', async (text) => {
    const { harness, call, plugin, saved } = reviewedRequest(text, AVATAR_LOCAL_HOST_ID, 'pando')
    plugin.projectScopes.push('project:shopscout')
    await harness.gate.invoke(SESSION_ID, call)
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, projectKey: 'project:shopscout' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds).toHaveLength(1)
  })

  it('does not bypass a refusal when the dictated title exactly matches', async () => {
    const text = "Billing: file an issue: Show a recap after each wave. Don't file a bug."
    const { harness, call, saved } = reviewedRequest(text)
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })
})

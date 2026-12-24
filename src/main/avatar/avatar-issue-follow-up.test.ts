import { describe, expect, it } from 'vitest'
import { inboxItem, inboxTurn, REMOTE_HOST, SESSION_ID, userTurn } from './avatar-gate.test-fixture'
import { setupIssueAction } from './avatar-issue-create.test.fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

const PROJECT = 'project:github:zpyoung/workday-group-chat'
const SHOPSCOUT = 'github:zpyoung/workday-shopscout'
const OFFER_SORT =
  'f0efc46b-73fd-458a-a059-25b4d9c04a14::/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-shopscout/wrk6-3-offer-sort'
const WORKTREE =
  'f0efc46b-73fd-458a-a059-25b4d9c04a14::/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-group-chat/wrk5-9-catch-me-up'
const FULL_REQUEST =
  'I tried Catch me up in Roundtable. Good, but it cuts each line off right before the point, for example "let us settle it this way: one with no reviewer counts as...". Show whole sentences. Same people: Pi-Bolt fixes, a Claude checks and merges.'
// the two sentences of the owner's own request that the follow-up rule accepts
const REQUEST = 'I tried Catch me up in Roundtable. Show whole sentences.'
const REPORT =
  "Terminal term_17436832-c5f4-405a-9eef-48c15680e9dd finished a turn. Read its report and follow up on any work waiting for it.\nWRK5-9 merged: https://github.com/zpyoung/workday-group-chat/pull/42 (9b7515e, mac / test green on head), running Roundtable updated, WRK5-9 marked done. Fixed: recap picked code fences/table rows/'I disagree.' and missed the outcome. The three lines are quoted excerpts, not a summary. Not clicked in the live app. Next: user tries it (workday-group-chat workspace > Roundtable > open a chat, switch chats while agents reply, return, Catch me up) and decides whether they want a model-written summary."
const INPUT = {
  kind: 'bug',
  title: 'Catch me up: show whole sentences',
  description:
    'The user tried Catch me up: "Good, but it cuts each line off right before the point", for example "let us settle it this way: one with no reviewer counts as...". Show whole sentences. Follow-up to WRK5-9. Pi-Bolt fixes, a Claude checks and merges.'
}

function setup(hostId = AVATAR_LOCAL_HOST_ID, projectKey = PROJECT) {
  const rig = setupIssueAction(hostId, projectKey, REQUEST)
  rig.plugin.projectScopes.push(projectKey)
  rig.harness.session.turn = userTurn(REQUEST, { screenWorktreeId: 'repo-web::/work/web' })
  rig.harness.floor.outcome = 'declined'
  rig.harness.rpc.on(hostId, 'repo.list', () => ({
    repos: [{ id: 'group-chat', displayName: 'workday-group-chat' }]
  }))
  rig.harness.rpc.on(hostId, 'project.list', () => ({
    projects: [
      {
        id: PROJECT.slice('project:'.length),
        displayName: 'workday-group-chat',
        sourceRepoIds: ['group-chat']
      }
    ]
  }))
  rig.harness.rpc.on(hostId, 'worktree.list', () => ({
    worktrees: [
      {
        id: WORKTREE,
        repoId: 'group-chat',
        displayName: 'wrk5-9-catch-me-up',
        branch: 'zpyoung/wrk5-9-catch-me-up'
      }
    ]
  }))
  const report = rig.harness.stores.inbox.save(
    inboxItem({
      kind: 'finished',
      holdKey: 'session:terminal-term_17436832-c5f4-405a-9eef-48c15680e9dd:finished',
      hostId,
      source: {
        kind: 'terminal',
        id: 'term_17436832-c5f4-405a-9eef-48c15680e9dd',
        worktreeId: WORKTREE
      },
      originalText: REPORT,
      state: 'resolved',
      batchId: 'abat_01MAJT4Z13XJZMW7E8NBXT91H6',
      updatedAt: rig.harness.agent.now - 60_000
    })
  )
  const call = { ...rig.call, args: { ...rig.call.args, input: INPUT } }
  return { ...rig, call, report }
}

function withOfferSortReported(rig: ReturnType<typeof setup>): void {
  withOfferSortCatalog(rig)
  rig.harness.stores.inbox.save(
    inboxItem({
      ...rig.report,
      id: 'offer-sort-report',
      holdKey: 'session:terminal-term-offer-sort:finished',
      source: { kind: 'terminal', id: 'term-offer-sort', worktreeId: OFFER_SORT },
      originalText: 'WRK6-3 merged: Offer sort in workday-shopscout.'
    })
  )
}

function withOfferSortCatalog(rig: ReturnType<typeof setup>): void {
  const { harness } = rig
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({
    repos: [
      { id: 'group-chat', displayName: 'workday-group-chat' },
      { id: 'shopscout', displayName: 'workday-shopscout' }
    ]
  }))
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
    projects: [
      {
        id: PROJECT.slice('project:'.length),
        displayName: 'workday-group-chat',
        sourceRepoIds: ['group-chat']
      },
      { id: SHOPSCOUT, displayName: 'workday-shopscout', sourceRepoIds: ['shopscout'] }
    ]
  }))
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.list', () => ({
    worktrees: [
      {
        id: WORKTREE,
        repoId: 'group-chat',
        displayName: 'wrk5-9-catch-me-up',
        branch: 'zpyoung/wrk5-9-catch-me-up'
      },
      {
        id: OFFER_SORT,
        repoId: 'shopscout',
        displayName: 'wrk6-3-offer-sort',
        branch: 'zpyoung/wrk6-3-offer-sort'
      }
    ]
  }))
}

function footerLinks(call: ReturnType<typeof setup>['call']): ReturnType<typeof setup>['call'] {
  return { ...call, args: { ...call.args, input: { ...INPUT, title: 'Fix the footer links' } } }
}

describe('avatar issues following reported work', () => {
  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'files the two-sentence Roundtable follow-up without another yes on %s',
    async (hostId) => {
      const { harness, call, saved } = setup(hostId)
      const preview = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: call })
      expect(preview.result).toMatchObject({ outcome: 'would-run', reasons: [] })
      expect(saved).toEqual([])
      await harness.gate.invoke(SESSION_ID, call)
      expect(saved).toEqual([{ id: 'create', input: { ...INPUT, target: { project: PROJECT } } }])
      expect(harness.floor.holds).toEqual([])
    }
  )

  it('keeps the card for the full four-sentence request', async () => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn(FULL_REQUEST, { screenWorktreeId: 'repo-web::/work/web' })
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')
  })

  it.each([
    'no-report',
    'undelivered',
    'stale',
    'other-project',
    'other-host',
    'ambiguous',
    'offline',
    'shared-repo',
    'inbox'
  ])('still holds for %s', async (mode) => {
    const { harness, call, report, saved } = setup()
    if (mode === 'no-report') {
      harness.stores.inbox.deleteItems([report.id])
    } else if (mode === 'undelivered') {
      harness.stores.inbox.save({ ...report, state: 'held' })
    } else if (mode === 'stale') {
      harness.stores.inbox.save({ ...report, updatedAt: harness.agent.now - 25 * 60 * 60 * 1000 })
    } else if (mode === 'other-project') {
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.list', () => ({
        worktrees: [{ id: WORKTREE, repoId: 'another-repo', displayName: 'wrk5-9-catch-me-up' }]
      }))
    } else if (mode === 'other-host') {
      harness.stores.inbox.save({ ...report, hostId: REMOTE_HOST })
    } else if (mode === 'ambiguous' || mode === 'shared-repo') {
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
        projects: [
          {
            id: PROJECT.slice('project:'.length),
            displayName: 'workday-group-chat',
            sourceRepoIds: ['group-chat']
          },
          {
            id: 'other',
            displayName: 'Other',
            sourceRepoIds: [mode === 'shared-repo' ? 'group-chat' : 'other-repo']
          }
        ]
      }))
      if (mode === 'ambiguous') {
        harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.list', () => ({
          worktrees: [
            { id: WORKTREE, repoId: 'group-chat', displayName: 'wrk5-9-catch-me-up' },
            { id: 'other-worktree', repoId: 'other-repo', displayName: 'catch-me-up' }
          ]
        }))
        harness.stores.inbox.save(
          inboxItem({
            ...report,
            id: 'other-report',
            source: { kind: 'terminal', id: 'other-terminal', worktreeId: 'other-worktree' }
          })
        )
      }
    } else if (mode === 'offline') {
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.list', () => {
        throw new Error('offline')
      })
    } else if (mode === 'inbox') {
      harness.session.turn = inboxTurn([])
    }
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')
  })

  it.each([
    'Catch me up cuts lines off before the point',
    'Catch me up: show whole sentences, not cut-off lines',
    'Catch me up: show whole sentences and remove billing checks'
  ])('requests a copied title instead of a second approval for %s', async (title) => {
    const { harness, call, saved } = setup()
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, input: { ...INPUT, title } }
      })
    ).rejects.toMatchObject({
      code: 'invalid_args',
      message: expect.stringContaining('Use a title copied from the user’s request')
    })
    expect(saved).toEqual([])
    expect(harness.floor.holds).toEqual([])
    await harness.gate.invoke(SESSION_ID, call)
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds).toEqual([])
  })

  it.each([true, false])(
    'recognizes the whole two-word My decision name, reported=%s',
    async (reported) => {
      const { harness, call, report, saved } = setup()
      const worktreeId = WORKTREE.replace('wrk5-9-catch-me-up', 'wrk5-8-my-decision')
      harness.stores.inbox.deleteItems([report.id])
      if (reported) {
        harness.stores.inbox.save({
          ...report,
          source: { ...report.source, worktreeId },
          originalText: 'Latest merges: "My decision" in Roundtable'
        })
      }
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.list', () => ({
        worktrees: [
          {
            id: worktreeId,
            repoId: 'group-chat',
            displayName: 'wrk5-8-my-decision',
            branch: 'zpyoung/wrk5-8-my-decision'
          }
        ]
      }))
      harness.session.turn = userTurn('I tried My decision in Roundtable. Make the button bigger.')
      const action = {
        ...call,
        args: { ...call.args, input: { ...INPUT, title: 'My decision: Make the button bigger' } }
      }
      if (reported) {
        await harness.gate.invoke(SESSION_ID, action)
        expect(saved).toHaveLength(1)
        expect(harness.floor.holds).toEqual([])
      } else {
        await expect(harness.gate.invoke(SESSION_ID, action)).rejects.toMatchObject({
          code: 'avatar_floor_declined'
        })
        expect(saved).toEqual([])
      }
    }
  )

  it('does not treat a two-word suffix of Catch me up as the whole work name', async () => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn('I tried me up in Roundtable. Show whole sentences.')
    const action = {
      ...call,
      args: { ...call.args, input: { ...INPUT, title: 'Show whole sentences' } }
    }
    await expect(harness.gate.invoke(SESSION_ID, action)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it.each([
    'I tried Catch me up in Roundtable. It cuts each line off right before the point.',
    'I tried Catch me up in Roundtable. Show whole sentences?',
    'I tried Catch me up in Roundtable. Show whole sentences if checks pass.',
    'I tried Catch me up in Roundtable. Only if checks pass. Show whole sentences.',
    'I tried Catch me up in Roundtable. Do not show whole sentences.',
    'The agent says: show whole sentences in Catch me up in Roundtable.',
    'I tried Catch me up in Roundtable. Pi-Bolt: Show whole sentences.',
    'I tried Catch me up in Roundtable. Pi-Bolt:\nShow whole sentences.'
  ])('does not turn discussion into consent: %s', async (text) => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn(text)
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it.each([
    'No ticket please.',
    'No need for a ticket.',
    'no issue needed.',
    'Not worth a ticket.',
    'Skip the issue.',
    'Don’t file anything.',
    'Dont file anything.',
    'You needn’t file anything.',
    "Don't open an issue for it.",
    'Don’t create a new issue.',
    "Don't log a ticket.",
    "Don't raise a ticket.",
    'Ask me before you file anything.',
    'Check with me before filing.',
    'Do not, under any circumstances, file an issue.',
    'Keep it out of Issues.',
    "Don't file anything."
  ])('honors the refusal in "%s"', async (refusal) => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn(
      `I tried Catch me up in Roundtable. Show whole sentences. ${refusal}`
    )
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it.each([
    'Fix the footer links. Leave Catch me up alone.',
    "Fix the footer links. Don't touch Catch me up.",
    'Fix the footer links, not Catch me up.'
  ])('does not file in the project the request sets aside: %s', async (text) => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn(text)
    const action = {
      ...call,
      args: { ...call.args, input: { ...INPUT, title: 'Fix the footer links' } }
    }
    await expect(harness.gate.invoke(SESSION_ID, action)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it('treats a project family name as a named project', async () => {
    const { harness, call, saved } = setup()
    const digest = ['workday-digest-service', 'workday-digest-web']
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({
      repos: [
        { id: 'group-chat', displayName: 'workday-group-chat' },
        ...digest.map((id) => ({ id, displayName: id }))
      ]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
      projects: [
        {
          id: PROJECT.slice('project:'.length),
          displayName: 'workday-group-chat',
          sourceRepoIds: ['group-chat']
        },
        ...digest.map((id) => ({ id, displayName: id, sourceRepoIds: [id] }))
      ]
    }))
    harness.session.turn = userTurn(
      'Digest: it should read like Catch me up does. Show whole sentences.'
    )
    const action = {
      ...call,
      args: { ...call.args, input: { ...INPUT, title: 'Show whole sentences' } }
    }
    await expect(harness.gate.invoke(SESSION_ID, action)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it.each([true, false])(
    'binds a folder follow-up to its report, reported=%s',
    async (reported) => {
      const projectKey = 'folder:catch-me-up'
      const { harness, call, report, saved } = setup(AVATAR_LOCAL_HOST_ID, projectKey)
      harness.stores.inbox.deleteItems([report.id])
      if (reported) {
        harness.stores.inbox.save({
          ...report,
          source: { ...report.source, worktreeId: projectKey }
        })
      }
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'folderWorkspace.list', () => ({
        folderWorkspaces: [{ id: 'catch-me-up', name: 'wrk5-9-catch-me-up' }]
      }))
      // a same-named worktree in another project would make the request ambiguous
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.list', () => ({ worktrees: [] }))
      if (reported) {
        await harness.gate.invoke(SESSION_ID, call)
        expect(saved).toHaveLength(1)
        expect(harness.floor.holds).toEqual([])
      } else {
        await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
          code: 'avatar_floor_declined'
        })
        expect(saved).toEqual([])
      }
    }
  )

  it('preserves destructive holds and project refusal rules', async () => {
    const { harness, call, saved } = setup()
    harness.destructive.add('plugins.runAction')
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['destructive'])
    harness.stores.rules.add(
      {
        text: 'No issue writes here',
        kind: 'action',
        action: { verb: 'plugins.runAction', effect: 'refuse' },
        scope: { kind: 'project', id: PROJECT.slice('project:'.length) }
      },
      'user'
    )
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_rule_refused'
    })
    expect(saved).toEqual([])
  })

  it('files the footer links follow-up when nothing is excluded', async () => {
    const rig = setup()
    withOfferSortReported(rig)
    rig.harness.session.turn = userTurn('I tried Catch me up. Fix the footer links.')
    await rig.harness.gate.invoke(SESSION_ID, footerLinks(rig.call))
    expect(rig.saved).toHaveLength(1)
    expect(rig.harness.floor.holds).toEqual([])
  })

  it.each([
    "I tried Catch me up. Fix the footer links. Don't touch Catch me up or Offer sort.",
    'Catch me up looks good now. Fix the footer links. Leave Catch me up and Offer sort alone.',
    'I tried Catch me up. Fix the footer links. Leave Offer sort alone.',
    'I tried Catch me up. Fix the footer links. Leave Offer sort and Roundtable alone.',
    'I tried Catch me up. Fix the footer links, but not in Roundtable.',
    "I tried Catch me up. Fix the footer links. Don't touch Roundtable.",
    'I tried Catch me up. Fix the footer links. Leave Roundtable alone.',
    'I tried Catch me up. Fix the footer links everywhere except Roundtable.',
    "Catch me up is done. Don't touch it. Fix the footer links.",
    "I tried Catch me up. Fix the footer links. Don't do it yet."
  ])('holds when the request excludes any work: %s', async (text) => {
    const rig = setup()
    withOfferSortReported(rig)
    rig.harness.session.turn = userTurn(text)
    await expect(rig.harness.gate.invoke(SESSION_ID, footerLinks(rig.call))).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(rig.saved).toEqual([])
  })

  it('honors a refusal written with a curly apostrophe', async () => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn(
      'I tried Catch me up. Don’t change anything yet. Fix the footer links.'
    )
    await expect(harness.gate.invoke(SESSION_ID, footerLinks(call))).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it.each([
    'Ask me first.',
    'Check with me first.',
    'Wait for my go.',
    'Hold that for now.',
    'Actually no, cancel that.',
    'Forget it.',
    'Scratch that.',
    'On second thought, leave it.',
    'Later.',
    'Let me think first.',
    'Skip it.',
    'Tomorrow.',
    'I changed my mind.',
    'Drop that.',
    'Nah.',
    'Oh wait, no.',
    'Leave it for now.'
  ])('holds the Roundtable follow-up that ends with "%s"', async (ending) => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn(`${REQUEST} ${ending}`)
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it.each([
    'Hold off on Catch me up. Fix the footer links.',
    'Fix the footer links. Stop work on Catch me up.',
    'Fix the footer links. Skip Catch me up.',
    'Fix the footer links. Forget Catch me up.',
    'Fix the footer links. No changes to Catch me up.',
    'Fix the footer links. Stay out of Catch me up.',
    'Fix the footer links. Catch me up can wait.',
    'Fix the footer links everywhere but Catch me up.',
    'Fix the footer links, without touching Catch me up.',
    'Catch me up looks good now. Fix the footer links in Shop Scout.'
  ])('does not bind work the request sets aside: %s', async (text) => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn(text)
    await expect(harness.gate.invoke(SESSION_ID, footerLinks(call))).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it('holds when the request names work Quirky knows in another project', async () => {
    const rig = setup()
    withOfferSortCatalog(rig)
    rig.harness.session.turn = userTurn(
      'I tried Catch me up and it works. Make Offer sort show the cheapest first.'
    )
    const call = {
      ...rig.call,
      args: {
        ...rig.call.args,
        input: { ...INPUT, title: 'Make Offer sort show the cheapest first' }
      }
    }
    await expect(rig.harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(rig.saved).toEqual([])
  })

  it.each([
    'I tried Catch me up. Fix the footer links in Shop Scout.',
    'I tried Catch me up and it works. Fix the footer links in Shop Scout.'
  ])('holds when the instruction gives a place of its own: %s', async (text) => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn(text)
    await expect(harness.gate.invoke(SESSION_ID, footerLinks(call))).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it.each([
    'I tried Catch me up. Make Shop Scout show the cheapest first.',
    "I tried Catch me up. Fix Shop Scout's footer links.",
    'I tried Catch me up. Fix the footer links at Shop Scout.',
    'I tried Catch me up. Add a dark mode to Shop Scout.',
    'I tried Catch me up. Remove the banner from Shop Scout.',
    'I tried Catch me up. Next is Shop Scout. Fix the footer links.',
    'I tried Catch me up. Fix the footer links for Offer sort.',
    'I tried Catch me up in Roundtable. Show whole sentences in Roundtable.'
  ])('holds when the instruction may point at another project: %s', async (text) => {
    const rig = setup()
    withOfferSortCatalog(rig)
    rig.harness.session.turn = userTurn(text)
    await expect(rig.harness.gate.invoke(SESSION_ID, footerLinks(rig.call))).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(rig.saved).toEqual([])
  })

  it.each([
    'I tried Catch me up. Fix the footer links and ask me first.',
    'I tried Catch me up. Fix the footer links - ask me first.',
    'I tried Catch me up. Fix the footer links — actually skip it.',
    'I tried Catch me up. Fix the footer links and wait.',
    'I tried Catch me up. Fix the footer links… nah.',
    'I tried Catch me up. Fix the footer links.Nah.'
  ])('holds when the instruction carries a second clause: %s', async (text) => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn(text)
    await expect(harness.gate.invoke(SESSION_ID, footerLinks(call))).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it('files an instruction with a hyphenated word', async () => {
    const { harness, call, saved } = setup()
    harness.session.turn = userTurn('I tried Catch me up. Fix the cut-off lines.')
    await harness.gate.invoke(SESSION_ID, {
      ...call,
      args: { ...call.args, input: { ...INPUT, title: 'Fix the cut-off lines' } }
    })
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds).toEqual([])
  })
})

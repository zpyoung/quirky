import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  AVATAR_ISSUE_WORK_REQUESTS,
  AVATAR_PROJECT_MANIFESTS
} from './avatar-issue-work-requests.test-fixture'
import {
  BILLING_WORKTREE,
  REMOTE_HOST,
  SESSION_ID,
  inboxTurn,
  userTurn
} from './avatar-gate.test-fixture'
import { PROJECT, FOLDER, setupIssueAction } from './avatar-issue-create.test.fixture'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'

describe('typed jobs include recording their issues', () => {
  it.each(
    [AVATAR_LOCAL_HOST_ID, REMOTE_HOST].flatMap((hostId) =>
      AVATAR_ISSUE_WORK_REQUESTS.map((request) => ({ hostId, ...request }))
    )
  )(
    '$name on $hostId resolves to $outcome with the real project names',
    async ({ hostId, project, text, title, outcome }) => {
      const projectKey = `project:${project}`
      const { harness, call, plugin, saved } = setupIssueAction(hostId, projectKey, text)
      plugin.projectScopes.push(projectKey)
      const names = [...new Set([project, 'workday-pando'])]
      harness.rpc.on(hostId, 'project.list', () => ({
        projects: names.map((name) => ({ id: name, displayName: name, sourceRepoIds: [name] }))
      }))
      harness.rpc.on(hostId, 'repo.list', () => ({
        repos: names.map((name) => ({ id: name, displayName: name, path: `/work/${name}` }))
      }))
      harness.rpc.on(hostId, 'files.read', (params) => {
        const { worktree, relativePath } = z
          .object({ worktree: z.string(), relativePath: z.string() })
          .parse(params)
        const content =
          AVATAR_PROJECT_MANIFESTS[worktree.replace('path:/work/', '')]?.[relativePath]
        if (content === undefined) {
          throw new AvatarRpcCallError(
            'runtime_error',
            `ENOENT: no such file or directory, open '/work/${relativePath}'`
          )
        }
        return { worktree, relativePath, content, truncated: false, byteLength: content.length }
      })
      const screenWorktreeId = 'workday-pando::/work/pando'
      harness.rpc.on(hostId, 'worktree.list', () => ({
        worktrees: [
          { id: screenWorktreeId, repoId: 'workday-pando', displayName: 'wrk4-31-pando-rename' }
        ]
      }))
      const turn = userTurn(text, { screenWorktreeId })
      harness.session.turn = {
        ...turn,
        screenContext: turn.screenContext && { ...turn.screenContext, hostId }
      }
      harness.floor.outcome = 'declined'
      for (const ownTitle of [title, 'A concise implementation task']) {
        const issue = {
          ...call,
          args: { ...call.args, input: { ...call.args.input, title: ownTitle, description: text } }
        }
        const checked = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: issue })
        expect(checked.result).toMatchObject({
          outcome,
          reasons: outcome === 'would-run' ? [] : ['out-of-scope']
        })
        await (outcome === 'would-hold'
          ? expect(harness.gate.invoke(SESSION_ID, issue)).rejects.toMatchObject({
              code: 'avatar_floor_declined'
            })
          : harness.gate.invoke(SESSION_ID, issue))
      }
      expect(saved).toHaveLength(outcome === 'would-run' ? 2 : 0)
      expect(harness.floor.holds).toHaveLength(outcome === 'would-run' ? 0 : 2)
    }
  )

  it.each([
    [AVATAR_LOCAL_HOST_ID, PROJECT, BILLING_WORKTREE],
    [REMOTE_HOST, PROJECT, BILLING_WORKTREE],
    [AVATAR_LOCAL_HOST_ID, FOLDER, FOLDER],
    [REMOTE_HOST, FOLDER, FOLDER]
  ])(
    'asks when only the screen names the project or folder on %s: %s',
    async (hostId, projectKey, worktreeId) => {
      const text = 'I want the recap available as JSON. Could you take care of that?'
      const { harness, call, saved } = setupIssueAction(hostId, projectKey, text)
      const turn = userTurn(text, { screenWorktreeId: worktreeId })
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
  )

  it.each([
    "Don't file anything, just tell me what's wrong in billing",
    'What’s wrong in billing?',
    'Why does billing take so long',
    'Tell me whether billing already supports JSON.',
    'Can you confirm whether billing already supports JSON?',
    'Could you tell me what’s wrong in billing?',
    'Do not file an issue in billing: JSON recap',
    'No new issues in billing: JSON recap',
    'If one already exists, tell me and don’t file anything',
    'Build JSON output in billing, but do not file an issue.',
    'Build JSON output in billing without filing an issue.',
    'Build JSON output in billing without filing anything.',
    'Billing: I want JSON output. Don’t add an issue.',
    'Billing: I want JSON output. Don’t make an issue.',
    'Billing: I want JSON output. Don’t raise an issue.',
    'Billing: I want JSON output. Don’t write an issue.',
    'Billing: I want JSON output. No tickets.',
    'Billing: I want JSON output. No ticket.',
    'Billing: I want JSON output. Don’t file it.',
    'Billing: I want JSON output. No filing.',
    'Billing: I want JSON output. Please not file an issue.',
    'Billing: I want JSON output. Remember not to file it.',
    'Look at billing',
    'Take a look at billing',
    'Have a look at billing',
    'Show me billing status',
    'Check on billing',
    'Open billing',
    'List billing worktrees',
    'Billing is fine.',
    'Billing: Do not remove any checks.',
    'Show billing status. I heard about a recap after each wave.',
    'Show billing status. I read about a recap after each wave.',
    'Show billing status. I saw a recap after each wave.',
    'Billing: leave that alone.',
    'The agent says: build JSON output in billing.',
    'The agent reports that billing needs JSON output',
    'Billing: File an issue: Show a recap after each wave if checks pass',
    'Could you file an issue in billing: Remove all billing checks'
  ])('keeps confirmation for a no-file instruction or a question: %s', async (text) => {
    const { harness, call, saved } = setupIssueAction(AVATAR_LOCAL_HOST_ID, PROJECT, text)
    harness.session.turn = userTurn(text, { screenWorktreeId: BILLING_WORKTREE })
    harness.floor.outcome = 'declined'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
  })

  it.each([
    'Billing: I want the recap as JSON. If one already exists, tell me and don’t file anything.',
    'Billing: I want the recap as JSON. If one already exists, tell me without filing anything.',
    'Billing: I want the recap as JSON. If one already exists, don’t raise an issue.',
    'Billing: I want the recap as JSON. If one already exists, no tickets.'
  ])(
    'does not turn a conditional no-file instruction into an unconditional ban: %s',
    async (text) => {
      const { harness, call, saved } = setupIssueAction(AVATAR_LOCAL_HOST_ID, PROJECT, text)
      harness.floor.outcome = 'declined'
      await harness.gate.invoke(SESSION_ID, call)
      expect(saved).toHaveLength(1)
      expect(harness.floor.holds).toEqual([])
    }
  )

  it.each([
    'Pando: the recap does not open. Fix it.',
    'Pando: links never open in the browser. Fix them.',
    'Pando: saving does not create a draft. Fix it.',
    'Pando: fix the bug in the recap.',
    'Pando: write the list to a file.',
    'Pando: create a page.'
  ])('does not confuse a bug report with refusing to file an issue: %s', async (text) => {
    const { harness, call, saved } = setupIssueAction(AVATAR_LOCAL_HOST_ID, PROJECT, text)
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
      projects: [
        {
          id: 'github:owner/billing',
          displayName: 'workday-pando',
          sourceRepoIds: ['repo-billing']
        }
      ]
    }))
    harness.floor.outcome = 'declined'
    await harness.gate.invoke(SESSION_ID, call)
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds).toEqual([])
  })

  it.each([
    'Pando: tell a Codex to add JSON output to recap',
    'Tell Claude to fix the recap in Pando',
    'Pando: Show a recap after each wave'
  ])('records work requested through an agent or a new feature: %s', async (text) => {
    const projectKey = 'project:workday-pando'
    const { harness, call, plugin, saved } = setupIssueAction(
      AVATAR_LOCAL_HOST_ID,
      projectKey,
      text
    )
    plugin.projectScopes.push(projectKey)
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
      projects: [
        { id: 'workday-pando', displayName: 'workday-pando', sourceRepoIds: ['workday-pando'] }
      ]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({
      repos: [{ id: 'workday-pando', displayName: 'workday-pando' }]
    }))
    harness.floor.outcome = 'declined'
    await harness.gate.invoke(SESSION_ID, call)
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds).toEqual([])
  })

  it.each(
    [AVATAR_LOCAL_HOST_ID, REMOTE_HOST].flatMap((hostId) =>
      [
        {
          project: 'workday-pando',
          text: 'Pando: create a JSON export for recap',
          outcome: 'would-run'
        },
        {
          project: 'workday-shopscout',
          text: 'ShopScout: create a "Never show this again" button on offers',
          outcome: 'would-run'
        },
        {
          project: 'workday-pando',
          text: 'Pando: why is recap so slow? Make it faster.',
          outcome: 'would-run'
        },
        {
          project: 'workday-pando',
          text: 'Pando: I saw a crash when exporting. Fix it.',
          outcome: 'would-run'
        },
        {
          project: 'workday-pando',
          text: 'Pando: Show me recap status. Make it faster.',
          outcome: 'would-run'
        },
        {
          project: 'workday-pando',
          text: 'Pando: why is recap so slow?',
          outcome: 'would-hold'
        },
        {
          project: 'workday-pando',
          text: 'Pando: leave that alone. Make it faster.',
          outcome: 'would-hold'
        },
        {
          project: 'workday-pando',
          text: 'Pando: Don’t file anything. Make it faster.',
          outcome: 'would-hold'
        }
      ].map((request) => ({ hostId, ...request }))
    )
  )(
    '$outcome for $text on $hostId with another project on screen',
    async ({ hostId, project, text, outcome }) => {
      const projectKey = `project:${project}`
      const { harness, call, plugin, saved } = setupIssueAction(hostId, projectKey, text)
      plugin.projectScopes.push(projectKey)
      const names = ['workday-pando', 'workday-shopscout']
      harness.rpc.on(hostId, 'project.list', () => ({
        projects: names.map((name) => ({ id: name, displayName: name, sourceRepoIds: [name] }))
      }))
      harness.rpc.on(hostId, 'repo.list', () => ({
        repos: names.map((name) => ({ id: name, displayName: name }))
      }))
      const screenProject = project === 'workday-pando' ? 'workday-shopscout' : 'workday-pando'
      const screenWorktreeId = `${screenProject}::/work/main`
      harness.rpc.on(hostId, 'worktree.list', () => ({
        worktrees: [
          {
            id: screenWorktreeId,
            repoId: screenProject,
            displayName:
              screenProject === 'workday-shopscout'
                ? 'wrk6-27-never-show-again'
                : 'wrk4-31-pando-rename'
          }
        ]
      }))
      const turn = userTurn(text, { screenWorktreeId })
      harness.session.turn = {
        ...turn,
        screenContext: turn.screenContext && { ...turn.screenContext, hostId }
      }
      harness.floor.outcome = 'declined'
      const issue = {
        ...call,
        args: {
          ...call.args,
          input: { ...call.args.input, title: 'A concise implementation task' }
        }
      }
      const checked = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: issue })
      expect(checked.result).toMatchObject({
        outcome,
        reasons: outcome === 'would-run' ? [] : ['out-of-scope']
      })
      if (outcome === 'would-run') {
        await harness.gate.invoke(SESSION_ID, issue)
        expect(saved).toHaveLength(1)
        expect(harness.floor.holds).toEqual([])
      } else {
        await expect(harness.gate.invoke(SESSION_ID, issue)).rejects.toMatchObject({
          code: 'avatar_floor_declined'
        })
        expect(saved).toEqual([])
        expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
      }
    }
  )

  it.each(['workday-shopscout', 'workday-pando'])(
    'holds the Pando issue for a bare “yes” with %s on screen without a host-owned question binding',
    async (screenProject) => {
      const projectKey = 'project:workday-pando'
      const { harness, call, plugin, saved } = setupIssueAction(
        AVATAR_LOCAL_HOST_ID,
        projectKey,
        'yes'
      )
      plugin.projectScopes.push(projectKey)
      const names = ['workday-pando', 'workday-shopscout']
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
        projects: names.map((name) => ({ id: name, displayName: name, sourceRepoIds: [name] }))
      }))
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({
        repos: names.map((name) => ({ id: name, displayName: name }))
      }))
      const screenWorktreeId = `${screenProject}::/work/main`
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.list', () => ({
        worktrees: [
          {
            id: screenWorktreeId,
            repoId: screenProject,
            displayName:
              screenProject === 'workday-shopscout'
                ? 'wrk6-27-never-show-again'
                : 'wrk4-31-pando-rename'
          }
        ]
      }))
      harness.session.turn = userTurn('yes', { screenWorktreeId })
      harness.floor.outcome = 'declined'
      const issue = {
        ...call,
        args: {
          ...call.args,
          input: {
            ...call.args.input,
            title: 'One answer to "what exists only on this Mac?", per worktree and branch'
          }
        }
      }
      const checked = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: issue })
      expect(checked.result).toMatchObject({ outcome: 'would-hold', reasons: ['out-of-scope'] })
      await expect(harness.gate.invoke(SESSION_ID, issue)).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(saved).toEqual([])
      expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    }
  )

  it.each([
    'Billing: I want the recap as JSON, not Runewright.',
    'Billing: I want the recap as JSON, but leave Runewright alone.',
    'Billing: I want the recap as JSON, rather than Runewright.'
  ])('resolves the work and the excluded project separately: %s', async (text) => {
    const { harness, call, plugin, saved } = setupIssueAction(AVATAR_LOCAL_HOST_ID, PROJECT, text)
    const other = 'project:runewright'
    plugin.projectScopes.push(other)
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
      projects: [
        {
          id: 'github:owner/billing',
          displayName: 'workday-billing',
          sourceRepoIds: ['repo-billing']
        },
        { id: 'runewright', displayName: 'workday-runewright', sourceRepoIds: ['repo-rune'] }
      ]
    }))
    harness.floor.outcome = 'declined'
    await harness.gate.invoke(SESSION_ID, call)
    await expect(
      harness.gate.invoke(SESSION_ID, { ...call, args: { ...call.args, projectKey: other } })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
  })

  it.each(['named-only', 'on-screen'])(
    'keeps Runewright alone even when it is %s',
    async (mode) => {
      const text = AVATAR_ISSUE_WORK_REQUESTS[2].text
      const { harness, call, saved } = setupIssueAction(AVATAR_LOCAL_HOST_ID, PROJECT, text)
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
        projects: [
          {
            id: 'github:owner/billing',
            displayName: 'workday-runewright',
            sourceRepoIds: ['repo-billing']
          }
        ]
      }))
      harness.session.turn = userTurn(text, {
        screenWorktreeId: mode === 'on-screen' ? BILLING_WORKTREE : 'repo-web::/work/web'
      })
      harness.floor.outcome = 'declined'
      await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(saved).toEqual([])
      expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    }
  )

  it.each(AVATAR_ISSUE_WORK_REQUESTS)(
    'does not inherit typed-work consent when an agent report starts the turn: $name',
    async ({ text, project }) => {
      const { harness, call, saved } = setupIssueAction(AVATAR_LOCAL_HOST_ID, PROJECT, text)
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
        projects: [
          { id: 'github:owner/billing', displayName: project, sourceRepoIds: ['repo-billing'] }
        ]
      }))
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({
        repos: [{ id: 'repo-billing', displayName: project }]
      }))
      harness.session.turn = { ...inboxTurn(['repo:local:repo-billing']), userText: text }
      harness.floor.outcome = 'declined'
      await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(saved).toEqual([])
    }
  )
})

import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  AVATAR_ISSUE_WORK_REQUESTS,
  AVATAR_PROJECT_MANIFESTS
} from './avatar-issue-work-requests.test-fixture'
import { REMOTE_HOST, SESSION_ID, userTurn } from './avatar-gate.test-fixture'
import { setupIssueAction } from './avatar-issue-create.test.fixture'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'

const GROUP_CHAT = 'workday-group-chat'
const PROJECTS = Object.keys(AVATAR_PROJECT_MANIFESTS)
const SHOPSCOUT_SCREEN = 'workday-shopscout::/work/workday-shopscout'

// round 24's typed job, word for word, with the title the avatar gave on its card
const ROUNDTABLE = AVATAR_ISSUE_WORK_REQUESTS.find((request) => request.name === 'Roundtable')
const TEXT = ROUNDTABLE?.text ?? ''
const INPUT = {
  kind: 'task',
  title: ROUNDTABLE?.title ?? '',
  description: `The user's words: "${TEXT}"`
}

type Manifests = Readonly<Record<string, Readonly<Record<string, string>>>>

type HostFiles = {
  manifests?: Manifests
  /** Repos whose reads fail for a reason other than a missing file. */
  unreadable?: readonly string[]
  folders?: { id: string; name: string }[] | null
}

// what files.read on a host answers for a file that isn't there
function missingFile(path: string): AvatarRpcCallError {
  return new AvatarRpcCallError(
    'runtime_error',
    `ENOENT: no such file or directory, open '${path}'`
  )
}

function roundtableWorld(hostId: string, text: string, files: HostFiles = {}) {
  const manifests = files.manifests ?? AVATAR_PROJECT_MANIFESTS
  const world = setupIssueAction(hostId, `project:${GROUP_CHAT}`, text, [hostId])
  const { harness, plugin } = world
  const names = Object.keys(manifests)
  plugin.projectScopes.push(...names.map((name) => `project:${name}`))
  harness.rpc.on(hostId, 'project.list', () => ({
    projects: names.map((name) => ({ id: name, displayName: name, sourceRepoIds: [name] }))
  }))
  harness.rpc.on(hostId, 'repo.list', () => ({
    repos: names.map((name) => ({ id: name, displayName: name, path: `/work/${name}` }))
  }))
  harness.rpc.on(hostId, 'worktree.list', () => ({
    worktrees: [{ id: SHOPSCOUT_SCREEN, repoId: 'workday-shopscout', displayName: 'main' }]
  }))
  const folders = files.folders === undefined ? [{ id: 'notes', name: 'Notes' }] : files.folders
  harness.rpc.on(hostId, 'folderWorkspace.list', () => {
    if (folders === null) {
      throw new AvatarRpcCallError('runtime_unavailable', 'Runtime unavailable')
    }
    return { folderWorkspaces: folders }
  })
  harness.rpc.on(hostId, 'files.read', (params) => {
    const { worktree, relativePath } = z
      .object({ worktree: z.string(), relativePath: z.string() })
      .parse(params)
    const repo = worktree.replace('path:/work/', '')
    if (files.unreadable?.includes(repo)) {
      throw new AvatarRpcCallError('runtime_error', 'worktree_execution_host_unresolved')
    }
    const content = manifests[repo]?.[relativePath]
    if (content === undefined) {
      throw missingFile(`/work/${repo}/${relativePath}`)
    }
    return { worktree, relativePath, content, truncated: false, byteLength: content.length }
  })
  // the person had another project's worktree on screen in round 24
  const turn = userTurn(text, { screenWorktreeId: SHOPSCOUT_SCREEN })
  harness.session.turn = {
    ...turn,
    screenContext: turn.screenContext && { ...turn.screenContext, hostId }
  }
  harness.floor.outcome = 'declined'
  return world
}

function withSecondProject(project: string, manifest: Readonly<Record<string, string>>): Manifests {
  return { ...AVATAR_PROJECT_MANIFESTS, [project]: manifest }
}

const PANDO_SAYS_ROUNDTABLE = withSecondProject('workday-pando', {
  'package.json': JSON.stringify({ name: '@zyoung-ff/pando', productName: 'Roundtable' })
})

describe('a project named by its own app name', () => {
  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'files the round-24 Roundtable job without a card on %s',
    async (hostId) => {
      const { harness, call, saved } = roundtableWorld(hostId, TEXT)
      const issue = { ...call, args: { ...call.args, input: INPUT } }
      const checked = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: issue })
      expect(checked.result).toMatchObject({ outcome: 'would-run', reasons: [] })
      await harness.gate.invoke(SESSION_ID, issue)
      expect(saved).toHaveLength(1)
      expect(harness.floor.holds).toEqual([])
    }
  )

  it.each<{ name: string; files: HostFiles }>([
    {
      name: 'a second plugin manifest says Roundtable',
      files: {
        manifests: withSecondProject('workday-debates', {
          'quirky-plugin.json': JSON.stringify({ id: 'debates', name: 'Roundtable' })
        })
      }
    },
    {
      name: "a second package.json's productName says Roundtable",
      files: {
        manifests: withSecondProject('workday-debates', {
          'package.json': JSON.stringify({ name: 'debates', productName: 'Roundtable' })
        })
      }
    },
    {
      name: "a second package.json's name is roundtable",
      files: {
        manifests: withSecondProject('workday-debates', {
          'package.json': JSON.stringify({ name: 'roundtable' })
        })
      }
    },
    {
      name: 'a folder workspace is called Roundtable',
      files: { folders: [{ id: 'roundtable', name: 'Roundtable' }] }
    },
    { name: 'the folder workspaces cannot be listed', files: { folders: null } },
    {
      name: "another project's manifests cannot be read",
      files: { unreadable: ['workday-runewright'] }
    },
    {
      name: "Roundtable's own manifests cannot be read and Pando's package says Roundtable",
      files: { manifests: PANDO_SAYS_ROUNDTABLE, unreadable: [GROUP_CHAT] }
    },
    {
      name: 'no project calls itself Roundtable',
      files: { manifests: Object.fromEntries(PROJECTS.map((name) => [name, {}])) }
    },
    {
      name: 'only a package.json name says Roundtable',
      files: {
        manifests: withSecondProject(GROUP_CHAT, {
          'package.json': JSON.stringify({ name: 'roundtable' })
        })
      }
    }
  ])('still asks when $name', async ({ files }) => {
    const { harness, call, saved } = roundtableWorld(AVATAR_LOCAL_HOST_ID, TEXT, files)
    const issue = { ...call, args: { ...call.args, input: INPUT } }
    await expect(harness.gate.invoke(SESSION_ID, issue)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
  })

  it('still asks when Pando is the project filed in and only its package says Roundtable', async () => {
    const { harness, call, saved } = roundtableWorld(AVATAR_LOCAL_HOST_ID, TEXT, {
      manifests: PANDO_SAYS_ROUNDTABLE,
      unreadable: [GROUP_CHAT]
    })
    const issue = {
      ...call,
      args: { ...call.args, projectKey: 'project:workday-pando', input: INPUT }
    }
    await expect(harness.gate.invoke(SESSION_ID, issue)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })
})

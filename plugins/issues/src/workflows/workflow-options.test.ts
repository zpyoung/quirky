import type { Context } from '@quirky/plugin-sdk'
import { expect, it } from 'vitest'
import { fixtureCatalog, QUIRKY_KEY } from '../issues-fixtures'
import { workflowHarness } from './workflow-engine-fixtures'
import { workflowOptions } from './workflow-options'

const unused = () => Promise.reject(new Error('unused'))

it('lists what answers and says why the rest does not', async () => {
  const send: Context['requests']['send'] = async ({ pluginKey }) =>
    pluginKey === 'quirky.pipelines'
      ? { available: false, reason: 'not_enabled' }
      : {
          available: true,
          result: {
            workstreams: [{ id: 'ws', name: 'Test gaps', archived: false }],
            repos: [{ id: 'repo-quirky', label: 'quirky', baseRef: null }],
            agent: null,
            model: null,
            branchPrefix: 'quirky'
          }
        }
  const context = {
    requests: { send, verify: unused },
    repositoryReviews: { inspect: unused },
    botItems: { list: unused, execute: unused },
    jobs: { verify: unused },
    sessions: {
      launch: unused,
      stop: unused,
      inspect: unused,
      setTitle: unused,
      startChat: unused,
      readChat: unused,
      readReply: unused,
      continueChat: unused,
      accessSupport: unused,
      receipt: unused,
      draftLoop: unused,
      loopStart: unused,
      list: unused,
      send: unused,
      agents: async () => ({ agents: [{ id: 'claude', label: 'Claude', isDefault: true }] })
    },
    contracts: { sessions: 1, 'sessions.directory': 1 }
  }

  const options = await workflowOptions(
    workflowHarness().store,
    context,
    fixtureCatalog(),
    QUIRKY_KEY,
    { projectKey: QUIRKY_KEY }
  )

  expect(options).toEqual({
    pipelines: [],
    repos: [{ id: 'repo-quirky', label: 'quirky', baseRef: null }],
    workstreams: [{ id: 'ws', name: 'Test gaps' }],
    bots: [],
    agents: [{ id: 'claude', label: 'Claude' }],
    unavailable: { pipelines: 'not_enabled', bots: 'unused' }
  })
})

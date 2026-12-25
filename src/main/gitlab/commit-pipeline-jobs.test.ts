import { beforeEach, expect, it, vi } from 'vitest'
import type * as GlabApiResponse from './glab-api-response'

const { served } = vi.hoisted(() => ({ served: new Map<string, unknown>() }))
const answer = async (args: string[]) => {
  const path = (args.at(-1) ?? '').split('?')[0]
  if (!served.has(path)) {
    throw new Error(`404 ${path}`)
  }
  return JSON.stringify(served.get(path))
}

vi.mock('./gl-utils', async () => ({
  ...(await vi.importActual<typeof GlabApiResponse>('./glab-api-response')),
  acquire: async () => {},
  release: () => {},
  getGlabKnownHosts: async () => ['gitlab.com', 'gitlab.example.com'],
  glabExecFileAsync: async (args: string[]) => ({ stdout: await answer(args) }),
  glabApiWithHeaders: async (args: string[]) => ({
    body: await answer(args),
    headers: { 'x-next-page': '' }
  }),
  glabHostnameArgs: () => [],
  glabRepoExecOptions: () => ({})
}))

import { getCommitPipelineJobs } from './commit-pipeline-jobs'

const PROJECT = { host: 'gitlab.example.com', path: 'group/app' }
const API = 'projects/group%2Fapp'
const read = (commit: string, project = PROJECT) =>
  getCommitPipelineJobs('/repo', project, 7, commit)

beforeEach(() => {
  served.clear()
  served.set(`${API}/merge_requests/7/pipelines`, [
    { id: 30, sha: 'newer' },
    { id: 21, sha: 'mine' },
    { id: 20, sha: 'mine' }
  ])
  for (const id of [20, 21, 30]) {
    served.set(`${API}/pipelines/${id}/jobs`, [{ id: id * 10, name: 'unit', status: 'success' }])
    served.set(`${API}/pipelines/${id}/bridges`, [])
  }
})

it('reads the newest pipeline of the commit, not of the merge request', async () => {
  await expect(read('mine')).resolves.toMatchObject([{ id: 210, pipelineId: 21 }])
})

it('tells a commit without a pipeline from one it could not read', async () => {
  await expect(read('unpushed')).resolves.toEqual([])
  served.delete(`${API}/pipelines/21/jobs`)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(read('mine')).resolves.toBeNull()
})

it('asks no host the person has not signed in to', async () => {
  await expect(read('mine', { ...PROJECT, host: 'gitlab.unknown.test' })).resolves.toBeNull()
})

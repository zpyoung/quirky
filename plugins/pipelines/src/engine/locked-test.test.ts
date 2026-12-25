import { expect, it } from 'vitest'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import { lockTest } from './stage-transitions'

function member(memberKey: string, hostId: string): ScopeMember {
  return {
    memberKey,
    workspaceId: `worktree:${memberKey}`,
    hostId,
    repoId: memberKey,
    label: memberKey,
    kind: 'git',
    ownership: 'owned',
    remote: hostId !== 'local'
  }
}

it('locks a test on the host and commit of the project that holds it', () => {
  const declared = { memberKey: 'repo-b', command: 'sh repro.sh', testFilePath: 'repro.sh' }

  expect(
    lockTest(declared, 'exit 1\n', [member('repo-a', 'local'), member('repo-b', 'ssh-build')], {
      'repo-a': 'a'.repeat(40),
      'repo-b': 'b'.repeat(40)
    })
  ).toMatchObject({ ...declared, hostId: 'ssh-build', commitOid: 'b'.repeat(40) })
})

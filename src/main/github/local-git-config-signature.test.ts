import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  __resetLocalGitConfigSignatureCacheForTests,
  readLocalGitConfigSignature
} from './local-git-config-signature'

describe('local git config signature', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    __resetLocalGitConfigSignatureCacheForTests()
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function createRepo(config: string): { repoPath: string; setHead: (head: string) => void } {
    const repoPath = mkdtempSync(join(tmpdir(), 'quirky-config-signature-'))
    tempPaths.push(repoPath)
    mkdirSync(join(repoPath, '.git'))
    writeFileSync(join(repoPath, '.git', 'config'), config)
    const setHead = (head: string): void => writeFileSync(join(repoPath, '.git', 'HEAD'), head)
    setHead('ref: refs/heads/main\n')
    return { repoPath, setHead }
  }

  const context = (repoPath: string): { repoPath: string; connectionId: null } => ({
    repoPath,
    connectionId: null
  })

  it('changes with the checked-out branch when config includes depend on it', async () => {
    const { repoPath, setHead } = createRepo(
      '[includeIf "onbranch:feature/**"]\n\tpath = branch.config\n'
    )
    const onMain = await readLocalGitConfigSignature(context(repoPath))
    __resetLocalGitConfigSignatureCacheForTests()
    setHead('ref: refs/heads/feature/x\n')

    expect(await readLocalGitConfigSignature(context(repoPath))).not.toBe(onMain)
  })

  it('ignores the checked-out branch when no include depends on it', async () => {
    const { repoPath, setHead } = createRepo('[remote "origin"]\n\turl = git@github.com:a/b.git\n')
    const onMain = await readLocalGitConfigSignature(context(repoPath))
    __resetLocalGitConfigSignatureCacheForTests()
    setHead('ref: refs/heads/feature/x\n')

    expect(await readLocalGitConfigSignature(context(repoPath))).toBe(onMain)
  })
})

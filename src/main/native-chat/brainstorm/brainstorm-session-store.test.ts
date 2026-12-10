import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  AgentJournalBrainstormStateItem,
  AgentJournalBrainstormStepItem
} from '../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import {
  BrainstormPathError,
  BrainstormSessionStore,
  brainstormSlugFromIdea,
  readBrainstormScratchText,
  type NewBrainstormSession
} from './brainstorm-session-store'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'brainstorm-store-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function session(idea: string): NewBrainstormSession {
  return {
    brainstormId: '11111111-1111-4111-8111-111111111111',
    chatSessionId: 'claude_chat_1',
    agent: 'claude',
    createdAt: '2026-11-30T10:00:00.000Z',
    idea
  }
}

function stateItem(overrides: Partial<AgentJournalBrainstormStateItem> = {}) {
  const state: AgentJournalBrainstormStateItem = {
    kind: 'brainstorm-state',
    brainstormId: '11111111-1111-4111-8111-111111111111',
    title: 'CSV export',
    slug: 'csv-export',
    workspaceKind: 'git',
    agentHasQuirk: false,
    stage: 'context',
    stages: ['context', 'gray-areas'],
    readOnly: true,
    decisions: [],
    threads: [],
    mocks: [],
    done: false,
    ...overrides
  }
  return state
}

describe('brainstormSlugFromIdea', () => {
  it('lowercases the idea and turns every other run into one dash', () => {
    expect(brainstormSlugFromIdea('CSV export for test results')).toBe(
      'csv-export-for-test-results'
    )
    expect(brainstormSlugFromIdea('  Fix: the  "login" bug!! ')).toBe('fix-the-login-bug')
  })

  it('cuts at 40 characters without leaving a trailing dash', () => {
    const slug = brainstormSlugFromIdea(`${'a'.repeat(39)} bbbbbb`)
    expect(slug).toBe('a'.repeat(39))
    expect(brainstormSlugFromIdea('x'.repeat(60))).toHaveLength(40)
  })

  it('names an idea with nothing usable brainstorm', () => {
    expect(brainstormSlugFromIdea('!!!')).toBe('brainstorm')
  })
})

describe('BrainstormSessionStore session folders', () => {
  it('creates the folder with its subfolders and session record', async () => {
    const store = new BrainstormSessionStore()
    const created = await store.createSession(root, 'folder', session('CSV export'))

    expect(created.dir).toBe(join(root, '.quirky', 'brainstorms', 'csv-export'))
    expect((await readdir(created.dir)).sort()).toEqual([
      'drafts',
      'mocks',
      'session.json',
      'steps'
    ])
    expect(JSON.parse(await readFile(join(created.dir, 'session.json'), 'utf8'))).toMatchObject({
      v: 1,
      slug: 'csv-export',
      chatSessionId: 'claude_chat_1',
      idea: 'CSV export'
    })
  })

  it('appends -2 and -3 when the same idea is brainstormed again', async () => {
    const store = new BrainstormSessionStore()
    const slugs: string[] = []
    for (let each = 0; each < 3; each += 1) {
      slugs.push((await store.createSession(root, 'folder', session('CSV export'))).session.slug)
    }

    expect(slugs).toEqual(['csv-export', 'csv-export-2', 'csv-export-3'])
  })

  it('keeps the brainstorms out of a git checkout without touching its tracked files', async () => {
    const store = new BrainstormSessionStore()
    execFileSync('git', ['init', '-q'], { cwd: root })
    await writeFile(join(root, '.gitignore'), 'node_modules')
    await store.createSession(root, 'git', session('one'))
    await store.createSession(root, 'git', session('two'))

    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('node_modules')
    const exclude = await readFile(join(root, '.git', 'info', 'exclude'), 'utf8')
    expect(exclude.split('\n').filter((line) => line === '**/.quirky/brainstorms/')).toHaveLength(1)
    const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
      cwd: root,
      encoding: 'utf8'
    })
    expect(status).not.toContain('.quirky')
  })

  it('leaves a folder workspace without git files', async () => {
    const store = new BrainstormSessionStore()
    await store.createSession(root, 'folder', session('one'))

    await expect(readFile(join(root, '.gitignore'), 'utf8')).rejects.toThrow()
    await expect(readFile(join(root, '.git', 'info', 'exclude'), 'utf8')).rejects.toThrow()
  })

  it('lists the sessions of a workspace and skips a folder with no readable record', async () => {
    const store = new BrainstormSessionStore()
    const created = await store.createSession(root, 'folder', session('CSV export'))
    await mkdir(join(root, '.quirky', 'brainstorms', 'stray'))
    await writeFile(join(root, '.quirky', 'brainstorms', 'stray', 'session.json'), '{not json')

    const listed = await store.listSessions(root)

    expect(listed.map((each) => each.dir)).toEqual([created.dir])
    expect(listed[0]?.session.brainstormId).toBe('11111111-1111-4111-8111-111111111111')
    expect(await new BrainstormSessionStore().listSessions(join(root, 'none'))).toEqual([])
  })
})

describe('BrainstormSessionStore records', () => {
  it('reloads the state a restart finds in state.json', async () => {
    const store = new BrainstormSessionStore()
    const { dir } = await store.createSession(root, 'folder', session('CSV export'))
    const state = stateItem({
      decisions: [
        {
          id: 'columns',
          stage: 'questions',
          area: 'Columns',
          label: 'Which columns?',
          value: 'Visible columns',
          status: 'confirmed'
        }
      ]
    })
    await store.writeState(dir, state)

    expect(await new BrainstormSessionStore().readState(dir)).toEqual(state)
  })

  it('reads no state from a folder that has none or a damaged one', async () => {
    const store = new BrainstormSessionStore()
    const { dir } = await store.createSession(root, 'folder', session('CSV export'))
    expect(await store.readState(dir)).toBeNull()

    await writeFile(join(dir, 'state.json'), '{"kind":"brainstorm-state"}')
    expect(await store.readState(dir)).toBeNull()
  })

  it('writes atomically: a rename replaces the file and no temp file is left behind', async () => {
    const store = new BrainstormSessionStore()
    const { dir } = await store.createSession(root, 'folder', session('CSV export'))
    await store.writeState(dir, stateItem())
    await store.writeState(dir, stateItem({ stage: 'approaches' }))

    expect((await store.readState(dir))?.stage).toBe('approaches')
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('leaves the old file whole when a write cannot finish', async () => {
    const store = new BrainstormSessionStore()
    const { dir } = await store.createSession(root, 'folder', session('CSV export'))
    await store.writeState(dir, stateItem())
    await rm(join(dir, 'steps'), { recursive: true })

    const step: AgentJournalBrainstormStepItem = {
      kind: 'brainstorm-step',
      brainstormId: '11111111-1111-4111-8111-111111111111',
      stepId: '0001',
      step: { v: 1, kind: 'done', stage: 'hand-off', title: 'Done', message_md: 'ok' },
      state: 'open'
    }
    await expect(store.writeStep(dir, step)).rejects.toThrow()

    expect((await store.readState(dir))?.stage).toBe('context')
  })

  it('round-trips steps in id order, answers included, and drops one that no longer validates', async () => {
    const store = new BrainstormSessionStore()
    const { dir } = await store.createSession(root, 'folder', session('CSV export'))
    const brainstormId = '11111111-1111-4111-8111-111111111111'
    await store.writeStep(dir, {
      kind: 'brainstorm-step',
      brainstormId,
      stepId: '0002',
      step: { v: 1, kind: 'mock-review', stage: 'ux-review', title: 'Review', version: 1 },
      state: 'answered',
      answer: { kind: 'mock-review', verdict: 'looks-right', visited: ['home'] },
      answeredAt: '2026-11-30T11:00:00.000Z'
    })
    await store.writeStep(dir, {
      kind: 'brainstorm-step',
      brainstormId,
      stepId: '0001',
      step: { v: 1, kind: 'done', stage: 'hand-off', title: 'Done', message_md: 'ok' },
      state: 'open'
    })
    await writeFile(
      join(dir, 'steps', '0003-questions.json'),
      JSON.stringify({
        kind: 'brainstorm-step',
        brainstormId,
        stepId: '0003',
        step: { v: 1, kind: 'questions', stage: 'questions', title: 'Q', questions: [] },
        state: 'open'
      })
    )

    const steps = await store.listSteps(dir)

    expect(steps.map((each) => each.stepId)).toEqual(['0001', '0002'])
    expect(steps[1]).toMatchObject({
      state: 'answered',
      answer: { kind: 'mock-review', verdict: 'looks-right' }
    })
  })

  it('keeps a draft per step and reads null when there is none', async () => {
    const store = new BrainstormSessionStore()
    const { dir } = await store.createSession(root, 'folder', session('CSV export'))

    expect(await store.readDraft(dir, '0004')).toBeNull()
    await store.writeDraft(dir, '0004', { answers: { columns: { selected: ['all'] } } })
    expect(await store.readDraft(dir, '0004')).toEqual({
      answers: { columns: { selected: ['all'] } }
    })
  })

  it('refuses a step id that is not four digits, so a draft path cannot leave the folder', async () => {
    const store = new BrainstormSessionStore()
    const { dir } = await store.createSession(root, 'folder', session('CSV export'))

    await expect(store.writeDraft(dir, '../../x', {})).rejects.toBeInstanceOf(BrainstormPathError)
    await expect(store.readDraft(dir, '12')).rejects.toBeInstanceOf(BrainstormPathError)
  })

  it('stores a mock with its inventory, the spec, and reads each back', async () => {
    const store = new BrainstormSessionStore()
    const { dir } = await store.createSession(root, 'folder', session('CSV export'))

    expect(await store.readMock(dir, 1)).toBeNull()
    await store.writeMock(dir, 1, { html: '<p>v1</p>', screens: [{ id: 'home' }], changed: ['x'] })
    expect(await store.readMock(dir, 1)).toEqual({ html: '<p>v1</p>', screens: [{ id: 'home' }] })

    expect(await store.readSpec(dir)).toBeNull()
    const path = await store.writeSpec(dir, '# Spec')
    expect(path).toBe(join(dir, 'logic.md'))
    expect(await store.readSpec(dir)).toEqual({ markdown: '# Spec', path })
  })

  it('runs the tasks of one brainstorm one after another and lets another brainstorm overtake', async () => {
    const store = new BrainstormSessionStore()
    const order: string[] = []
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = store.withLock('a', async () => {
      order.push('a1 start')
      await gate
      order.push('a1 end')
    })
    const second = store.withLock('a', async () => {
      order.push('a2')
    })
    await store.withLock('b', async () => {
      order.push('b')
    })
    release()
    await Promise.all([first, second])

    expect(order).toEqual(['a1 start', 'b', 'a1 end', 'a2'])
  })

  it('keeps running a brainstorm tasks after one of them failed', async () => {
    const store = new BrainstormSessionStore()
    const failing = store.withLock('a', () => Promise.reject(new Error('boom')))
    const next = store.withLock('a', async () => 'after')

    await expect(failing).rejects.toThrow('boom')
    await expect(next).resolves.toBe('after')
  })
})

describe('readBrainstormScratchText', () => {
  let scratch: string

  beforeEach(async () => {
    scratch = join(root, 'scratch')
    await mkdir(scratch)
  })

  it('reads a file the agent wrote in the scratch folder, by absolute or relative path', async () => {
    await mkdir(join(scratch, 'nested'))
    await writeFile(join(scratch, 'nested', 'step.json'), '{"v":1}')

    expect(
      await readBrainstormScratchText(scratch, join(scratch, 'nested', 'step.json'), 100)
    ).toBe('{"v":1}')
    expect(await readBrainstormScratchText(scratch, 'nested/step.json', 100)).toBe('{"v":1}')
  })

  it('refuses a path outside the scratch folder, however it climbs out', async () => {
    await writeFile(join(root, 'secret.txt'), 'x')

    for (const file of [join(root, 'secret.txt'), '../secret.txt', 'nested/../../secret.txt']) {
      await expect(readBrainstormScratchText(scratch, file, 100)).rejects.toBeInstanceOf(
        BrainstormPathError
      )
    }
  })

  it('refuses the folder itself and a folder inside it', async () => {
    await mkdir(join(scratch, 'dir'))

    await expect(readBrainstormScratchText(scratch, scratch, 100)).rejects.toBeInstanceOf(
      BrainstormPathError
    )
    await expect(readBrainstormScratchText(scratch, 'dir', 100)).rejects.toBeInstanceOf(
      BrainstormPathError
    )
  })

  it('refuses a symlink to a file outside, and a file reached through a linked folder', async () => {
    await writeFile(join(root, 'secret.txt'), 'x')
    await symlink(join(root, 'secret.txt'), join(scratch, 'link.txt'))
    await symlink(root, join(scratch, 'linked-dir'))

    await expect(readBrainstormScratchText(scratch, 'link.txt', 100)).rejects.toBeInstanceOf(
      BrainstormPathError
    )
    await expect(
      readBrainstormScratchText(scratch, 'linked-dir/secret.txt', 100)
    ).rejects.toBeInstanceOf(BrainstormPathError)
  })

  it('refuses a missing file, one over the limit, and bytes that are not text', async () => {
    await writeFile(join(scratch, 'big.txt'), 'x'.repeat(50))
    await writeFile(join(scratch, 'binary.bin'), Buffer.from([0x61, 0x00, 0x62]))
    await writeFile(join(scratch, 'latin1.txt'), Buffer.from([0xff, 0xfe, 0xfd]))

    for (const [file, limit] of [
      ['missing.txt', 100],
      ['big.txt', 10],
      ['binary.bin', 100],
      ['latin1.txt', 100]
    ] as const) {
      await expect(readBrainstormScratchText(scratch, file, limit)).rejects.toBeInstanceOf(
        BrainstormPathError
      )
    }
  })
})

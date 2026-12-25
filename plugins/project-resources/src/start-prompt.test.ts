import { expect, it } from 'vitest'
import { APP, nextOperation, PAGE, prepareResourceCommands } from './fixtures/command-caller'
import { prepareStarts, startOf, WORKTREE } from './fixtures/planned-start'

const mac = prepareResourceCommands()
const { call } = mac
const { shared, sharedTarget, plan } = prepareStarts(mac)
const DIGEST = 'b'.repeat(64)

const referencesIn = (prompt = '') =>
  prompt
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line): unknown => JSON.parse(line))

it('sends the goal and a line for each reference, without what stays on this computer', async () => {
  const link = await shared()
  await call('resources.annotate', {
    projectKey: APP,
    operationId: nextOperation(),
    id: link.id,
    expectedRevision: link.revision,
    description: 'Only for Dana',
    assumption: null,
    sourceRevision: null
  })
  const lines = await sharedTarget({
    kind: 'workspace-path',
    workspaceKey: WORKTREE,
    path: 'docs/plan.md',
    item: 'file',
    lines: { start: 4, end: 9, digest: DIGEST }
  })
  const quiet = await sharedTarget({ kind: 'snippet', text: 'The unannounced merger' })
  const ticked = await sharedTarget({
    kind: 'snippet',
    text: 'Build log: /Users/sam/private/build.log'
  })
  const input = { goal: 'Fix the login page\nKeep the tests green.' }
  const { preview } = startOf(
    await plan([], {
      ...input,
      resources: [
        { id: link.id },
        { id: lines.id },
        { id: quiet.id },
        { id: ticked.id, includeText: true }
      ]
    })
  )

  expect(preview?.title).toBe('Fix the login page')
  expect(preview?.prompt).toMatch(/^Fix the login page\nKeep the tests green\.\n\nThese saved/)
  expect(referencesIn(preview?.prompt)).toEqual([
    { id: link.id, title: 'Guide', kind: 'link', url: PAGE, revision: 3 },
    {
      id: lines.id,
      title: 'docs/plan.md:4-9',
      kind: 'workspace-path',
      path: 'docs/plan.md',
      lines: { start: 4, end: 9 },
      revision: 2
    },
    { id: quiet.id, title: 'Text snippet', kind: 'snippet', revision: 2 },
    {
      id: ticked.id,
      title: 'Build log: [redacted-path]',
      kind: 'snippet',
      revision: 2,
      text: 'Build log: [redacted-path]'
    }
  ])
  expect(preview?.prompt).not.toMatch(/Dana|merger|worktree:|\/work\/app|\/Users|b{20}/)
})

it('tells an investigation to change nothing and names the project to a Workstream', async () => {
  const file = await sharedTarget({ kind: 'project-path', path: 'docs/plan.md' })
  const investigation = startOf(await plan([file], { target: 'investigation', agent: undefined }))
  expect(investigation.preview?.prompt).toContain("Investigate and report. Don't change files")
  const workstream = startOf(await plan([file], { target: 'workstream', workspaceId: undefined }))
  expect(referencesIn(workstream.preview?.prompt)).toMatchObject([
    { project: 'App', path: 'docs/plan.md' }
  ])
})

it('refuses a goal with a credential, and text that is too long to send whole', async () => {
  const secret = `ghp_${'a1B2'.repeat(9)}`
  const link = await shared()
  const refused = await plan([link], { goal: `Log in with ${secret}` })
  expect(refused).toMatchObject({ ok: false, code: 'credentials_refused' })
  expect(JSON.stringify(refused)).not.toContain(secret)

  // Too many characters, then few enough characters that take too many bytes.
  for (const text of ['a'.repeat(2000), '語'.repeat(1400)]) {
    const snippets: { id: string; includeText: boolean }[] = []
    for (let index = 10; index < 30; index += 1) {
      const target = { kind: 'snippet', text: `${index}${text.slice(2)}` }
      snippets.push({ id: (await sharedTarget(target)).id, includeText: true })
    }
    expect(await plan([], { resources: snippets })).toMatchObject({ code: 'start_too_large' })
    const few = snippets.slice(0, 5)
    expect(await plan([], { resources: few })).toMatchObject({ ok: true })
  }
})

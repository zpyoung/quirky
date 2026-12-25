import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import examples from '../../../../plugins/code-intelligence/src/contracts/flow-query-examples.json' with { type: 'json' }
import { APP_WORKSPACE } from '../../../../plugins/code-intelligence/src/fixtures/flow-workspace'
import { indexedAnalyzer } from '../../flow-queries/indexed-analyzer.test-fixture'
import { CODE_PATH_TOOL, readCodePath } from './code-path-tool'

const [{ input: example }] = examples.examples
const question = { ask: 'trace_flow', start: example.start }

async function setup(files: Record<string, string> = examples.workspace) {
  const analyzer = indexedAnalyzer(files)
  await analyzer.refresh()
  const read = (input: unknown, workspaceId = 'w1') =>
    readCodePath({ input, workspaceId }, analyzer.plugins)
  return { ...analyzer, read }
}

it('gives a planning chat the answer and citations of the project tool', async () => {
  const { read, call, workspaceId } = await setup()
  const answer = await read(question)
  const { value } = Object(
    await call('cited_summary', { question: { ...question, index: { workspaceId } } })
  )
  expect(answer).toMatchObject({ status: 'ok', text: value.text, citations: value.citations })
  expect(value.citations.length).toBeGreaterThan(1)
  expect(Buffer.byteLength(value.text)).toBeLessThanOrEqual(3000)
})

it('says how to go on in the project tool where a short answer stopped', async () => {
  const { read, call } = await setup(APP_WORKSPACE)
  const { question: asked, cursor, shown } = Object(await read({ ...question, maxBytes: 1024 }))
  const { ask, ...input } = asked
  const whole = Object(await call(ask, input)).value.steps
  expect(shown).toBeLessThan(whole.length)
  expect(await call(ask, { ...input, cursor })).toMatchObject({
    ok: true,
    value: { steps: whole.slice(shown) }
  })
})

it('answers for the workspace of the chat only, and takes no command', async () => {
  const { read, invokeCommand } = await setup()
  expect(await read(question, 'w2')).toMatchObject({
    status: 'unavailable',
    reason: 'not-granted'
  })
  for (const extra of [{ index: { workspaceId: 'worktree:w2' } }, { command: 'cat /etc/hosts' }]) {
    await expect(read({ ...question, ...extra })).rejects.toThrow('Unrecognized key')
  }
  expect(invokeCommand).not.toHaveBeenCalled()
})

it('says so when there is no provider', async () => {
  expect(await readCodePath({ input: question, workspaceId: 'w1' }, null)).toMatchObject({
    status: 'unavailable',
    reason: 'not-enabled'
  })
})

it('is a tool that a bundled plugin declares', () => {
  const read = (path: string) =>
    JSON.parse(readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8'))
  const tools = read('config/plugin-projects.json')
    .flatMap(
      (name: string) => read(`plugins/${name}/quirky-plugin.json`).contributes.chatWorkflows ?? []
    )
    .flatMap((workflow: { tools: unknown[] }) => workflow.tools)
  expect(tools).toContainEqual(expect.objectContaining({ id: CODE_PATH_TOOL, input: 'json' }))
})

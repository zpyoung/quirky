import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import { withTracker } from './helpers/issue-plugin-host'
import { test, expect } from './helpers/quirky-app'

const key = 'quirky.issues'
const project = 'folder:archive'

test('the shipped CLI advertises project tools without native tracker commands or aliases', async () => {
  const directory = test.info().outputPath('cli-profile')
  const run = (...args: string[]) => runCompiledQuirkyCli(directory, args)
  const context = await run('agent-context', '--json')
  const { commands } = z
    .object({ commands: z.array(z.object({ command: z.string() })) })
    .parse(context.json)
  const names = commands.map(({ command }) => command)
  expect(names).toEqual(
    expect.arrayContaining([
      'plugin tools',
      'plugin call',
      'plugin mcp',
      'ledger list',
      'linear issue',
      'jira issue'
    ])
  )
  expect(names.some((name) => name.startsWith('issue '))).toBe(false)
  const help = await run('--help')
  expect(help.stdout).toContain('plugin tools')
  expect(help.stdout).not.toMatch(/^\s*issue /m)
  for (const args of [
    ['issue', 'list'],
    ['issue', 'workflow', 'list']
  ]) {
    const result = await run(...args)
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('Unknown command')
  }
})

test('the installed CLI and MCP stdio use the same tool catalog, revisions and owner grants', async () => {
  test.skip(
    !existsSync(resolve('plugins/issues/quirky-plugin.json')),
    'Optional tracker package is absent'
  )
  test.setTimeout(180000)
  await withTracker('runtime', async (host) => {
    const run = (...args: string[]) =>
      runCompiledQuirkyCli(host.userDataDir, ['plugin', ...args, '--json'], 30000)
    const tool = (name: string, input: unknown) =>
      run('call', key, name, '--project', project, '--input', JSON.stringify(input))
    const list = () => run('tools', key, '--project', project)
    const output = await list()
    expect(output.code, output.stderr).toBe(0)
    const catalog = z
      .object({
        skill: z.object({ instructions: z.string() }),
        tools: z.array(z.object({ name: z.string() }))
      })
      .parse(output.json)
    const names = catalog.tools.map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['create', 'claim', 'undo', 'workflow_runs_get']))
    expect(names).not.toContain('approval_decide')
    expect(names).not.toContain('workflow_review')
    expect((await run('tools', key, '--project', 'folder:elsewhere')).code).not.toBe(0)
    const title = 'Report a broken workspace link'
    const input = { kind: 'bug', title }
    const filed = await tool('create', input)
    expect(filed.json, filed.stderr).toMatchObject({
      ok: true,
      value: { kind: 'created', issue: { id: 'ARC-1', filedBy: { kind: 'unknown-agent' } } }
    })
    const issue = z
      .object({ value: z.object({ issue: z.object({ id: z.string(), revision: z.number() }) }) })
      .parse(filed.json).value.issue
    const client = new Client({ name: 'project-tracker-check', version: '1' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve('out/cli/index.js'), 'plugin', 'mcp', key, '--project', project],
      env: { QUIRKY_USER_DATA_PATH: host.userDataDir, QUIRKY_DEV_CLI_INVOCATION: '1' },
      stderr: 'pipe'
    })
    try {
      await client.connect(transport)
      expect(client.getInstructions()).toBe(catalog.skill.instructions)
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(names)
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args })
        const [item] = z
          .array(z.object({ type: z.literal('text'), text: z.string() }))
          .parse(result.content)
        return z
          .object({ ok: z.boolean(), value: z.unknown().optional(), code: z.string().optional() })
          .parse(JSON.parse(item.text))
      }
      const id = issue.id
      expect(await call('create', input)).toMatchObject({
        ok: true,
        value: { kind: 'duplicates', matches: [{ issue: { id } }] }
      })
      expect(await call('comment', { id, body: 'Confirmed via MCP' })).toMatchObject({ ok: true })
      expect(
        await call('update', { id, ifRevision: issue.revision, priority: 'high' })
      ).toMatchObject({ ok: true, value: { issue: { priority: 'high' } } })
      expect(
        (await tool('update', { id, ifRevision: issue.revision, priority: 'low' })).json
      ).toMatchObject({ ok: false, code: 'conflict' })
      expect((await tool('show', { id })).json).toMatchObject({
        ok: true,
        value: {
          issue: { title, priority: 'high' },
          activity: expect.arrayContaining([expect.objectContaining({ body: 'Confirmed via MCP' })])
        }
      })
      for (const title of ['Keep the link', 'Rebuild the link']) {
        expect(await call('decision_create', { title, relatedIssueIds: [id] })).toMatchObject({
          ok: true
        })
      }
      const page = await call('decisions', { limit: 1 })
      expect(page).toMatchObject({ ok: true, value: { items: [{ id: 'ARC-D2' }] } })
      const { cursor } = z
        .object({ cursor: z.object({ key: z.string(), number: z.number() }) })
        .parse(page.value)
      expect((await tool('decisions', { cursor })).json).toMatchObject({
        ok: true,
        value: { items: [{ id: 'ARC-D1' }], cursor: null }
      })
      expect((await tool('decision_show', { id: 'ARC-D1' })).json).toMatchObject({
        ok: true,
        value: { decision: { relatedIssueIds: [id] } }
      })
      expect(await call('list', { target: { project: 'folder:private' } })).toMatchObject({
        ok: false,
        code: 'invalid_argument'
      })
      const workflow = 'annotate'
      const yaml = `id: annotate
name: Flag new bugs
claims_issue: false
approval: ask
max_active: 1
trigger:
  type: issue
  match: { kind: [bug] }
  accept_automation_filed: false
start: tell
steps:
  tell:
    notify: { to: [desktop], text: "Investigate" }
    next: end
`
      expect((await tool('workflow_save', { workflow, yaml, ifRevision: 0 })).json).toMatchObject({
        ok: true,
        value: { status: 'saved', workflow: { liveRev: 1, enabled: false } }
      })
      expect(await call('workflow_save', { workflow, yaml, ifRevision: 0 })).toMatchObject({
        ok: false,
        code: 'conflict'
      })
      expect(await call('workflow_reorder', { workflows: [workflow] })).toMatchObject({ ok: true })
      expect(await call('workflow_archive', { workflow })).toMatchObject({ ok: true })
      expect(await call('workflow_restore', { workflow })).toMatchObject({
        ok: true,
        value: { workflow: { enabled: false } }
      })
      expect(await call('workflow_set_enabled', { workflow, enabled: true })).toMatchObject({
        ok: true,
        value: { status: 'proposed', proposedRev: 2 }
      })
      expect((await tool('workflow_get', { workflow })).json).toMatchObject({
        ok: true,
        value: {
          workflow: { enabled: false, liveRev: 1, proposed: { yaml, proposesEnable: true } }
        }
      })
      await host.client.call('plugins.setEnabled', { pluginKey: key, enabled: false })
      await expect(client.listTools()).rejects.toThrow()
      expect((await list()).code).not.toBe(0)
    } finally {
      await client.close()
    }
    await host.client.call('plugins.setEnabled', { pluginKey: key, enabled: true })
    await host.restartServeProcess()
    expect((await tool('show', { id: issue.id })).json).toMatchObject({
      ok: true,
      value: { issue: { title, priority: 'high' } }
    })
    host.env.QUIRKY_PLUGIN_RECOVERY = '1'
    await host.restartServeProcess()
    expect((await list()).code).not.toBe(0)
    expect((await tool('show', { id: issue.id })).code).not.toBe(0)
    expect((await host.client.call('plugins.protocol')).result).toMatchObject({ majors: [1, 2] })
  })
})

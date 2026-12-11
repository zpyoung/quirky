import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { spawnSourceControlAgent } from '../source-control-agent-launch'
import { generateDictationCleanup } from './dictation-cleanup-generation-request'

vi.mock(import('../source-control-agent-launch'), () => ({ spawnSourceControlAgent: vi.fn() }))

afterEach(() => vi.mocked(spawnSourceControlAgent).mockReset())

const input = {
  text: 'could you move it to friday',
  voice: undefined,
  terms: [],
  params: { agentId: 'claude', model: 'haiku' },
  target: { kind: 'local', cwd: '/tmp/quirky-dictation-cleanup' }
} as const

it('does not retry the cleanup with tools when strict MCP is refused', async () => {
  const spawn = vi.mocked(spawnSourceControlAgent)
  spawn.mockImplementation(({ args }) => {
    const child = new (class extends ChildProcess {
      override stdin = new PassThrough()
      override stdout = new PassThrough()
      override stderr = new PassThrough()
    })()
    queueMicrotask(() => {
      if (args.includes('--strict-mcp-config')) {
        child.stderr.emit(
          'data',
          Buffer.from('You cannot use --strict-mcp-config when an enterprise MCP config is present')
        )
        child.emit('close', 1)
      } else {
        child.stdout.emit('data', Buffer.from('Could you move it to Friday?'))
        child.emit('close', 0)
      }
    })
    return child
  })

  expect(await generateDictationCleanup(input)).toMatchObject({
    success: false,
    errorCode: 'agent_failed',
    errorParams: { agent: 'Claude' }
  })
  expect(spawn).toHaveBeenCalledOnce()
  expect(spawn.mock.calls[0]?.[0].args.join('\n')).toContain('--tools\n\n--mcp-config')
})

it('does not launch an agent that cannot run tool-free', async () => {
  expect(
    await generateDictationCleanup({ ...input, params: { agentId: 'codex', model: 'gpt-5.5' } })
  ).toMatchObject({ success: false, errorCode: 'invalid_config' })
  expect(spawnSourceControlAgent).not.toHaveBeenCalled()
})

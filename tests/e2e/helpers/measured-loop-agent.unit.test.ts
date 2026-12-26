import { spawn, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { runProcess } from '@quirky/process-host'
import { afterEach, describe, expect, it } from 'vitest'
import { estimateCostUsd } from '../../../src/main/claude-usage/claude-model-pricing'
import { parseClaudeUsageFile } from '../../../src/main/claude-usage/transcript-record-parser'
import { NO_TOKENS } from '../../../src/main/claude-usage/claude-billable-tokens'
import { parseClaudeResult } from '../../../src/main/fork-loops/loop-claude-result'
import { buildCriticPrompt } from '../../../src/main/fork-loops/loop-critic-prompt'
import { evaluatorArgs } from '../../../src/main/fork-loops/loop-evaluator'
import {
  buildRubricPrompt,
  parseRubricAnswers
} from '../../../src/main/fork-loops/loop-rubric-prompt'
import { askRubricAssessor } from '../../../src/main/fork-loops/loop-rubric-runner'
import { createMeasuredLoopAgent, type MeasuredLoopAgent } from './measured-loop-agent'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

const NONCE = 'a1b2c3'
const DIFF = { id: 'diff', kind: 'diff', text: '-  tokens.push(comma)', unavailable: null } as const
const FINDING = {
  claim: 'The parser drops trailing commas.',
  requirement: 'Keep every token.',
  artifact: 'diff',
  quote: DIFF.text
}

function scratch(): string {
  const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'measured-loop-test-')))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

const ask = (agent: MeasuredLoopAgent, input: string, args = evaluatorArgs('claude')) =>
  runProcess({
    program: process.execPath,
    args: [path.join(agent.directory, 'claude'), ...args],
    input,
    env: process.env,
    timeoutMs: 20_000
  })

const askForJson = async (agent: MeasuredLoopAgent, input: string) =>
  parseClaudeResult(
    (await ask(agent, input, evaluatorArgs('claude', { outputFormat: 'json' }))).stdout
  )

type Hook = { url: string; event: string; sessionId: string }

async function hookServer(): Promise<{ port: number; hooks: Hook[] }> {
  const hooks: Hook[] = []
  const server: Server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', () => {
      const { payload } = JSON.parse(body)
      hooks.push({
        url: request.url ?? '',
        event: payload.hook_event_name,
        sessionId: payload.session_id
      })
      response.writeHead(204).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => server.close())
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('The hook server has no port')
  }
  return { port: address.port, hooks }
}

function launch(
  agent: MeasuredLoopAgent,
  cli: string,
  port: number,
  home: string,
  args: string[] = []
): ChildProcess {
  const child = spawn(process.execPath, [path.join(agent.directory, cli), ...args], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      QUIRKY_AGENT_HOOK_PORT: String(port),
      QUIRKY_PANE_KEY: 'tab:pane'
    },
    stdio: ['pipe', 'ignore', 'inherit']
  })
  cleanups.push(() => child.kill())
  return child
}

describe('the measured loop agent', () => {
  it('answers a rubric and a critic prompt in the form the host reads, with a cost', async () => {
    const agent = createMeasuredLoopAgent(
      [],
      {},
      {
        answers: {
          costUsd: 0.25,
          rubric: [
            { clear: { score: 1, artifact: 'diff', quote: DIFF.text, rationale: 'It is.' } },
            { clear: { score: 0, artifact: 'diff', quote: DIFF.text, rationale: 'It is not.' } }
          ],
          critic: [{ objections: [FINDING] }, { objections: [], fixed: FINDING }]
        }
      }
    )
    const rubric = buildRubricPrompt({
      nonce: NONCE,
      requirements: 'Keep every token.',
      artifacts: [DIFF],
      rubric: {
        version: 1,
        id: 'style',
        revision: 1,
        criteria: [
          {
            id: 'clear',
            name: 'Clear',
            role: 'mandatory',
            anchors: [
              { score: 0, observable: 'No' },
              { score: 1, observable: 'Yes' }
            ],
            passAt: 1,
            evidence: ['diff']
          }
        ],
        minimumScored: 0
      }
    })
    const first = await askForJson(agent, rubric)
    const second = await askForJson(agent, rubric)
    expect(first?.usage).toEqual({ costUsd: 0.25, quality: 'estimated' })
    expect(
      [first, second].map((answer) => parseRubricAnswers(answer?.reply ?? '', NONCE)?.clear)
    ).toEqual([
      { score: 1, evidence: [{ artifactId: 'diff', quote: DIFF.text }], rationale: 'It is.' },
      { score: 0, evidence: [{ artifactId: 'diff', quote: DIFF.text }], rationale: 'It is not.' }
    ])

    const review = (open: Parameters<typeof buildCriticPrompt>[0]['open']) =>
      buildCriticPrompt({ nonce: NONCE, requirements: 'Keep.', artifacts: [DIFF], open })
    const objected = await askForJson(agent, review([]))
    expect(parseRubricAnswers(objected?.reply ?? '', NONCE)).toEqual({
      objections: [FINDING],
      earlier: []
    })
    const cleared = await askForJson(
      agent,
      review([
        {
          ...FINDING,
          id: 'r1-1',
          scope: 'loop',
          objectiveRevision: 1,
          raised: { review: 1, subject: 'x', n: 1, attempt: 0, builderSession: 1 },
          state: 'open',
          closed: null
        }
      ])
    )
    expect(parseRubricAnswers(cleared?.reply ?? '', NONCE)).toMatchObject({
      objections: [],
      earlier: [{ finding: 'r1-1', state: 'fixed', artifact: 'diff', quote: DIFF.text }]
    })
    expect(agent.answered()).toEqual(['rubric', 'rubric', 'critic', 'critic'])
    expect(agent.remove).not.toThrow()
  })

  it('sees the pictures it is sent, which it proves by the one the host drew', async () => {
    const answer = { score: 1, artifact: 'screen', quote: 'a legend', rationale: 'It has one.' }
    const agent = createMeasuredLoopAgent([], {}, { answers: { rubric: [{ legend: answer }] } })
    cleanups.push(agent.remove)
    const judged = await askRubricAssessor({
      cli: {
        run: async ({ args, input }) => {
          const result = parseClaudeResult((await ask(agent, input, args)).stdout)
          return result?.reply == null
            ? { ok: false, error: 'no result' }
            : { ok: true, stdout: result.reply, picturesShown: result.picturesShown }
        }
      },
      binary: 'claude',
      buildPrompt: (nonce) =>
        `You are judging a piece of work against a rubric.\nRESULT-${nonce}: {}`,
      pictures: [{ mediaType: 'image/png', data: 'AAAA' }],
      readAnswers: parseRubricAnswers,
      grant: { maxCostUsd: 1, report: () => undefined },
      signal: new AbortController().signal
    })
    expect(judged).toMatchObject({ failure: null, answers: { legend: { score: 1 } } })
  }, 30_000)

  it('fails the test that asked something nobody scripted', async () => {
    const agent = createMeasuredLoopAgent([], {}, { answers: { draft: [{ goal: 'complete' }] } })
    const suggested = await ask(agent, 'You suggest how to measure the goal of a prompt that')
    expect(suggested.stdout).toBe('{"goal":"complete"}')
    expect((await ask(agent, 'Write me a poem')).code).toBe(1)
    expect(agent.remove).toThrow('Write me a poem')
  })

  it("does an iteration's work and leaves a transcript that costs what was asked for", async () => {
    const agent = createMeasuredLoopAgent(
      [{ 'score.txt': '7', 'screen.png': { base64: 'iVBORw==' } }],
      {},
      { costsUsd: [0.5] }
    )
    cleanups.push(agent.remove)
    const home = scratch()
    const { port, hooks } = await hookServer()
    launch(agent, 'claude', port, home).stdin?.write('This is iteration 1.')
    await expect.poll(() => hooks.length, { timeout: 15_000 }).toBe(2)

    expect(readFileSync(path.join(home, 'score.txt'), 'utf8')).toBe('7')
    expect(readFileSync(path.join(home, 'screen.png'), 'hex')).toBe('89504e47')
    const directory = path.join(home, '.claude', 'projects', 'e2e-loop')
    const [turn] = await parseClaudeUsageFile(path.join(directory, readdirSync(directory)[0]!))
    expect(turn?.sessionId).toBe(hooks[0]?.sessionId)
    expect(
      estimateCostUsd(turn?.model ?? null, { ...NO_TOKENS, inputTokens: turn?.inputTokens ?? 0 })
    ).toBe(0.5)
  }, 30_000)

  it('is a pipeline stage that stays at work, once, whichever way its brief arrives', async () => {
    const agent = createMeasuredLoopAgent([], {}, { stageCostUsd: 1.25 })
    cleanups.push(agent.remove)
    const home = scratch()
    const { port, hooks } = await hookServer()
    const brief = 'Hand over with stage_advance {"launch":"stage_1"}'
    launch(agent, 'claude', port, home, ['--', brief]).stdin?.write(brief)
    await expect.poll(() => agent.stagePrompts().length, { timeout: 15_000 }).toBe(1)
    const directory = path.join(home, '.claude', 'projects', 'e2e-loop')
    await expect.poll(() => existsSync(directory), { timeout: 15_000 }).toBe(true)
    expect(agent.stagePrompts()[0]).toContain('"launch":"stage_1"')
    expect(hooks.map(({ event }) => event)).toEqual(['UserPromptSubmit'])
  }, 30_000)

  it('runs its commands in iteration 1 with the environment of its own terminal', async () => {
    const agent = createMeasuredLoopAgent([])
    cleanups.push(agent.remove)
    const home = scratch()
    const cli = path.join(home, 'out', 'cli')
    mkdirSync(cli, { recursive: true })
    writeFileSync(
      path.join(cli, 'index.js'),
      'const { QUIRKY_PANE_KEY, QUIRKY_USER_DATA_PATH } = process.env\nconsole.log(QUIRKY_PANE_KEY, QUIRKY_USER_DATA_PATH, ...process.argv.slice(2))'
    )
    agent.setCommands('/profile', [['agent', 'launch']], path.join(cli, 'index.js'))
    const { port, hooks } = await hookServer()
    launch(agent, 'claude', port, home).stdin?.write('This is iteration 1.')
    await expect.poll(() => hooks.length, { timeout: 15_000 }).toBe(2)
    expect(agent.commandResults()).toEqual([
      { args: ['agent', 'launch'], code: 0, output: 'tab:pane /profile agent launch\n' }
    ])
  }, 30_000)

  it("does the same work as codex, through Codex's hooks", async () => {
    const agent = createMeasuredLoopAgent([{}, { 'score.txt': '9' }], {}, { codex: true })
    cleanups.push(agent.remove)
    const home = scratch()
    const { port, hooks } = await hookServer()
    launch(agent, 'codex', port, home).stdin?.write('This is iteration 2.')
    await expect.poll(() => hooks.length, { timeout: 15_000 }).toBe(2)
    expect(hooks.map(({ url, event }) => `${url} ${event}`)).toEqual([
      '/hook/codex UserPromptSubmit',
      '/hook/codex Stop'
    ])
    expect(readFileSync(path.join(home, 'score.txt'), 'utf8')).toBe('9')
  }, 30_000)
})

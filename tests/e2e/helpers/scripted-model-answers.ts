import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

type Citation = { artifact: string; quote: string }

/** Answers to the host's own model calls, in order. The last of a list also answers later calls. */
export type ScriptedModelAnswers = {
  /** Suggested goals, as the drafting prompt asks for them. */
  draft?: readonly Record<string, unknown>[]
  evaluator?: readonly { verdict: 'met' | 'not-met'; reason: string }[]
  /** Scores by criterion ID. */
  rubric?: readonly Record<string, Citation & { score: number | null; rationale: string }>[]
  /** `fixed` shows that every earlier finding is fixed; without it they stay open. */
  critic?: readonly {
    objections: readonly (Citation & { claim: string; requirement: string })[]
    fixed?: Citation
  }[]
  /** What each call says it cost. */
  costUsd?: number
}

const UNEXPECTED_LOG = 'unexpected-prompts.log'
const ASKED_LOG = 'answered-prompts.log'
const DEFAULT_CALL_COST_USD = 0.01

/** CommonJS that answers one `claude -p` call from the script and exits; other launches go on. */
export function scriptedModelAnswersSource(answers: ScriptedModelAnswers): string {
  return `
const PROMPT_OPENINGS = {
  draft: 'You suggest how to measure the goal of a prompt',
  evaluator: 'You are judging whether a coding agent has satisfied a completion condition.',
  rubric: 'You are judging a piece of work against a rubric.',
  critic: 'You are reviewing finished work for defects.'
}

// what \`claude -p --input-format stream-json\` reads: one user message, pictures before the prompt
function readStreamedMessage(input) {
  const { type, message } = JSON.parse(input)
  const content = type === 'user' && message.role === 'user' ? message.content : []
  return {
    prompt: content.at(-1).text,
    pictures: content.slice(0, -1).map(({ source }) => Buffer.from(source.data, 'base64'))
  }
}

/** The colours of the squares in the host's control picture, read from its pixels. */
function squaresOf(png) {
  const data = png.indexOf('IDAT')
  const rows = require('node:zlib').inflateSync(
    png.subarray(data + 4, data + 4 + png.readUInt32BE(data - 4))
  )
  const side = png.readUInt32BE(20)
  const names = { 100: 'red', '010': 'green', '001': 'blue', 110: 'yellow', '000': 'black', 111: 'white' }
  return Array.from({ length: png.readUInt32BE(16) / side }, (_, square) => {
    const at = 1 + (square * side + side / 2) * 3
    return names[[...rows.subarray(at, at + 3)].map((value) => (value > 128 ? 1 : 0)).join('')]
  })
}

function answerPrintedPrompt() {
  const fs = require('node:fs')
  const path = require('node:path')
  const answers = ${JSON.stringify(answers)}
  const askedLog = path.join(__dirname, ${JSON.stringify(ASKED_LOG)})
  const input = fs.readFileSync(0, 'utf8')
  const isStreamed = process.argv[process.argv.indexOf('--input-format') + 1] === 'stream-json'
  const { prompt, pictures } = isStreamed
    ? readStreamedMessage(input)
    : { prompt: input, pictures: [] }
  const control = pictures.length === 0 ? {} : { _control: squaresOf(pictures.at(-1)) }
  const kind = Object.keys(PROMPT_OPENINGS).find((name) => prompt.startsWith(PROMPT_OPENINGS[name]))
  const script = answers[kind]
  if (!script?.length) {
    fs.appendFileSync(
      path.join(__dirname, ${JSON.stringify(UNEXPECTED_LOG)}),
      JSON.stringify(prompt.slice(0, 300)) + '\\n'
    )
    process.stderr.write('No scripted answer for this prompt\\n')
    process.exit(1)
  }
  const asked = fs.existsSync(askedLog) ? fs.readFileSync(askedLog, 'utf8').split('\\n') : []
  const turn = asked.filter((name) => name === kind).length
  const answer = script[Math.min(turn, script.length - 1)]
  fs.appendFileSync(askedLog, kind + '\\n')
  const resultLine = (value) =>
    [...prompt.matchAll(/^(RESULT-\\w+): /gm)].at(-1)[1] + ': ' + JSON.stringify(value)
  const reply = {
    draft: () => JSON.stringify(answer),
    evaluator: () => 'VERDICT: ' + answer.verdict + '\\nREASON: ' + answer.reason,
    rubric: () =>
      resultLine(
        {
          ...Object.fromEntries(
            Object.entries(answer).map(([id, { score, artifact, quote, rationale }]) => [
              id,
              { score, evidence: [{ artifactId: artifact, quote }], rationale }
            ])
          ),
          ...control
        }
      ),
    critic: () =>
      resultLine({
        objections: answer.objections,
        earlier: [...prompt.matchAll(/^Finding (\\S+): /gm)].map(([, finding]) =>
          answer.fixed ? { finding, state: 'fixed', ...answer.fixed } : { finding, state: 'open' }
        )
      })
  }[kind]()
  const format = process.argv[process.argv.indexOf('--output-format') + 1]
  if (format === 'stream-json') {
    process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init' }) + '\\n')
    if (process.argv.includes('--replay-user-messages')) {
      process.stdout.write(JSON.stringify({ ...JSON.parse(input), isReplay: true }) + '\\n')
    }
  }
  process.stdout.write(
    format === 'json' || format === 'stream-json'
      ? JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: reply,
          total_cost_usd: answers.costUsd ?? ${DEFAULT_CALL_COST_USD},
          modelUsage: { 'scripted-model': {} }
        })
      : reply
  )
}

if (process.argv.includes('-p')) {
  answerPrintedPrompt()
  return
}
`
}

function logLines(directory: string, name: string): string[] {
  const file = path.join(directory, name)
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
}

/** The kinds of prompt answered so far, oldest first. */
export function answeredPrompts(directory: string): string[] {
  return logLines(directory, ASKED_LOG)
}

/** Fails the test that made a model call nobody scripted. */
export function assertOnlyScriptedPrompts(directory: string): void {
  const unexpected = logLines(directory, UNEXPECTED_LOG)
  if (unexpected.length > 0) {
    throw new Error(`The fake claude had no answer for: ${unexpected.join('\n')}`)
  }
}

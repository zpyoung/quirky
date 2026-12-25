import { createInterface } from 'node:readline'
import { Writable, type Readable } from 'node:stream'
import { RuntimeClientError } from '../runtime/types'

export type ApprovalTerminal = {
  /** True when both stdin and stdout are a person's terminal. */
  interactive: () => boolean
  ask: (question: string) => Promise<string>
}

export type SecretTerminal = ApprovalTerminal & {
  /** Shows nothing of what is typed; null when the prompt was left without an answer. */
  askSecret: (question: string) => Promise<string | null>
}

type TerminalInput = Readable & { isTTY?: boolean }

function askWith(input: TerminalInput, output: Writable, question: string): Promise<string | null> {
  return new Promise((resolve) => {
    const rl = createInterface({ input, output, terminal: input.isTTY })
    // Without a SIGINT listener readline only pauses on Ctrl-C, leaving the prompt hanging.
    rl.on('SIGINT', () => rl.close())
    rl.on('close', () => resolve(null))
    rl.question(question, (answer) => {
      resolve(answer)
      rl.close()
    })
  })
}

export async function askHidden(
  input: TerminalInput,
  output: Writable,
  question: string
): Promise<string | null> {
  output.write(question)
  const hidden = new Writable({ write: (_chunk, _encoding, done) => done() })
  const answer = await askWith(input, hidden, '')
  output.write('\n')
  return answer
}

export const processTerminal: SecretTerminal = {
  interactive: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
  ask: async (question) => (await askWith(process.stdin, process.stdout, question)) ?? '',
  askSecret: (question) => askHidden(process.stdin, process.stdout, question)
}

export async function confirmAtTerminal(
  terminal: ApprovalTerminal,
  what: string
): Promise<boolean> {
  if (!terminal.interactive()) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Approving needs an interactive terminal on stdin and stdout.'
    )
  }
  const answer = await terminal.ask(`Type yes to allow ${what}: `)
  return answer.trim().toLowerCase() === 'yes'
}

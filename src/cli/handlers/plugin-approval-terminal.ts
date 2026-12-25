import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { RuntimeClientError } from '../runtime/types'

export type ApprovalTerminal = {
  /** True when both stdin and stdout are a person's terminal. */
  interactive: () => boolean
  ask: (question: string) => Promise<string>
}

export type SecretTerminal = ApprovalTerminal & {
  /** Shows nothing of what is typed. */
  askSecret: (question: string) => Promise<string>
}

function askWith(output: NodeJS.WritableStream, question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY })
    // Without a SIGINT listener readline only pauses on Ctrl-C, leaving the prompt hanging.
    rl.on('SIGINT', () => rl.close())
    rl.on('close', () => resolve(''))
    rl.question(question, (answer) => {
      resolve(answer)
      rl.close()
    })
  })
}

export const processTerminal: SecretTerminal = {
  interactive: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
  ask: (question) => askWith(process.stdout, question),
  async askSecret(question) {
    process.stdout.write(question)
    const answer = await askWith(new Writable({ write: (_chunk, _encoding, done) => done() }), '')
    process.stdout.write('\n')
    return answer
  }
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

import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import ts from 'typescript-api'
import { CompilerLibraries } from './compiler-libraries'
import type { LanguageServerReply } from './language-question'
import type { LanguageServerChannel } from './language-server-process'
import { TypescriptNavigation } from './typescript-navigation'
import { WorkspaceLanguageServers } from './workspace-language-servers'

const libraries = new CompilerLibraries(
  dirname(createRequire(__filename).resolve('typescript-api'))
)

type RunningServer = { root: string; crash: () => void; killed: boolean }

/** The real compiler over real files, in this process and held back while `gate` is set. */
export function inProcessLanguageServers() {
  const running: RunningServer[] = []
  const hold: { gate: Promise<void> | null; reached: () => void } = {
    gate: null,
    reached: () => {}
  }
  const start = ({
    root,
    configuration
  }: {
    root: string
    configuration: string | null
  }): LanguageServerChannel => {
    const navigation = new TypescriptNavigation(ts, libraries, root, configuration)
    const exit = Promise.withResolvers<void>()
    const server: RunningServer = { root, crash: exit.resolve, killed: false }
    running.push(server)
    let reply: (message: LanguageServerReply) => void = () => {}
    return {
      send: (question) => {
        const { gate } = hold
        void (async () => {
          const answer = navigation.answer(question)
          hold.reached()
          await gate
          reply({ type: 'answer', id: question.id, answer })
        })()
      },
      onReply: (listener) => {
        reply = listener
      },
      exited: exit.promise,
      kill: () => {
        server.killed = true
      }
    }
  }
  /** Keeps the next answer in the server until released, and says when it was computed. */
  const holdAnswers = () => {
    const gate = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    hold.gate = gate.promise
    hold.reached = reached.resolve
    return {
      reached: reached.promise,
      release: () => {
        hold.gate = null
        gate.resolve()
      }
    }
  }
  return { running, holdAnswers, servers: new WorkspaceLanguageServers(start, () => true) }
}

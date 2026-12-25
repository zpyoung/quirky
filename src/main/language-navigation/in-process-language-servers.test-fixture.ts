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
  const hold: { gate: Promise<void> | null; reached: () => void; passing: number } = {
    gate: null,
    reached: () => {},
    passing: 0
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
        void (async () => {
          const answer = navigation.answer(question)
          if (hold.gate && hold.passing-- <= 0) {
            hold.reached()
            await hold.gate
          }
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
  /** Keeps answers in the server until released, after `passing` more, and says when the first of
   *  them was computed. */
  const holdAnswers = (passing = 0) => {
    const gate = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    hold.gate = gate.promise
    hold.reached = reached.resolve
    hold.passing = passing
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

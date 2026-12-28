import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  PLUGIN_WORKER_TEXT_LIMIT,
  pluginWorkerParentMessageSchema,
  type PluginWorkerInit,
  type PluginInvocation,
  type PluginWorkerChildMessage
} from '../../shared/plugins/plugin-host-protocol'
import type { PluginEventName } from '../../shared/plugins/plugin-manifest'

/**
 * Message-loop core of the out-of-process plugin worker. Electron-free and
 * side-effect-free (send/import/exit are injected) so it unit-tests without
 * forking a real child process; `plugin-host-entry.ts` wires it to the fork
 * IPC channel.
 */

export type PluginHostCallError = Error & { code?: string }

/** API surface handed to a plugin's `activate(quirky)` export. Everything is
 *  EXPERIMENTAL until pluginApi v1 freezes. */
export type PluginWorkerQuirkyApi = {
  /** Register the handler for a command declared in the manifest. */
  commands: {
    register(commandId: string, handler: (args: unknown) => unknown): void
  }
  /** Handle an event the manifest subscribed to (`contributes.events`). */
  events: {
    on(event: PluginEventName, handler: (payload: unknown) => void | Promise<void>): void
  }
  /** Call a host API method (capability-gated host-side). */
  host: {
    call(method: string, params?: unknown): Promise<unknown>
  }
  /** Consented capability kinds (informational — the host re-gates). */
  grantedCapabilities: readonly string[]
  log(message: string): void
}

export type PluginWorkerRuntimeOptions = {
  send: (message: PluginWorkerChildMessage) => void
  importModule?: (specifier: string) => Promise<unknown>
  exit?: (code: number) => void
}

export type PluginWorkerRuntime = {
  handleMessage(raw: unknown): Promise<void>
}

function freezeSnapshot(value: unknown): unknown {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) {
      freezeSnapshot(child)
    }
  }
  return value
}

export function toErrorMessage(error: unknown): string {
  const text = error instanceof Error ? (error.stack ?? error.message) : String(error)
  return text.slice(0, PLUGIN_WORKER_TEXT_LIMIT)
}

export function createPluginWorkerRuntime(
  options: PluginWorkerRuntimeOptions
): PluginWorkerRuntime {
  const send = options.send
  const importModule = options.importModule ?? ((specifier: string) => import(specifier))
  const exit = options.exit ?? ((code: number) => process.exit(code))
  const commandHandlers = new Map<
    string,
    (args: unknown, invocationId: number, invocation?: PluginInvocation) => unknown
  >()
  const eventHandlers = new Map<
    string,
    ((payload: unknown, eventId: number) => void | Promise<void>)[]
  >()
  const pendingHostCalls = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: PluginHostCallError) => void }
  >()
  let nextHostCallId = 0
  let initialized = false
  let shuttingDown = false
  let deactivate: (() => unknown) | null = null

  function callHost(
    method: string,
    params: unknown,
    invocationId?: number,
    eventId?: number
  ): Promise<unknown> {
    const callId = nextHostCallId++
    return new Promise<unknown>((resolve, reject) => {
      pendingHostCalls.set(callId, { resolve, reject })
      send({
        type: 'hostCall',
        callId,
        method,
        params,
        ...(eventId === undefined ? {} : { eventId }),
        ...(invocationId === undefined ? {} : { invocationId })
      })
    })
  }

  async function handleInit(input: PluginWorkerInit): Promise<void> {
    if (initialized) {
      send({ type: 'log', level: 'warn', message: 'ignoring duplicate init message' })
      return
    }
    initialized = true
    // Why: file URL import keeps ESM plugin entries working whatever characters the path holds.
    // Why: manifest paths accept either portable separator; split explicitly
    // so a Windows-authored plugin also imports on macOS/Linux and vice versa.
    const entryUrl = pathToFileURL(join(input.pluginRoot, ...input.mainEntry.split(/[\\/]/))).href
    const module = (await importModule(entryUrl)) as { default?: unknown; deactivate?: unknown }
    const activate = module?.default
    if (input.prepare) {
      if (
        !activate ||
        typeof activate !== 'object' ||
        !('prepare' in activate) ||
        typeof activate.prepare !== 'function'
      ) {
        throw new Error('API 2 requires prepare(registry)')
      }
      const { commands, activationId, contracts, events, workflows = [] } = input.prepare
      const workflowContext = (invocationId?: number, eventId?: number) => {
        const method =
          (name: string) =>
          (params: unknown = {}) =>
            callHost(name, params, invocationId, eventId)
        return {
          projects: { catalog: method('projects.catalog') },
          botItems: { list: method('botItems.list'), execute: method('botItems.execute') },
          projectAlerts: { send: method('projectAlerts.send') },
          executionSnapshots: {
            supportsScopeReads: true,
            supportsScopeExecution: true,
            readState: method('executionSnapshots.readState'),
            run: method('executionSnapshots.run')
          },
          sourceSnapshots: {
            open: method('sourceSnapshots.open'),
            list: method('sourceSnapshots.list'),
            read: method('sourceSnapshots.read'),
            close: method('sourceSnapshots.close')
          },
          liveResources: {
            open: method('liveResources.open'),
            subscribe: method('liveResources.subscribe'),
            next: method('liveResources.next'),
            release: method('liveResources.release'),
            changed: method('liveResources.changed')
          },
          resourceCatalog: {
            list: method('resourceCatalog.list'),
            describe: method('resourceCatalog.describe'),
            read: method('resourceCatalog.read')
          },
          resourceViews: {
            preview: method('resourceViews.preview'),
            list: method('resourceViews.list'),
            open: method('resourceViews.open')
          },
          fileReferences: {
            pick: method('fileReferences.pick'),
            inspect: method('fileReferences.inspect'),
            open: method('fileReferences.open'),
            cite: method('fileReferences.cite'),
            openCited: method('fileReferences.openCited')
          },
          captures: {
            read: method('captures.read'),
            confirm: method('captures.confirm'),
            open: method('captures.open')
          },
          projectActivity: {
            sessions: method('projectActivity.sessions'),
            decisions: method('projectActivity.decisions'),
            open: method('projectActivity.open')
          },
          languageNavigation: {
            open: method('languageNavigation.open'),
            query: method('languageNavigation.query'),
            update: method('languageNavigation.update'),
            cancel: method('languageNavigation.cancel'),
            close: method('languageNavigation.close')
          },
          reviewNotes: {
            add: method('reviewNotes.add'),
            status: method('reviewNotes.status')
          },
          approvedRequirements: {
            list: method('approvedRequirements.list'),
            read: method('approvedRequirements.read'),
            verdicts: method('approvedRequirements.verdicts')
          },
          workEvidence: {
            list: method('workEvidence.list'),
            read: method('workEvidence.read')
          },
          workspaceTabs: {
            find: method('workspaceTabs.find'),
            open: method('workspaceTabs.open'),
            startTerminal: method('workspaceTabs.startTerminal')
          },
          agentUsage: {
            changes: method('agentUsage.changes'),
            session: method('agentUsage.session')
          },
          loopHistory: {
            list: method('loopHistory.list'),
            read: method('loopHistory.read')
          },
          workspaces: {
            createWorktree: method('workspaces.createWorktree'),
            removeWorktree: method('workspaces.removeWorktree'),
            createBareWorktree: method('workspaces.createBareWorktree'),
            discardPreview: method('workspaces.discardPreview'),
            discardWorktree: method('workspaces.discardWorktree'),
            createFolder: method('workspaces.createFolder'),
            deleteFolder: method('workspaces.deleteFolder'),
            inspect: method('workspaces.inspect'),
            readFile: method('workspaces.readFile'),
            writeFile: method('workspaces.writeFile'),
            copyFile: method('workspaces.copyFile')
          },
          sessions: {
            launch: method('sessions.launch'),
            stop: method('sessions.stop'),
            inspect: method('sessions.inspect'),
            setTitle: method('sessions.setTitle'),
            agents: method('sessions.agents'),
            cancelTurn: method('sessions.cancelTurn'),
            list: method('sessions.list'),
            send: method('sessions.send'),
            startChat: method('sessions.startChat'),
            continueChat: method('sessions.continueChat'),
            readChat: method('sessions.readChat'),
            readReply: method('sessions.readReply'),
            accessSupport: method('sessions.accessSupport'),
            receipt: method('sessions.receipt'),
            draftLoop: method('sessions.draftLoop'),
            loopStart: method('sessions.loopStart')
          },
          sessionChildren: {
            record: method('sessions.recordChild'),
            read: method('sessions.readChildren')
          },
          executionLeases: {
            acquire: method('executionLeases.acquire'),
            update: method('executionLeases.update'),
            release: method('executionLeases.release'),
            status: method('executionLeases.status')
          },
          ownerApprovals: {
            submit: method('ownerApprovals.submit'),
            withdraw: method('ownerApprovals.withdraw'),
            changes: method('ownerApprovals.changes'),
            acknowledge: method('ownerApprovals.acknowledge')
          },
          repositoryReviews: { inspect: method('repositoryReviews.inspect') },
          profile: { directory: method('profile.directory') },
          records: {
            get: method('records.get'),
            list: method('records.list'),
            commit: method('records.commit')
          },
          jobs: {
            enqueue: method('jobs.enqueue'),
            verify: method('jobs.verify'),
            checkpoint: method('jobs.checkpoint'),
            cancel: method('jobs.cancel'),
            wait: method('jobs.wait'),
            signal: method('jobs.signal')
          },
          checks: {
            wait: method('checks.wait'),
            control: method('checks.control'),
            status: method('checks.status')
          },
          agents: {
            completed: method('agents.completed'),
            inspect: method('agents.inspect'),
            start: method('agents.start'),
            message: method('agents.message')
          },
          availability: { check: method('availability.check') },
          requests: { send: method('requests.send'), verify: method('requests.verify') },
          plugins: { call: method('plugins.call') }
        }
      }
      let registering = true
      await activate.prepare({
        workflow(id: string, handler: (input: unknown) => unknown) {
          if (
            !registering ||
            typeof handler !== 'function' ||
            !workflows.includes(id) ||
            commandHandlers.has(id)
          ) {
            throw new Error('invalid workflow registration')
          }
          commandHandlers.set(id, (args) => handler(freezeSnapshot(args)))
        },
        on(event: PluginEventName, handler: (ctx: unknown, payload: unknown) => Promise<void>) {
          if (
            !registering ||
            !events.includes(event) ||
            typeof handler !== 'function' ||
            eventHandlers.has(event)
          ) {
            throw new Error('invalid event registration')
          }
          eventHandlers.set(event, [
            (payload, eventId) =>
              handler(
                {
                  ...workflowContext(undefined, eventId),
                  panels: {
                    publish: (topic: string, data: unknown) =>
                      callHost('panels.publish', { topic, data }, undefined, eventId)
                  }
                },
                payload
              )
          ])
        },
        command(id: string, handler: (context: unknown, input: unknown) => unknown) {
          if (
            !registering ||
            typeof handler !== 'function' ||
            workflows.includes(id) ||
            !commands.includes(id) ||
            commandHandlers.has(id)
          ) {
            throw new Error(`invalid command registration: ${id}`)
          }
          commandHandlers.set(id, (args, invocationId, invocation) =>
            handler(
              {
                contracts,
                ...workflowContext(invocationId),
                invocation,
                storage: {
                  set: (key: string, value: unknown) =>
                    callHost('storage.set', { key, value }, invocationId),
                  get: (key: string) => callHost('storage.get', { key }, invocationId),
                  keys: () => callHost('storage.keys', {}, invocationId)
                },
                secrets: {
                  set: (key: string, value: string) =>
                    callHost('secrets.set', { key, value }, invocationId),
                  get: (key: string) => callHost('secrets.get', { key }, invocationId),
                  delete: (key: string) => callHost('secrets.delete', { key }, invocationId)
                }
              },
              args
            )
          )
        }
      })
      registering = false
      if (eventHandlers.size !== events.length) {
        throw new Error('missing declared event handler')
      }
      if (commandHandlers.size !== commands.length) {
        throw new Error('missing declared command handler')
      }
      if ('dispose' in activate && typeof activate.dispose === 'function') {
        deactivate = activate.dispose.bind(activate)
      }
      send({ type: 'ready', activationId, events, commands: [...commandHandlers.keys()] })
      return
    }
    if (typeof activate !== 'function') {
      throw new Error(`plugin entry ${input.mainEntry} has no default-exported activate function`)
    }
    if (module.deactivate !== undefined && typeof module.deactivate !== 'function') {
      throw new Error(`plugin entry ${input.mainEntry} has a non-function deactivate export`)
    }
    deactivate = (module.deactivate as (() => unknown) | undefined) ?? null
    const quirky: PluginWorkerQuirkyApi = {
      commands: {
        register(commandId, handler) {
          commandHandlers.set(commandId, handler)
        }
      },
      events: {
        on(event, handler) {
          const handlers = eventHandlers.get(event) ?? []
          handlers.push(handler)
          eventHandlers.set(event, handlers)
        }
      },
      host: {
        call(method, params) {
          return callHost(method, params)
        }
      },
      grantedCapabilities: input.grantedCapabilities,
      log(message) {
        send({
          type: 'log',
          level: 'info',
          message: String(message).slice(0, PLUGIN_WORKER_TEXT_LIMIT)
        })
      }
    }
    await activate(quirky)
    send({ type: 'ready', commands: [...commandHandlers.keys()] })
  }

  return {
    async handleMessage(raw) {
      const parsed = pluginWorkerParentMessageSchema.safeParse(raw)
      if (!parsed.success) {
        send({ type: 'log', level: 'warn', message: 'ignoring malformed parent message' })
        return
      }
      const message = parsed.data
      try {
        switch (message.type) {
          case 'init': {
            await handleInit(message)
            return
          }
          case 'invokeCommand': {
            const handler = commandHandlers.get(message.commandId)
            if (!handler) {
              send({
                type: 'commandResult',
                callId: message.callId,
                ok: false,
                error: `no handler registered for command ${message.commandId}`
              })
              return
            }
            try {
              const value = await handler(message.args, message.callId, message.invocation)
              send({ type: 'commandResult', callId: message.callId, ok: true, value })
            } catch (error) {
              send({
                type: 'commandResult',
                callId: message.callId,
                ok: false,
                error: toErrorMessage(error)
              })
            }
            return
          }
          case 'deliverEvent': {
            const handlers = eventHandlers.get(message.event) ?? []
            let failed = handlers.length === 0
            for (const handler of handlers) {
              try {
                await handler(message.payload, message.eventId)
              } catch (error) {
                failed = true
                send({ type: 'log', level: 'error', message: toErrorMessage(error) })
              }
            }
            send({
              type: 'eventAck',
              eventId: message.eventId,
              ...(failed ? { failed: true } : {})
            })
            return
          }
          case 'hostResult': {
            const pending = pendingHostCalls.get(message.callId)
            if (!pending) {
              return
            }
            pendingHostCalls.delete(message.callId)
            if (message.ok) {
              pending.resolve(message.value)
            } else {
              const error: PluginHostCallError = new Error(message.error ?? 'host call failed')
              error.code = message.errorCode
              pending.reject(error)
            }
            return
          }
          case 'shutdown': {
            if (shuttingDown) {
              return
            }
            shuttingDown = true
            try {
              await deactivate?.()
            } catch (error) {
              send({ type: 'log', level: 'error', message: toErrorMessage(error) })
            }
            exit(0)
          }
        }
      } catch (error) {
        // Why: an init/activation failure leaves the worker useless; report
        // and die so the parent surfaces the error instead of hanging on
        // the ready timeout.
        send({ type: 'fatal', error: toErrorMessage(error) })
        exit(1)
      }
    }
  }
}

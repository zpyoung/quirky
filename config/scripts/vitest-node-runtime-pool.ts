import { isAbsolute, resolve } from 'node:path'
import { parse, stringify } from 'devalue'
import type { PoolOptions, PoolWorker, WorkerRequest } from 'vitest/node'
import { spawnProcess } from '@quirky/process-host'
import type { ChildProcessHandle } from '@quirky/process-host/process-spec'

class NodeRuntimeWorker implements PoolWorker {
  readonly name = 'node-runtime'
  readonly cacheFs = true
  private child: ChildProcessHandle | undefined
  private childClosed = false

  constructor(private readonly options: PoolOptions) {}

  async start(): Promise<void> {
    if (this.child) {
      return
    }
    const executable =
      this.options.env.QUIRKY_TEST_NODE_EXECUTABLE ?? this.options.env.npm_node_execpath
    if (!executable || !isAbsolute(executable)) {
      throw new Error('Node runtime contracts require pnpm test or run-vitest.mjs')
    }
    const child = spawnProcess({
      program: executable,
      args: [
        ...this.options.execArgv,
        resolve(this.options.project.config.root, 'config/scripts/vitest-node-runtime-worker.mjs')
      ],
      env: this.options.env,
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      serialization: 'json'
    })
    this.child = child
    this.childClosed = false
    child.once('close', () => {
      if (this.child === child) {
        this.childClosed = true
      }
    })
    child.stdout.on('error', (error) => this.options.project.vitest.logger.error(error))
    child.stderr.on('error', (error) => this.options.project.vitest.logger.error(error))
    for (const [source, destination] of [
      [child.stdout, this.options.project.vitest.logger.outputStream],
      [child.stderr, this.options.project.vitest.logger.errorStream]
    ] as const) {
      destination.setMaxListeners(destination.getMaxListeners() + 1)
      source.pipe(destination, { end: false })
    }
    await new Promise<void>((resolve, reject) => {
      const spawned = (): void => {
        child.off('error', failed)
        resolve()
      }
      const failed = (error: Error): void => {
        child.off('spawn', spawned)
        reject(error)
      }
      child.once('spawn', spawned)
      child.once('error', failed)
    })
  }

  on(event: string, callback: (arg: unknown) => void): void {
    this.worker.on(event, callback)
  }

  off(event: string, callback: (arg: unknown) => void): void {
    this.worker.off(event, callback)
  }

  send(message: WorkerRequest): void {
    this.worker.send(stringify(message))
  }

  deserialize(data: unknown): unknown {
    if (typeof data !== 'string') {
      throw new Error('Invalid Node Vitest worker message')
    }
    return parse(data)
  }

  async stop(): Promise<void> {
    const child = this.child
    if (!child) {
      return
    }
    try {
      if (child.pid && !this.childClosed) {
        await new Promise<void>((resolve, reject) => {
          const cleanup = (): void => {
            clearTimeout(force)
            clearTimeout(deadline)
            child.off('close', finished)
          }
          const finished = (): void => {
            cleanup()
            resolve()
          }
          const terminate = (signal: NodeJS.Signals): void => {
            try {
              child.kill(signal)
            } catch (error) {
              cleanup()
              reject(error)
            }
          }
          const running = child.exitCode === null && child.signalCode === null
          const force = running ? setTimeout(() => terminate('SIGKILL'), 500) : undefined
          const deadline = setTimeout(() => {
            cleanup()
            reject(new Error(`Node Vitest worker ${child.pid} did not close its output streams`))
          }, 2_000)
          child.once('close', finished)
          if (running) {
            terminate('SIGTERM')
          }
        })
      }
    } finally {
      for (const [source, destination] of [
        [child.stdout, this.options.project.vitest.logger.outputStream],
        [child.stderr, this.options.project.vitest.logger.errorStream]
      ] as const) {
        source?.unpipe(destination)
        destination.setMaxListeners(destination.getMaxListeners() - 1)
      }
      this.child = undefined
    }
  }

  private get worker(): ChildProcessHandle {
    if (!this.child) {
      throw new Error('Node Vitest worker is not running')
    }
    return this.child
  }
}

export const nodeRuntimePool = {
  name: 'node-runtime',
  createPoolWorker: (options: PoolOptions) => new NodeRuntimeWorker(options)
}

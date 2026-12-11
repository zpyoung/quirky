import {
  TERMINAL_ORDERED_INPUT_CAPABILITY,
  TERMINAL_ORDERED_INPUT_MAX_BYTES,
  TERMINAL_ORDERED_INPUT_MAX_WAITERS,
  TERMINAL_ORDERED_INPUT_WINDOW,
  terminalOrderedInputByteLength,
  type TerminalOrderedInputDelivery
} from '../../../src/shared/terminal-ordered-input'
import type { RpcClient, SendRequestOptions } from '../transport/rpc-client'
import type { RpcSendParams } from '../transport/rpc-params-contract'
import {
  terminalInputSend,
  terminalInputSessionOpen,
  terminalOrderedInputSend
} from './mobile-terminal-operations'

type Params = RpcSendParams<'terminal.send'>
export type TerminalInputAdmissionOptions = {
  signal?: AbortSignal
  expiresAt?: number
  isCurrent?: () => boolean
  onAdmission?: (admitted: boolean) => void
  stream?: { key: object; requireOrdered?: boolean }
}

export type SendMobileTerminalInput = (
  client: RpcClient,
  params: Params,
  request?: SendRequestOptions,
  admission?: TerminalInputAdmissionOptions
) => Promise<TerminalOrderedInputDelivery>

export const sendLegacyMobileTerminalInput: SendMobileTerminalInput = async (
  client,
  params,
  options,
  admission
) => {
  if (
    admission?.signal?.aborted ||
    admission?.isCurrent?.() === false ||
    admission?.stream?.requireOrdered
  ) {
    admission?.onAdmission?.(false)
    return 'refused'
  }
  try {
    const reply = await terminalInputSend.request(client, params, options)
    return terminalInputSend.interpret(reply) === true ? 'accepted' : 'refused'
  } catch {
    return 'unconfirmed'
  }
}

export function supportsOrderedTerminalInput(
  host: readonly string[],
  relay: readonly string[] | null | undefined
): boolean {
  return (
    host.includes(TERMINAL_ORDERED_INPUT_CAPABILITY) &&
    (relay === undefined || relay?.includes(TERMINAL_ORDERED_INPUT_CAPABILITY) === true)
  )
}

type Send = {
  params: Params
  request?: SendRequestOptions
  admission?: TerminalInputAdmissionOptions
  bytes: number
  resolve: (delivery: TerminalOrderedInputDelivery) => void
  detach: () => void
}

type Owner = {
  client: RpcClient
  handle: string
  generation: number | undefined
  connectedAt: number | null
  mobileId: string | null
  strict: boolean
  retired: boolean
  opening: boolean
  token: string | null
  seq: number
  pending: Send[]
  active: Set<Send>
}

const MAX_OWNERS = 64
const NO_RECONNECT = { failWhenDisconnected: true } as const

function connectionCurrent(owner: Owner): boolean {
  return (
    owner.client.getState() === 'connected' &&
    owner.generation === owner.client.getGeneration?.() &&
    owner.connectedAt === owner.client.getLastConnectedAt()
  )
}

function pendingWork(owner: Owner): boolean {
  return owner.opening || owner.active.size > 0 || owner.pending.length > 0
}

export class MobileTerminalInputSender {
  private readonly owners = new Map<string, Owner>()
  private readonly streams = new WeakMap<object, Owner>()
  private waiters = 0
  private bytes = 0
  private active = 0

  request(
    client: RpcClient,
    params: Params,
    capable: boolean,
    request?: SendRequestOptions,
    admission?: TerminalInputAdmissionOptions
  ): Promise<TerminalOrderedInputDelivery> {
    const refuse = (): Promise<TerminalOrderedInputDelivery> => {
      admission?.onAdmission?.(false)
      return Promise.resolve('refused')
    }
    if (
      client.getState() !== 'connected' ||
      admission?.signal?.aborted ||
      admission?.isCurrent?.() === false
    ) {
      return refuse()
    }
    const handle = params.terminal
    const mobileId = params.client?.type === 'mobile' ? params.client.id : null
    const strict = capable && mobileId !== null
    let owner = this.owners.get(handle)
    const stream = admission?.stream
    const original = stream && this.streams.get(stream.key)
    if (
      (stream?.requireOrdered && (!strict || !original?.token)) ||
      (original &&
        (owner !== original ||
          original.retired ||
          original.client !== client ||
          !connectionCurrent(original) ||
          original.mobileId !== mobileId ||
          original.strict !== strict))
    ) {
      return refuse()
    }
    if (
      owner &&
      (owner.client !== client ||
        !connectionCurrent(owner) ||
        owner.mobileId !== mobileId ||
        (owner.strict && !strict))
    ) {
      this.retire(owner)
    }
    if (owner && (owner.retired || (!pendingWork(owner) && owner.strict !== strict))) {
      if (pendingWork(owner)) {
        return refuse()
      }
      this.owners.delete(handle)
      owner = undefined
    }
    if (!owner) {
      if (this.owners.size >= MAX_OWNERS) {
        for (const [idleHandle, idle] of this.owners) {
          if (!pendingWork(idle)) {
            this.owners.delete(idleHandle)
            break
          }
        }
        if (this.owners.size >= MAX_OWNERS) {
          return refuse()
        }
      }
      owner = {
        client,
        handle,
        mobileId,
        strict,
        generation: client.getGeneration?.(),
        connectedAt: client.getLastConnectedAt(),
        retired: false,
        opening: false,
        token: null,
        seq: 0,
        pending: [],
        active: new Set()
      }
      this.owners.set(handle, owner)
    }
    if (stream && !original) {
      this.streams.set(stream.key, owner)
    }
    const bytes = terminalOrderedInputByteLength(params)
    if (
      this.waiters >= TERMINAL_ORDERED_INPUT_MAX_WAITERS ||
      this.bytes + bytes > TERMINAL_ORDERED_INPUT_MAX_BYTES
    ) {
      this.retire(owner)
      return refuse()
    }
    const target = owner
    let resolve!: (delivery: TerminalOrderedInputDelivery) => void
    const promise = new Promise<TerminalOrderedInputDelivery>((settle) => {
      resolve = settle
    })
    const signal = admission?.signal
    const abort = () => this.retire(target)
    signal?.addEventListener('abort', abort, { once: true })
    target.pending.push({
      params,
      request,
      admission,
      bytes,
      resolve,
      detach: () => signal?.removeEventListener('abort', abort)
    })
    this.waiters += 1
    this.bytes += bytes
    // Legacy mirror callers only advance when the preceding send settles.
    if (target.strict) {
      admission?.onAdmission?.(true)
    }
    this.pump()
    return promise
  }

  cancel(handle: string): void {
    const owner = this.owners.get(handle)
    if (owner) {
      this.retire(owner)
    }
  }

  cancelAll(): void {
    for (const owner of this.owners.values()) {
      this.retire(owner)
    }
  }

  private finish(send: Send, delivery: TerminalOrderedInputDelivery): void {
    send.detach()
    this.waiters -= 1
    this.bytes -= send.bytes
    send.resolve(delivery)
  }

  private retire(owner: Owner): void {
    if (owner.retired) {
      return
    }
    owner.retired = true
    for (const send of owner.pending) {
      this.finish(send, 'refused')
    }
    owner.pending.length = 0
    for (const send of owner.active) {
      // The caller can leave immediately, but issued RPCs retain quota until settlement.
      send.resolve('unconfirmed')
    }
  }

  private pump(): void {
    for (const owner of this.owners.values()) {
      if (!connectionCurrent(owner)) {
        this.retire(owner)
      }
      if (owner.retired || !owner.pending.length) {
        continue
      }
      if (owner.strict && !owner.token) {
        if (!owner.opening && this.active < TERMINAL_ORDERED_INPUT_WINDOW) {
          owner.opening = true
          this.active += 1
          void this.open(owner)
        }
        continue
      }
      while (
        !owner.retired &&
        owner.pending.length &&
        this.active < TERMINAL_ORDERED_INPUT_WINDOW &&
        owner.active.size < (owner.strict ? TERMINAL_ORDERED_INPUT_WINDOW : 1)
      ) {
        const send = owner.pending.shift()!
        if (send.admission?.expiresAt !== undefined && send.admission.expiresAt < Date.now()) {
          this.finish(send, 'refused')
          continue
        }
        if (send.admission?.signal?.aborted || send.admission?.isCurrent?.() === false) {
          this.finish(send, 'refused')
          this.retire(owner)
          break
        }
        owner.active.add(send)
        this.active += 1
        void this.deliver(owner, send)
      }
    }
  }

  private async open(owner: Owner): Promise<void> {
    try {
      const mobileId = owner.mobileId
      if (mobileId === null) {
        this.retire(owner)
        return
      }
      const reply = await terminalInputSessionOpen.request(
        owner.client,
        {
          terminal: owner.handle,
          client: { id: mobileId, type: 'mobile' }
        },
        NO_RECONNECT
      )
      const token = terminalInputSessionOpen.interpret(reply)
      if (token && !owner.retired && connectionCurrent(owner)) {
        owner.token = token
      } else {
        this.retire(owner)
      }
    } catch {
      this.retire(owner)
    } finally {
      owner.opening = false
      this.active -= 1
      this.pump()
    }
  }

  private async deliver(owner: Owner, send: Send): Promise<void> {
    let outcome: TerminalOrderedInputDelivery
    try {
      const options = send.request?.failWhenDisconnected
        ? send.request
        : { ...send.request, ...NO_RECONNECT }
      if (owner.token && owner.mobileId !== null) {
        const reply = await terminalOrderedInputSend.request(
          owner.client,
          {
            ...send.params,
            client: { id: owner.mobileId, type: 'mobile' },
            inputSequence: { sessionId: owner.token, seq: ++owner.seq }
          },
          options
        )
        outcome = terminalOrderedInputSend.interpret(reply) ?? 'refused'
      } else {
        outcome = await sendLegacyMobileTerminalInput(owner.client, send.params, options)
      }
    } catch {
      outcome = 'unconfirmed'
    }
    if (!connectionCurrent(owner)) {
      outcome = 'unconfirmed'
    }
    owner.active.delete(send)
    this.active -= 1
    this.finish(send, outcome)
    if (outcome !== 'accepted') {
      this.retire(owner)
    }
    this.pump()
  }
}

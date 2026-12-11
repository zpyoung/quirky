import { getTerminalInputByteLength } from '../../../src/shared/terminal-input'
import {
  TERMINAL_ORDERED_INPUT_MAX_BYTES,
  TERMINAL_ORDERED_INPUT_MAX_WAITERS
} from '../../../src/shared/terminal-ordered-input'
import { TERMINAL_LIVE_INPUT_MAX_BYTES } from './terminal-live-input'
import type { TerminalLiveInputSender } from './terminal-live-input-sender'

type PendingBatch = {
  handle: string
  payload: string
  byteLength: number
  requests: ((sent: boolean) => void)[]
  sender: TerminalLiveInputSender
  control: boolean
}

export type TerminalLivePendingFlushState = {
  current: Promise<boolean> | null
  settle: ((sent: boolean) => void) | null
  controller: AbortController | null
  waiting: boolean
  waiters: number
  pendingBytes: number
  active: Set<PendingBatch>
  pendingBatches: PendingBatch[]
  onFailure: ((handle: string) => void) | null
}

export function createTerminalLivePendingFlushState(): TerminalLivePendingFlushState {
  return {
    current: null,
    settle: null,
    controller: null,
    waiting: false,
    waiters: 0,
    pendingBytes: 0,
    active: new Set(),
    pendingBatches: [],
    onFailure: null
  }
}

export function waitForTerminalLivePendingFlush(
  state: TerminalLivePendingFlushState
): Promise<boolean> {
  return state.current ?? Promise.resolve(true)
}

export function cancelTerminalLivePendingFlush(state: TerminalLivePendingFlushState): void {
  state.controller?.abort()
  state.controller = null
  state.settle?.(false)
  state.settle = null
  state.current = null
  state.waiting = false
  state.waiters = 0
  state.pendingBytes = 0
  for (const batch of state.active) {
    batch.requests.forEach((resolve) => resolve(false))
  }
  state.active.clear()
  for (const batch of state.pendingBatches) {
    batch.requests.forEach((resolve) => resolve(false))
  }
  state.pendingBatches.length = 0
}

function drain(state: TerminalLivePendingFlushState): void {
  const controller = state.controller
  if (state.waiting || !controller) {
    return
  }
  const batch = state.pendingBatches.shift()
  if (!batch) {
    if (state.active.size === 0) {
      state.settle?.(true)
      state.current = null
      state.settle = null
      state.controller = null
    }
    return
  }
  state.active.add(batch)
  state.waiting = true
  let advanced = false
  const reject = () => {
    if (state.controller === controller) {
      cancelTerminalLivePendingFlush(state)
      state.onFailure?.(batch.handle)
    }
  }
  const advance = () => {
    if (!advanced && state.controller === controller) {
      advanced = true
      state.waiting = false
      drain(state)
    }
  }
  let delivery: Promise<boolean>
  try {
    delivery = batch.sender(batch.handle, batch.payload, {
      signal: controller.signal,
      onAdmission: (accepted) => (accepted ? advance() : reject())
    })
  } catch {
    reject()
    return
  }
  void delivery.then((sent) => {
    if (state.controller !== controller) {
      return
    }
    if (!sent) {
      reject()
      return
    }
    state.active.delete(batch)
    state.waiters -= batch.requests.length
    state.pendingBytes -= batch.byteLength
    batch.requests.forEach((resolve) => resolve(true))
    if (advanced) {
      drain(state)
    } else {
      advance()
    }
  }, reject)
}

export function queueTerminalLiveMirrorSend(
  state: TerminalLivePendingFlushState,
  handle: string,
  payload: string,
  sender: TerminalLiveInputSender
): Promise<boolean> {
  return queueTerminalLiveSend(state, handle, payload, sender, false)
}

export function queueTerminalLiveControlSend(
  state: TerminalLivePendingFlushState,
  handle: string,
  bytes: string,
  sender: TerminalLiveInputSender
): Promise<boolean> {
  return queueTerminalLiveSend(state, handle, bytes, sender, true)
}

function queueTerminalLiveSend(
  state: TerminalLivePendingFlushState,
  handle: string,
  payload: string,
  sender: TerminalLiveInputSender,
  control: boolean
): Promise<boolean> {
  const byteLength = getTerminalInputByteLength(payload)
  if (
    byteLength > TERMINAL_LIVE_INPUT_MAX_BYTES ||
    state.waiters >= TERMINAL_ORDERED_INPUT_MAX_WAITERS ||
    state.pendingBytes + byteLength > TERMINAL_ORDERED_INPUT_MAX_BYTES
  ) {
    cancelTerminalLivePendingFlush(state)
    state.onFailure?.(handle)
    return Promise.resolve(false)
  }
  state.waiters += 1
  state.pendingBytes += byteLength
  let resolve!: (sent: boolean) => void
  const request = new Promise<boolean>((settle) => {
    resolve = settle
  })
  const tail = state.pendingBatches.at(-1)
  if (
    tail?.handle === handle &&
    tail.sender === sender &&
    tail.control === control &&
    tail.byteLength + byteLength <= TERMINAL_LIVE_INPUT_MAX_BYTES
  ) {
    tail.payload += payload
    tail.byteLength += byteLength
    tail.requests.push(resolve)
  } else {
    state.pendingBatches.push({ handle, payload, byteLength, sender, control, requests: [resolve] })
  }
  if (!state.current) {
    state.controller = new AbortController()
    state.current = new Promise<boolean>((settle) => {
      state.settle = settle
    })
  }
  drain(state)
  return request
}

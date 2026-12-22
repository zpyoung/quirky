import { describe, expect, it } from 'vitest'
import {
  isRpcDeliveryUnknown,
  markRpcDeliveryUnknown
} from '../../transport/rpc-delivery-ambiguity'
import { BRIDGE_MAX_MESSAGE_BYTES, utf8ByteLength } from './bridge-caps'
import { BRIDGE_PROTOCOL_VERSION, readBridgeHostMessage } from './bridge-envelope'
import {
  BRIDGE_MAX_CAUSE_DEPTH,
  BRIDGE_MAX_ERROR_CODE_CHARS,
  BRIDGE_MAX_ERROR_MESSAGE_CHARS,
  BRIDGE_TRUNCATION_MARK,
  BRIDGE_UNREADABLE_ERROR_MESSAGE,
  BridgeErrorCaptureSchema,
  captureBridgeError,
  reconstructBridgeError,
  type BridgeErrorCapture
} from './bridge-error-capture'

class RpcTimeoutError extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message)
  }
}

function overTheWire(capture: BridgeErrorCapture): BridgeErrorCapture {
  const parsed = BridgeErrorCaptureSchema.safeParse(JSON.parse(JSON.stringify(capture)))
  if (!parsed.success) {
    throw new Error(`capture did not survive its own schema: ${parsed.error.message}`)
  }
  return parsed.data
}

const UNREADABLE = {
  category: 'Error',
  message: BRIDGE_UNREADABLE_ERROR_MESSAGE,
  isRpcDeliveryUnknown: false
}

function plain(message: string, category = 'Error') {
  return { category, message, isRpcDeliveryUnknown: false }
}

function throwingGetter(target: object, key: string): void {
  Object.defineProperty(target, key, {
    get: () => {
      throw new Error(`${key} getter`)
    },
    enumerable: true
  })
}

function withCode(code: unknown, message = 'x'): BridgeErrorCapture {
  return captureBridgeError(Object.assign(new Error(message), { code }))
}

function capture(category: string, message: string, isRpcDeliveryUnknown = false) {
  return { category, message, isRpcDeliveryUnknown }
}

function rebuild(error: unknown): Error {
  return reconstructBridgeError(overTheWire(captureBridgeError(error)))
}

function causeDepth(start: BridgeErrorCapture): { leaf: BridgeErrorCapture; depth: number } {
  let leaf = start
  let depth = 0
  while (leaf.cause !== undefined) {
    leaf = leaf.cause
    depth += 1
  }
  return { leaf, depth }
}

function causeChain(depth: number): Error {
  let error = new Error('root')
  for (let level = depth; level > 0; level -= 1) {
    error = new Error(`level-${level}`, { cause: error })
  }
  return error
}

describe('captureBridgeError', () => {
  it('captures three fields for an error carrying nothing else', () => {
    const captured = captureBridgeError(new Error('boom'))
    expect(captured).toStrictEqual(plain('boom'))
    expect(JSON.stringify(captured)).not.toContain('stack')
  })

  it('keeps the subclass name, which is what the recorder reads', () => {
    expect(captureBridgeError(new RpcTimeoutError('late', 'timeout')).category).toBe(
      'RpcTimeoutError'
    )
  })

  it.each([
    ['a string code', 'timeout'],
    ['a numeric code', 1006],
    ['a code the transport does not narrow', { status: 500 }]
  ])('keeps %s', (_name, code) => {
    expect(withCode(code).code).toEqual(code)
  })

  it('keeps an absent code absent rather than sending an undefined one', () => {
    expect('code' in captureBridgeError(new Error('bare'))).toBe(false)
    expect('code' in withCode(undefined)).toBe(false)
  })

  it('still captures the rejection when a getter throws', () => {
    const throwingCode = new Error('outer')
    throwingGetter(throwingCode, 'code')
    Object.defineProperty(throwingCode, 'cause', { value: new Error('inner'), enumerable: true })
    const captured = captureBridgeError(throwingCode)
    expect('code' in captured).toBe(false)
    expect(captured.cause?.message).toBe('inner')

    const throwingCause = Object.assign(new Error('outer'), { code: 'timeout' })
    throwingGetter(throwingCause, 'cause')
    expect(captureBridgeError(throwingCause)).toEqual({ ...plain('outer'), code: 'timeout' })
  })

  it('captures something for an error whose message getter throws', () => {
    const error = new Error('outer')
    throwingGetter(error, 'message')
    markRpcDeliveryUnknown(error)
    expect(captureBridgeError(error)).toEqual({ ...UNREADABLE, isRpcDeliveryUnknown: true })
  })

  it('captures something for a thrown value whose toString throws', () => {
    const thrown = {
      toString: () => {
        throw new Error('toString')
      }
    }
    expect(captureBridgeError(thrown)).toEqual(UNREADABLE)
  })

  it('captures something when the cause chain throws partway down', () => {
    const inner = new Error('inner')
    throwingGetter(inner, 'message')
    expect(captureBridgeError(new Error('outer', { cause: inner })).cause).toEqual(UNREADABLE)
  })

  it('captures something for a proxy whose prototype cannot be read', () => {
    const revocable = Proxy.revocable(new Error('gone'), {})
    revocable.revoke()
    expect(captureBridgeError(revocable.proxy)).toEqual(UNREADABLE)
    const trapped = new Proxy(new Error('trapped'), {
      getPrototypeOf: () => {
        throw new Error('getPrototypeOf')
      }
    })
    expect(captureBridgeError(trapped)).toEqual(UNREADABLE)
  })

  it('reads a code defined as a getter', () => {
    const error = new Error('closed')
    Object.defineProperty(error, 'code', { get: () => 'from-getter', enumerable: true })
    expect(captureBridgeError(error).code).toBe('from-getter')
  })

  it('describes a thrown value that is not an error', () => {
    expect(captureBridgeError('nope')).toEqual(plain('nope', 'string'))
  })

  it('follows the cause chain exactly as deep as the recorder does', () => {
    const captured = captureBridgeError(causeChain(BRIDGE_MAX_CAUSE_DEPTH + 2))
    expect(causeDepth(captured).depth).toBe(BRIDGE_MAX_CAUSE_DEPTH)
  })

  it('captures a cause that is not an error', () => {
    expect(captureBridgeError(new Error('outer', { cause: 42 })).cause).toEqual(
      plain('42', 'number')
    )
  })
})

describe('BridgeErrorCaptureSchema', () => {
  it('accepts a chain of exactly the cause depth', () => {
    expect(BridgeErrorCaptureSchema.safeParse(captureBridgeError(causeChain(20))).success).toBe(
      true
    )
  })

  it('truncates a chain deeper than the capture can produce rather than losing the error', () => {
    const deepest = captureBridgeError(causeChain(20))
    const { leaf, depth } = causeDepth(deepest)
    leaf.cause = plain('too deep')
    const parsed = BridgeErrorCaptureSchema.safeParse(deepest)
    expect(depth).toBe(BRIDGE_MAX_CAUSE_DEPTH)
    expect(parsed.success && parsed.data.cause?.cause?.cause?.cause?.cause).toBeUndefined()
    expect(parsed.success && parsed.data.cause?.cause?.cause?.cause?.message).toBe('level-5')
  })
})

describe('reconstructBridgeError', () => {
  it('re-applies the delivery-unknown mark, which cannot survive serialization', () => {
    const original = markRpcDeliveryUnknown(new Error('socket closed mid-request'))
    expect(isRpcDeliveryUnknown(original)).toBe(true)

    const capture = overTheWire(captureBridgeError(original))
    expect(isRpcDeliveryUnknown(capture)).toBe(false)

    const rebuilt = reconstructBridgeError(capture)
    expect(isRpcDeliveryUnknown(rebuilt)).toBe(true)
    expect(rebuilt.message).toBe('socket closed mid-request')
  })

  it('leaves an unmarked error unmarked', () => {
    expect(isRpcDeliveryUnknown(rebuild(new Error('plain')))).toBe(false)
  })

  it('reports the same constructor name, so a recorded rejection does not move', () => {
    const rebuilt = rebuild(new RpcTimeoutError('late', 'timeout'))
    expect(rebuilt.constructor.name).toBe('RpcTimeoutError')
    expect(rebuilt.name).toBe('RpcTimeoutError')
    expect(rebuilt).toBeInstanceOf(Error)
  })

  it('round-trips to the same capture the host made', () => {
    const original = markRpcDeliveryUnknown(new RpcTimeoutError('late', 'timeout'))
    const captured = overTheWire(captureBridgeError(original))
    expect(captureBridgeError(reconstructBridgeError(captured))).toEqual(captured)
  })

  it('rebuilds the cause chain as errors, not as plain data', () => {
    const rebuilt = rebuild(new Error('outer', { cause: new RpcTimeoutError('inner', 'timeout') }))
    expect(rebuilt.cause).toBeInstanceOf(Error)
    expect(rebuilt.cause).toMatchObject({ message: 'inner', code: 'timeout' })
  })

  it('reuses one class per category rather than minting one per error', () => {
    const first = reconstructBridgeError(capture('RpcTimeoutError', 'a'))
    const second = reconstructBridgeError(capture('RpcTimeoutError', 'b'))
    expect(first.constructor).toBe(second.constructor)
  })

  it('still names a category it has never seen before', () => {
    const category = `Novel${Math.random().toString(36).slice(2, 8)}Error`
    const rebuilt = reconstructBridgeError(capture(category, 'x', true))
    expect(rebuilt.constructor.name).toBe(rebuilt.name)
    expect(isRpcDeliveryUnknown(rebuilt)).toBe(true)
  })
})

describe('captureBridgeError budgets', () => {
  const CONTROL = String.fromCharCode(1)

  const HUGE = 'x'.repeat(1024 * 1024)
  const TRUNCATED_LENGTH = BRIDGE_MAX_ERROR_MESSAGE_CHARS + BRIDGE_TRUNCATION_MARK.length

  it('truncates a message past its budget and says so', () => {
    const captured = captureBridgeError(new Error(HUGE))
    expect(captured.message.length).toBe(TRUNCATED_LENGTH)
    expect(captured.message.endsWith(BRIDGE_TRUNCATION_MARK)).toBe(true)
  })

  it('leaves a message of exactly the budget alone', () => {
    const message = 'x'.repeat(BRIDGE_MAX_ERROR_MESSAGE_CHARS)
    expect(captureBridgeError(new Error(message)).message).toBe(message)
  })

  it('truncates what a thrown non-error stringifies to', () => {
    expect(captureBridgeError(HUGE).message.length).toBe(TRUNCATED_LENGTH)
  })

  it('drops a code that cannot be serialized and keeps the rest of the error', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const error = Object.assign(new Error('outer', { cause: new Error('inner') }), { code: cyclic })
    expect(captureBridgeError(error)).toEqual({ ...plain('outer'), cause: plain('inner') })
    expect(withCode(() => undefined)).toEqual(plain('x'))
  })

  it('drops a code past its budget and keeps one at it', () => {
    const atBudget = 'x'.repeat(BRIDGE_MAX_ERROR_CODE_CHARS - 2)
    expect(withCode(atBudget).code).toBe(atBudget)
    expect('code' in withCode(`${atBudget}x`)).toBe(false)
  })

  it('carries the code it measured, not what a second serialization would produce', () => {
    let reads = 0
    const growing = {
      toJSON: () => {
        reads += 1
        return reads === 1 ? 'small' : 'x'.repeat(BRIDGE_MAX_ERROR_CODE_CHARS * 2)
      }
    }
    const captured = withCode(growing)
    expect(JSON.stringify(captured)).toContain('"code":"small"')
    expect(reads).toBe(1)
    let thrown = 0
    const poisoned = {
      toJSON: () => {
        thrown += 1
        if (thrown > 1) {
          throw new Error('second read')
        }
        return 'once'
      }
    }
    const second = withCode(poisoned)
    expect(JSON.stringify(second)).toContain('"code":"once"')
  })

  it('keeps the worst error frame the budgets allow inside the frame cap', () => {
    let error = new Error('root')
    for (let level = 0; level <= BRIDGE_MAX_CAUSE_DEPTH; level += 1) {
      error = new Error(CONTROL.repeat(BRIDGE_MAX_ERROR_MESSAGE_CHARS * 2), { cause: error })
      Object.assign(error, { code: CONTROL.repeat(BRIDGE_MAX_ERROR_CODE_CHARS / 6 - 1) })
    }
    const captured = captureBridgeError(error)
    expect(captured.cause?.cause?.cause?.cause).toBeDefined()
    expect(captured.cause?.cause?.cause?.cause?.cause).toBeUndefined()
    const frame = JSON.stringify({
      v: BRIDGE_PROTOCOL_VERSION,
      type: 'error',
      id: 'A'.repeat(22),
      error: captured
    })
    expect(utf8ByteLength(frame)).toBeLessThanOrEqual(BRIDGE_MAX_MESSAGE_BYTES)
    expect(readBridgeHostMessage(frame).ok).toBe(true)
  })
})

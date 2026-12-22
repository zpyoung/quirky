import nacl from 'tweetnacl'
import WebSocket from 'ws'

export type RpcResponse = {
  id: string
  ok: boolean
  streaming?: true
  result?: Record<string, unknown>
  error?: { code: string; message: string }
  _meta?: { runtimeId: string }
}

type PendingRequest = {
  method: string
  resolve: (response: RpcResponse) => void
  reject: (error: Error) => void
}

/** The encrypted mobile RPC socket the repro scripts drive; `run` starts once it opens. */
export function openE2eeReproSession(options: {
  url: string
  token: string
  serverPublicKeyB64: string
  idPrefix: string
  requestTimeoutMs: number
  run: () => Promise<void>
}) {
  const { url, token } = options
  let reqId = 0
  const pending = new Map<string, PendingRequest>()
  const clientKeys = nacl.box.keyPair()
  const serverPublicKey = Buffer.from(options.serverPublicKeyB64, 'base64')
  const sharedKey = nacl.box.before(new Uint8Array(serverPublicKey), clientKeys.secretKey)

  function nextId(): string {
    reqId += 1
    return `${options.idPrefix}-${reqId}`
  }

  function toBase64(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString('base64')
  }

  function encrypt(plaintext: string): string {
    const nonce = nacl.randomBytes(nacl.box.nonceLength)
    const message = new TextEncoder().encode(plaintext)
    const ciphertext = nacl.box.after(message, nonce, sharedKey)
    const bundle = new Uint8Array(nonce.length + ciphertext.length)
    bundle.set(nonce)
    bundle.set(ciphertext, nonce.length)
    return toBase64(bundle)
  }

  function decrypt(payload: string): string | null {
    const bundle = new Uint8Array(Buffer.from(payload, 'base64'))
    if (bundle.length < nacl.box.nonceLength + nacl.box.overheadLength) {
      return null
    }
    const nonce = bundle.subarray(0, nacl.box.nonceLength)
    const ciphertext = bundle.subarray(nacl.box.nonceLength)
    const plaintext = nacl.box.open.after(ciphertext, nonce, sharedKey)
    return plaintext ? new TextDecoder().decode(plaintext) : null
  }

  const ws = new WebSocket(url)

  function sendRaw(payload: unknown): void {
    ws.send(encrypt(JSON.stringify(payload)))
  }

  function send(
    method: string,
    params?: unknown,
    timeoutMs = options.requestTimeoutMs
  ): Promise<RpcResponse> {
    const id = nextId()
    sendRaw({ id, deviceToken: token, method, params })
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`Timed out waiting for ${method}`))
      }, timeoutMs)
      pending.set(id, {
        method,
        resolve: (response) => {
          clearTimeout(timeout)
          resolve(response)
        },
        reject: (error) => {
          clearTimeout(timeout)
          reject(error)
        }
      })
    })
  }

  async function handshake(): Promise<void> {
    ws.send(JSON.stringify({ type: 'e2ee_hello', publicKeyB64: toBase64(clientKeys.publicKey) }))
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for e2ee_ready')), 5000)
      ws.once('message', (data) => {
        clearTimeout(timeout)
        const msg = JSON.parse(data.toString()) as { type?: string }
        if (msg.type !== 'e2ee_ready') {
          reject(new Error(`Unexpected handshake response: ${data.toString()}`))
          return
        }
        resolve()
      })
    })

    sendRaw({ type: 'e2ee_auth', deviceToken: token })
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Timed out waiting for e2ee_authenticated')),
        5000
      )
      ws.once('message', (data) => {
        clearTimeout(timeout)
        const plaintext = decrypt(data.toString())
        const msg = plaintext ? (JSON.parse(plaintext) as { type?: string }) : null
        if (msg?.type !== 'e2ee_authenticated') {
          reject(new Error(`Unexpected auth response: ${data.toString()}`))
          return
        }
        resolve()
      })
    })
  }

  ws.on('open', () => {
    options
      .run()
      .then(() => {
        ws.close()
        process.exit(0)
      })
      .catch((error) => {
        console.error(error.message)
        ws.close()
        process.exit(1)
      })
  })

  ws.on('close', () => {
    for (const request of pending.values()) {
      request.reject(new Error('WebSocket closed'))
    }
    pending.clear()
  })

  return { ws, pending, nextId, decrypt, sendRaw, send, handshake }
}

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechModelManifest } from '../../shared/speech/speech-types'
import { ModelManager } from './model-manager'
import type {
  OpenSpeechDownloadRequest,
  SpeechDownloadRequest
} from './speech-model-download-response'

const { model, modelFile, legacyFile, modelBytes, legacyBytes, pausePromotion } = await vi.hoisted(
  async () => {
    const { createHash } = await import('node:crypto')
    const modelBytes = Buffer.from('updated model weights')
    const legacyBytes = Buffer.from('legacy model weights')
    const downloadFile = (name: string, bytes: Buffer) => ({
      name,
      url: `https://weights.example/${name}`,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')
    })
    const modelFile = downloadFile('model-v2.onnx', modelBytes)
    const legacyFile = downloadFile('model-v1.onnx', legacyBytes)
    const model = {
      id: 'test-model',
      label: 'Test model',
      type: 'transducer',
      provider: 'local',
      language: 'en',
      languages: ['en'],
      sampleRate: 16_000,
      streaming: false,
      sizeBytes: modelFile.sizeBytes,
      files: [modelFile.name],
      downloadFiles: [modelFile],
      legacyDownloadFiles: [legacyFile]
    } satisfies SpeechModelManifest
    return {
      model,
      modelFile,
      legacyFile,
      modelBytes,
      legacyBytes,
      pausePromotion: vi.fn<() => Promise<void>>()
    }
  }
)

vi.mock('./model-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./model-catalog')>()),
  SPEECH_MODEL_CATALOG: [model],
  getCatalogModel: (id: string) => (id === model.id ? model : undefined)
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  const rename: typeof fs.rename = async (source, target) => {
    if (typeof source === 'string' && source.endsWith('.partial')) {
      await pausePromotion()
    }
    await fs.rename(source, target)
  }
  return { ...fs, rename }
})

function scriptedRequest(
  emit: (listeners: Parameters<SpeechDownloadRequest['listen']>[0]) => void
): OpenSpeechDownloadRequest {
  return () => {
    let deliver: (() => void) | undefined
    return {
      setHeader() {},
      listen(listeners) {
        deliver = () => emit(listeners)
        return () => {
          deliver = undefined
        }
      },
      abort() {},
      end() {
        queueMicrotask(() => deliver?.())
      }
    }
  }
}

function serveBytes(bytes: Buffer): OpenSpeechDownloadRequest {
  return scriptedRequest(({ response }) => {
    response(
      Object.assign(Readable.from([bytes]), {
        statusCode: 200,
        headers: { 'content-length': String(bytes.length) }
      })
    )
  })
}

function unexpectedDownload(url: string): never {
  throw new Error(`Unexpected download request: ${url}`)
}

function writeModelFile(dir: string, name: string, bytes: Buffer): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), bytes)
}

describe('ModelManager downloads', () => {
  let root: string
  let modelDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'quirky-model-manager-'))
    modelDir = join(root, model.id)
  })

  afterEach(() => {
    pausePromotion.mockReset()
    rmSync(root, { recursive: true, force: true })
  })

  it('keeps the installed model and clears staging when a same-size download fails its hash check', async () => {
    writeModelFile(modelDir, legacyFile.name, legacyBytes)
    const corruptBytes = Buffer.from(modelBytes)
    corruptBytes[0] ^= 1
    const manager = new ModelManager(root, serveBytes(corruptBytes))

    await expect(manager.downloadModel(model.id)).rejects.toThrow('integrity verification')

    expect(readFileSync(join(modelDir, legacyFile.name))).toEqual(legacyBytes)
    expect(existsSync(`${modelDir}.partial`)).toBe(false)
    await expect(manager.getModelState(model.id)).resolves.toEqual({
      id: model.id,
      status: 'not-downloaded',
      needsUpdate: true
    })
  })

  it('restores an interrupted swap before reporting a model ready to concurrent startup readers', async () => {
    writeModelFile(`${modelDir}.previous`, modelFile.name, modelBytes)
    writeModelFile(`${modelDir}.partial`, modelFile.name, Buffer.alloc(modelBytes.length))
    const manager = new ModelManager(root, unexpectedDownload)
    const ready = { id: model.id, status: 'ready' }

    await expect(
      Promise.all([
        manager.getModelStates('darwin', 'arm64'),
        manager.getModelState(model.id),
        manager.getModelState(model.id)
      ])
    ).resolves.toEqual([[ready], ready, ready])

    expect(readFileSync(join(modelDir, modelFile.name))).toEqual(modelBytes)
    expect(existsSync(`${modelDir}.previous`)).toBe(false)
  })

  it('uses a recovered current model when the first operation is a download', async () => {
    writeModelFile(`${modelDir}.previous`, modelFile.name, modelBytes)
    const manager = new ModelManager(root, unexpectedDownload)

    await manager.downloadModel(model.id)

    expect(readFileSync(join(modelDir, modelFile.name))).toEqual(modelBytes)
  })

  it('leaves the backup alone when a state read follows cancellation during a live swap', async () => {
    writeModelFile(modelDir, legacyFile.name, legacyBytes)
    const manager = new ModelManager(root, serveBytes(modelBytes))
    const promotionReached = Promise.withResolvers<void>()
    const resumePromotion = Promise.withResolvers<void>()
    pausePromotion.mockImplementationOnce(async () => {
      promotionReached.resolve()
      await resumePromotion.promise
    })

    const download = manager.downloadModel(model.id)
    try {
      await Promise.race([
        promotionReached.promise,
        download.then(() => {
          throw new Error('Download completed without promoting staging')
        })
      ])
      manager.cancelDownload(model.id)
      await expect(manager.getModelState(model.id)).resolves.toMatchObject({
        status: 'not-downloaded'
      })
      expect(existsSync(modelDir)).toBe(false)
      expect(readFileSync(join(`${modelDir}.previous`, legacyFile.name))).toEqual(legacyBytes)
    } finally {
      resumePromotion.resolve()
      await download
    }

    await expect(manager.getModelState(model.id)).resolves.toEqual({
      id: model.id,
      status: 'ready'
    })
    expect(readFileSync(join(modelDir, modelFile.name))).toEqual(modelBytes)
  })

  it('rejects redirects from HTTPS to HTTP without opening the destination or installing files', async () => {
    const openRequest = vi.fn(
      scriptedRequest(({ redirect }) => redirect(302, 'GET', 'http://weights.example/model.onnx'))
    )
    const manager = new ModelManager(root, openRequest)

    await expect(manager.downloadModel(model.id)).rejects.toThrow('redirect must use HTTPS')

    expect(openRequest.mock.calls).toEqual([[modelFile.url]])
    expect(existsSync(`${modelDir}.partial`)).toBe(false)
    await expect(manager.getModelState(model.id)).resolves.toEqual({
      id: model.id,
      status: 'not-downloaded'
    })
  })
})

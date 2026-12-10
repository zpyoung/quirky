import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'

export type AcpStoredSessionProcess = Pick<AcpStructuredLaunch, 'args' | 'env'> & {
  onStarted?(fence: number, generation: string): void
  cleanup(): Promise<void>
}

type StoreInput = {
  dataDirectory: string
  sessionId: string
  launch: AcpStructuredLaunch
  assertCurrent(): void
}

export type AcpSessionStore = {
  prepare(input: StoreInput): Promise<AcpStoredSessionProcess>
  prepareCopy(
    input: StoreInput & { providerSessionId: string; targetSessionId?: string }
  ): Promise<AcpStoredSessionProcess & { finalize(id: string): Promise<void> }>
  deleteCopy(input: {
    dataDirectory: string
    targetSessionId?: string
    providerSessionId: string
  }): Promise<boolean>
}

import { expect, test } from 'vitest'

import { RetryableProcessExitProof } from '../../retryable-process-exit-proof'

test('shares a pending verdict, retries an unproven exit, and keeps a proven verdict', async () => {
  const proof = new RetryableProcessExitProof((verdict: string) => verdict === 'exited')
  const attempts: string[] = []
  let resolveFirst!: (verdict: string) => void
  const pending = new Promise<string>((resolve) => {
    resolveFirst = resolve
  })
  const unusedProbe = async () => {
    attempts.push('unexpected attempt')
    return 'unknown'
  }

  const first = proof.run(() => {
    attempts.push('initial attempt')
    return pending
  })
  const concurrent = proof.run(unusedProbe)
  resolveFirst('still running')

  await expect(Promise.all([first, concurrent])).resolves.toEqual([
    'still running',
    'still running'
  ])
  await expect(
    proof.run(async () => {
      attempts.push('retry')
      return 'exited'
    })
  ).resolves.toBe('exited')
  await expect(proof.run(unusedProbe)).resolves.toBe('exited')
  expect(attempts).toEqual(['initial attempt', 'retry'])
})

test('shares a rejected proof and lets the next call try again', async () => {
  const proof = new RetryableProcessExitProof((verdict: boolean) => verdict)
  const attempts: string[] = []
  const first = proof.run(async () => {
    attempts.push('initial attempt')
    throw new Error('exit probe failed')
  })
  const concurrent = proof.run(async () => {
    attempts.push('unexpected attempt')
    return false
  })

  await Promise.all([
    expect(first).rejects.toBeInstanceOf(Error),
    expect(concurrent).rejects.toBeInstanceOf(Error),
    expect(first).rejects.toHaveProperty('message', 'exit probe failed'),
    expect(concurrent).rejects.toHaveProperty('message', 'exit probe failed')
  ])

  await expect(
    proof.run(async () => {
      attempts.push('retry')
      return true
    })
  ).resolves.toBe(true)
  expect(attempts).toEqual(['initial attempt', 'retry'])
})

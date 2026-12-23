import { describe, expect, it } from 'vitest'
import { checkAccountBlocker } from './check-account-blocker'

const message =
  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings"
const check = {
  __typename: 'CheckRun',
  status: 'COMPLETED',
  conclusion: 'FAILURE',
  checkSuite: { app: { slug: 'github-actions' } },
  annotations: { nodes: [{ annotationLevel: 'FAILURE', message }] }
}

describe('checkAccountBlocker', () => {
  it('keeps the provider reason among other annotations and unknown check shapes', () => {
    expect(
      checkAccountBlocker([
        null,
        { state: 'FAILURE' },
        {
          ...check,
          annotations: {
            nodes: [
              null,
              { annotationLevel: 'NOTICE', message: 'Notice' },
              ...check.annotations.nodes
            ]
          }
        }
      ])
    ).toBe(message)
  })

  it.each([
    { ...check, status: 'IN_PROGRESS' },
    { ...check, conclusion: 'SUCCESS' },
    { ...check, checkSuite: { app: { slug: 'another-check-provider' } } },
    { ...check, annotations: undefined },
    { ...check, annotations: { nodes: [{ annotationLevel: 'WARNING', message }] } },
    {
      ...check,
      annotations: { nodes: [{ annotationLevel: 'FAILURE', message: 'Payment test failed' }] }
    },
    {
      ...check,
      annotations: {
        nodes: [
          { annotationLevel: 'FAILURE', message: 'The job was not started: runner unavailable' }
        ]
      }
    }
  ])('does not guess an account blocker from an ordinary or incomplete failure: %j', (raw) => {
    expect(checkAccountBlocker([raw])).toBeUndefined()
  })
})

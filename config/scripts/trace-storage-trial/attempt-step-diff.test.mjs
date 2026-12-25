import { expect, it } from 'vitest'
import { diffSteps } from './attempt-step-diff.mjs'

const step = (node, name, outcome = 'success') => ({
  node,
  type: 'tool',
  name,
  operation: null,
  file: null,
  outcome
})

it('aligns two attempts around what only one of them did', () => {
  const first = [step('a1', 'read'), step('a2', 'bash', 'failure'), step('a3', 'write')]
  const second = [
    step('b1', 'read'),
    step('b2', 'grep'),
    step('b3', 'bash'),
    step('b4', 'write'),
    step('b5', 'read')
  ]
  expect(diffSteps(first, second)).toEqual({
    same: 3,
    onlyFirst: [],
    onlySecond: ['b2', 'b5'],
    outcomeChanged: [['a2', 'b3']]
  })
})

it('counts the same tool on another file or with other arguments as different work', () => {
  const edit = (node, file) => ({ ...step(node, 'edit'), type: 'edit', file })
  const call = (node, operation) => ({ ...step(node, 'bash'), operation })
  expect(
    diffSteps([edit('a1', 'x'), call('a2', 'one')], [edit('b1', 'y'), call('b2', 'two')])
  ).toEqual({
    same: 0,
    onlyFirst: ['a1', 'a2'],
    onlySecond: ['b1', 'b2'],
    outcomeChanged: []
  })
})

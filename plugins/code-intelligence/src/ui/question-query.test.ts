import { expect, it } from 'vitest'
import { queryFrom } from './question-query.js'

const nothing = { transport: null, affected: null, entry: null, direction: null }

it.each([
  ['What relies on plugins:list?', { text: 'plugins:list', direction: 'used_by' }],
  [
    'Which parts of the mobile app use savePlan?',
    { text: 'savePlan', affected: 'mobile', direction: 'used_by' }
  ],
  [
    'What uses scope.start on the phone?',
    { text: 'scope.start', affected: 'mobile', direction: 'used_by' }
  ],
  [
    'What does the runtime method jobs.list lead to in the main process?',
    {
      text: 'jobs.list',
      transport: 'runtime-rpc',
      entry: 'desktop-main',
      direction: 'leads_to'
    }
  ],
  [
    'which events are used in the renderer',
    { text: '', transport: 'event', affected: 'desktop-renderer', direction: 'used_by' }
  ],
  ['What calls "Save plan"?', { text: 'Save plan', direction: 'used_by' }],
  ['plugins:list', { text: 'plugins:list' }],
  ['main window events', { text: 'main window events' }]
])('reads %j as a query with every part named', (question, query) => {
  expect(queryFrom(question)).toEqual({ ...nothing, ...query })
})

it.each([
  'Why does plugins:list exist?',
  'Who owns plugins:list?',
  'How many times is plugins:list called?',
  'What uses this?'
])('answers %j with nothing instead of a guess', (question) => {
  expect(queryFrom(question)).toBeNull()
})

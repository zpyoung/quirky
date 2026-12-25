import { afterEach, expect, it } from 'vitest'
import { answerLookup } from '../coordination/ownership-lookup-provider'
import { notesProject } from '../notes-project-fixture'
import examples from './ownership-lookup-v1.examples.json'

const project = notesProject()
afterEach(() => project.db.close())

it('answers version 1 exactly as its published examples say, so consumers can test without the plugin', () => {
  for (const { query, result } of Object.values(examples)) {
    expect(answerLookup(project.ledger, project.catalog, query)).toEqual(result)
  }
  expect(examples.otherMember.result).toEqual({ version: 1, status: 'denied' })
})

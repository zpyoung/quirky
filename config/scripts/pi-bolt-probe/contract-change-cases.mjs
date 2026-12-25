import assert from 'node:assert/strict'
import { details, edit, IMPACT, open, told } from './change-impact-chat.mjs'
import {
  EXTENDED_CLASS,
  GREETING_FILES,
  NESTED_TYPES,
  SHARED_INTERFACE
} from './impact-fixture-projects.mjs'
import { call } from './told-tool-calls.mjs'

const GREETER = GREETING_FILES.greeter
const CHANGED = call(IMPACT, {})
const REPEATED = /^Still the same as your last quirky_change_impact answer/
const testsOf = (answer) => answer.tests.map(({ path }) => path)

/** Which kinds of edits count as a changed contract, and when an answer is the last one again. */
export const contractChangeCases = [
  {
    title: 'a new member that subclasses have to add leads to one that lacks it, a private one not',
    async run(rig) {
      const chat = await open(rig, EXTENDED_CLASS)
      const helper = 'private flush(): void {}'
      const [, own, , found] = await told(
        chat,
        edit('src/store.ts', helper, `${helper}\n  private trim(): void {}`),
        CHANGED,
        edit(
          'src/store.ts',
          'abstract save(): void',
          'abstract save(): void\n  abstract load(): string'
        ),
        CHANGED
      )
      assert.match(own, /Store: signature unchanged, only its code changed/)
      assert.match(own, /Depends on it: nothing in the index\./)
      assert.match(own, /1 other place uses code that still promises the same\./)

      assert.match(found, /store\.ts:1 Store: signature changed/)
      assert.match(found, /store\.ts:3 Store\.load: new/)
      assert.match(found, /\n {2}src\/disk\.ts:3:14 error TS2515/)
      assert.match(found, /\] src\/disk\.ts:1 .* imports Store/)
      const [, last] = details(chat, IMPACT)
      assert.deepEqual(testsOf(last), ['src/disk.test.ts'])
    }
  },
  {
    title: 'a changed type leads to users of what is made of it, however many types lie between',
    async run(rig) {
      const chat = await open(rig, NESTED_TYPES)
      const [, found, , inferred] = await told(
        chat,
        edit('src/types.ts', 'size: number', 'size: string'),
        CHANGED,
        edit('src/types.ts', 'function scale(): number', 'function scale(): 1'),
        CHANGED
      )
      assert.match(found, /Inner: signature changed/)
      assert.match(found, /Outer: uses something here that changed/)
      assert.match(found, /measure: uses something here that changed/)
      assert.match(found, /\n {2}src\/user\.ts:3:55 error TS2322/)
      assert.match(found, /src\/user\.ts:3 run \(other\) calls measure/)
      assert.doesNotMatch(found, /inferred from what changed/)
      const [first] = details(chat, IMPACT)
      assert.deepEqual(testsOf(first), ['src/user.test.ts'])
      assert.match(
        inferred,
        /Not in this answer:\n(?: {2}.*\n)* {2}who uses scaled of src\/types\.ts, if its type is inferred/
      )
    }
  },
  {
    title: 'a comment or another layout in a type is no changed contract',
    async run(rig) {
      const chat = await open(rig, SHARED_INTERFACE)
      const [, found] = await told(
        chat,
        edit(
          GREETER,
          '  greet(name: string): string',
          "  // Says hello, but doesn't say to whom.\n  greet(name: string /* first */):\n    string"
        ),
        CHANGED
      )
      assert.match(found, /What changed: no name that other code could use/)
      assert.match(found, /Depends on it: nothing in the index\./)
      assert.match(found, /that change no declaration, such as an import or a comment/)
      const [{ tests, answer }] = details(chat, IMPACT)
      assert.deepEqual([tests, answer.contracts, answer.unaffected], [[], [], 0])
    }
  },
  {
    title: 'an answer is only the last one again if the model still has that one',
    async run(rig) {
      const chat = await open(rig, SHARED_INTERFACE, { keepRecentTokens: 50 })
      const [one, two] = ['greet(name: string)', 'greet(name: string, tongue: string)']
      const [, first, , broken, , mended, again] = await told(
        chat,
        edit(GREETER, 'name.trim()', 'name.trimEnd()'),
        CHANGED,
        edit(GREETER, one, two),
        CHANGED,
        edit(GREETER, two, one),
        CHANGED,
        CHANGED
      )
      assert.match(broken, /error TS2554/)
      const withoutIds = (text) => text.replaceAll(/\b[a-f0-9]{12}\b/g, '')
      assert.equal(withoutIds(mended), withoutIds(first))
      assert.match(again, REPEATED)

      await chat.send('say something else')
      await chat.compact()
      const [afterwards, repeated] = await told(chat, CHANGED, CHANGED)
      assert.equal(withoutIds(afterwards), withoutIds(first))
      assert.match(repeated, REPEATED)
    }
  }
]

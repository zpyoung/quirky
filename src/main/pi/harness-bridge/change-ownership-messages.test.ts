import { expectTypeOf, it } from 'vitest'
import type { z } from 'zod'
import type { HarnessModuleMessages } from '../../../packages/plugin-sdk/harness-bridge'
import type { OWNERSHIP_CONTRACT } from '../../../shared/harness-bridge/ownership-contract'

type Sdk = HarnessModuleMessages['ownership']['requests']
type Host = (typeof OWNERSHIP_CONTRACT)['requests']
type Asked<Name extends keyof Host> = z.infer<Host[Name]['params']>
type Answered<Name extends keyof Host> = z.infer<Host[Name]['result']>

it('has one set of message types in the SDK and the host', () => {
  expectTypeOf<keyof Sdk>().toEqualTypeOf<keyof Host>()
  expectTypeOf<Sdk['available']['result']>().branded.toEqualTypeOf<Answered<'available'>>()
  expectTypeOf<Sdk['plan']['params']>().branded.toEqualTypeOf<Asked<'plan'>>()
  expectTypeOf<Sdk['plan']['result']>().branded.toEqualTypeOf<Answered<'plan'>>()
  expectTypeOf<Sdk['status']['result']>().branded.toEqualTypeOf<Answered<'status'>>()
  expectTypeOf<Sdk['ask']['params']>().branded.toEqualTypeOf<Asked<'ask'>>()
  expectTypeOf<Sdk['ask']['result']>().branded.toEqualTypeOf<Answered<'ask'>>()
  expectTypeOf<Sdk['exclusive']['params']>().branded.toEqualTypeOf<Asked<'exclusive'>>()
  expectTypeOf<Sdk['exclusive']['result']>().branded.toEqualTypeOf<Answered<'exclusive'>>()
  expectTypeOf<Sdk['target']['params']>().branded.toEqualTypeOf<Asked<'target'>>()
  expectTypeOf<Sdk['target']['result']>().branded.toEqualTypeOf<Answered<'target'>>()
  expectTypeOf<Sdk['news']['params']>().branded.toEqualTypeOf<Asked<'news'>>()
  expectTypeOf<Sdk['news']['result']>().branded.toEqualTypeOf<Answered<'news'>>()
})

import { expectTypeOf, it } from 'vitest'
import type { z } from 'zod'
import type { HarnessModuleMessages } from '../../../packages/plugin-sdk/harness-bridge'
import type { CHANGE_IMPACT_CONTRACT } from '../../../shared/harness-bridge/change-impact-contract'

type Sdk = HarnessModuleMessages['change-impact']['requests']
type Host = (typeof CHANGE_IMPACT_CONTRACT)['requests']
type Asked<Name extends keyof Host> = z.infer<Host[Name]['params']>
type Answered<Name extends keyof Host> = z.infer<Host[Name]['result']>

it('has one set of message types in the SDK and the host', () => {
  expectTypeOf<keyof Sdk>().toEqualTypeOf<keyof Host>()
  // `branded` sees through the parts the SDK's types are put together from.
  expectTypeOf<Sdk['available']['result']>().branded.toEqualTypeOf<Answered<'available'>>()
  expectTypeOf<Sdk['ask']['params']>().branded.toEqualTypeOf<Asked<'ask'>>()
  expectTypeOf<Sdk['ask']['result']>().branded.toEqualTypeOf<Answered<'ask'>>()
  expectTypeOf<Sdk['more']['params']>().branded.toEqualTypeOf<Asked<'more'>>()
  expectTypeOf<Sdk['more']['result']>().branded.toEqualTypeOf<Answered<'more'>>()
  expectTypeOf<Sdk['expand']['params']>().branded.toEqualTypeOf<Asked<'expand'>>()
  expectTypeOf<Sdk['expand']['result']>().branded.toEqualTypeOf<Answered<'expand'>>()
  expectTypeOf<Sdk['problems']['params']>().branded.toEqualTypeOf<Asked<'problems'>>()
  expectTypeOf<Sdk['problems']['result']>().branded.toEqualTypeOf<Answered<'problems'>>()
  expectTypeOf<Sdk['navigate']['params']>().branded.toEqualTypeOf<Asked<'navigate'>>()
  expectTypeOf<Sdk['navigate']['result']>().branded.toEqualTypeOf<Answered<'navigate'>>()
})

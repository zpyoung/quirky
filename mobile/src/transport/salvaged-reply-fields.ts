import { z } from 'zod'
import { salvagedOptional, salvagingArray } from '../../../src/shared/zod-salvage'

// Optional RPC reply members: a value of the wrong type reads as absent instead of failing the reply.

export function salvagedText(name: string) {
  return salvagedOptional(name, z.string())
}

/** An explicit `null` survives, for members where it says something absence does not. */
export function salvagedNullableText(name: string) {
  return salvagedOptional(name, z.string().nullable())
}

/** A list member; anything but an array reads as absent, and bad entries drop out. */
export function salvagedTextList(name: string) {
  return salvagedOptional(name, salvagingArray(z.string()))
}

export function salvagedNumber(name: string) {
  return salvagedOptional(name, z.number())
}

export function salvagedNullableNumber(name: string) {
  return salvagedOptional(name, z.number().nullable())
}

/** A number member; non-finite reads as absent. */
export function salvagedFiniteNumber(name: string) {
  return salvagedOptional(name, z.number().finite())
}

export function salvagedNullableFiniteNumber(name: string) {
  return salvagedOptional(name, z.number().finite().nullable())
}

export function salvagedFlag(name: string) {
  return salvagedOptional(name, z.boolean())
}

/** A tri-state member: an explicit `null` is a value, not an absence. */
export function salvagedNullableFlag(name: string) {
  return salvagedOptional(name, z.boolean().nullable())
}

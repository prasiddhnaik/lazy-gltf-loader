// The public entry point only references the consumer-facing declarations.
import { createOpen as open } from './experimental/static'
import type { CreateOpen } from './experimental/contract.js'

export * from './experimental/contract.js'
export const createOpen: CreateOpen = open

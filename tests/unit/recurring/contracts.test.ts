/**
 * Architect finding 4 (task 4.4): the pgEnums (src/db/schema/recurring.ts),
 * the Zod contracts (features/recurring/schema.ts) and the pure engine
 * (features/recurring/engine/schedule.ts) must ALL speak the same unions,
 * derived from the ONE tuple per enum in features/recurring/contracts.ts.
 * These are compile-time type-equality checks — they fail `tsc`, not just
 * at runtime — plus a runtime guard that contracts.ts stays import-free so
 * it can never drag server code into the client bundle.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import type { z } from 'zod'

import {
  recurringFrequencyEnum,
  recurringKindEnum,
  recurringStatusEnum,
  type recurringRules,
} from '../../../src/db/schema/recurring'
import {
  RECURRING_FREQUENCIES,
  RECURRING_KINDS,
  RECURRING_STATUSES,
} from '../../../src/features/recurring/contracts'
import type {
  RecurringFrequency,
  RecurringStatus,
  RuleWindow,
} from '../../../src/features/recurring/engine/schedule'
import {
  recurringFrequencySchema,
  recurringStatusSchema,
  type recurringKindSchema,
} from '../../../src/features/recurring/schema'

/** TypeScript's strictest equality: types must be mutually assignable AND
 * have identical structure relationships (the classic vitest Idiom). */
type Equal<TLeft, TRight> =
  (<T>() => T extends TLeft ? 1 : 2) extends <T>() => T extends TRight ? 1 : 2
    ? true
    : false
type Expect<T extends true> = T

describe('recurring contract tuples (architect finding 4)', () => {
  test('the pgEnums are derived from the tuples', () => {
    // Derivation is checked by the compiler at the pgEnum call sites; here
    // we pin the resulting value unions AND the runtime value lists.
    type FrequencyEnum = (typeof recurringFrequencyEnum.enumValues)[number]
    type StatusEnum = (typeof recurringStatusEnum.enumValues)[number]
    type KindEnum = (typeof recurringKindEnum.enumValues)[number]

    const frequencyCheck: Expect<Equal<FrequencyEnum, RecurringFrequency>> =
      true
    const statusCheck: Expect<Equal<StatusEnum, RecurringStatus>> = true
    const kindCheck: Expect<Equal<KindEnum, (typeof RECURRING_KINDS)[number]>> =
      true
    expect([frequencyCheck, statusCheck, kindCheck]).toEqual([true, true, true])

    expect([...recurringFrequencyEnum.enumValues]).toEqual(
      RECURRING_FREQUENCIES,
    )
    expect([...recurringStatusEnum.enumValues]).toEqual(RECURRING_STATUSES)
    expect([...recurringKindEnum.enumValues]).toEqual(RECURRING_KINDS)
  })

  test('the rule table columns carry exactly those unions', () => {
    type Row = typeof recurringRules.$inferSelect
    const frequency: Expect<
      Equal<Row['frequency'], (typeof RECURRING_FREQUENCIES)[number]>
    > = true
    const status: Expect<
      Equal<Row['status'], (typeof RECURRING_STATUSES)[number]>
    > = true
    const kind: Expect<Equal<Row['kind'], (typeof RECURRING_KINDS)[number]>> =
      true
    expect([frequency, status, kind]).toEqual([true, true, true])
  })

  test('the Zod schemas accept exactly the tuple members', () => {
    const zodFrequency: Expect<
      Equal<
        z.infer<typeof recurringFrequencySchema>,
        (typeof RECURRING_FREQUENCIES)[number]
      >
    > = true
    const engineLink: Expect<
      Equal<z.infer<typeof recurringFrequencySchema>, RecurringFrequency>
    > = true
    const zodStatus: Expect<
      Equal<z.infer<typeof recurringStatusSchema>, RecurringStatus>
    > = true
    const zodKind: Expect<
      Equal<
        z.infer<typeof recurringKindSchema>,
        (typeof RECURRING_KINDS)[number]
      >
    > = true
    expect([zodFrequency, engineLink, zodStatus, zodKind]).toEqual([
      true,
      true,
      true,
      true,
    ])
  })

  test('the engine window uses the shared status union', () => {
    const windowStatus: Expect<
      Equal<RuleWindow['status'], (typeof RECURRING_STATUSES)[number]>
    > = true
    expect(windowStatus).toBe(true)
  })

  test('every tuple member parses and rejects neighbours', () => {
    for (const frequency of RECURRING_FREQUENCIES) {
      expect(recurringFrequencySchema.safeParse(frequency).success).toBe(true)
    }
    expect(recurringFrequencySchema.safeParse('fortnightly').success).toBe(
      false,
    )
    for (const status of RECURRING_STATUSES) {
      expect(recurringStatusSchema.safeParse(status).success).toBe(true)
    }
    expect(recurringStatusSchema.safeParse('archived').success).toBe(false)
  })

  test('contracts.ts imports nothing (safe for the client bundle)', () => {
    const source = readFileSync(
      new URL('../../../src/features/recurring/contracts.ts', import.meta.url),
      'utf8',
    )
    expect(source).not.toMatch(/^\s*import\s/m)
    expect(source).not.toMatch(/from\s+['"]/)
  })
})

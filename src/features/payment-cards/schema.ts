import { z } from 'zod'

import { isIsoDate } from '../../lib/dates'
import { amountInput, signedBalanceInput } from '../../lib/money-input'

// eslint-disable-next-line no-control-regex -- Card labels must reject ASCII controls before trimming.
const printableLabel = /^[^\x00-\x1f\x7f]*$/u

const cardLabel = z
  .string()
  .regex(printableLabel, 'Remove control characters.')
  .refine(
    (value) => !/\b(?:pin|cvv2?|cvc2?|password|passcode|otp)\b/iu.test(value),
    'Remove credentials from the card label.',
  )
  .trim()
  .min(1, 'Enter a card label.')
  .max(60, 'Use 60 characters or fewer.')

const displayLabel = cardLabel.refine(
  (value) => (value.match(/\p{Nd}/gu)?.length ?? 0) <= 4,
  'Use at most four digits in a card label.',
)
const issuer = cardLabel.regex(
  /^[^\p{Nd}]*$/u,
  'Remove digits from the issuer name.',
)
const cycleDay = z.number().int().min(1).max(31)

const cardDetails = z.strictObject({
  name: displayLabel,
  issuer: issuer.nullable().optional(),
  nickname: displayLabel.nullable().optional(),
  lastFour: z
    .string()
    .regex(/^[0-9]{4}$/u, 'Enter exactly four digits.')
    .nullable()
    .optional(),
  openingDate: z
    .string()
    .refine(
      (value) => value >= '0001-01-01' && isIsoDate(value),
      'Enter a real date in YYYY-MM-DD format.',
    ),
  openingAmount: signedBalanceInput,
  creditLimit: amountInput.nullable().optional(),
  statementDay: cycleDay.nullable().optional(),
  dueDay: cycleDay.nullable().optional(),
})

export const createPaymentCardInput = cardDetails.extend({
  currency: z.literal('INR').default('INR'),
})
export type CreatePaymentCardInput = z.infer<typeof createPaymentCardInput>

/** Omitted fields preserve the saved value. Null clears optional metadata. */
export const updatePaymentCardInput = cardDetails
  .partial()
  .extend({ id: z.uuid(), expectedRevision: z.int32().min(1) })
  .refine(
    ({ id: _id, expectedRevision: _expectedRevision, ...changes }) =>
      Object.values<unknown>(changes).some((value) => value !== undefined),
    'Nothing to change.',
  )
export type UpdatePaymentCardInput = z.infer<typeof updatePaymentCardInput>

export const setPaymentCardArchivedInput = z.strictObject({
  id: z.uuid(),
  expectedRevision: z.int32().positive(),
  archived: z.boolean(),
})

const asOf = cardDetails.shape.openingDate.optional()
export const listPaymentCardsInput = z.strictObject({
  asOf,
  includeArchived: z.boolean().default(false),
  cursor: z.uuid().optional(),
})

export const getPaymentCardInput = z.strictObject({ id: z.uuid(), asOf })

export const paymentCardDto = cardDetails
  .omit({ openingAmount: true, creditLimit: true })
  .required()
  .extend({
    id: z.uuid(),
    currency: z.literal('INR'),
    openingAmountMinor: z.int(),
    creditLimitMinor: z.int().positive().nullable(),
    revision: z.int32().positive(),
    archivedAt: z.iso.datetime().nullable(),
    // Null before the opening day. A negative balance is available credit.
    outstandingMinor: z.int().nullable(),
  })

export type PaymentCardDto = z.infer<typeof paymentCardDto>

export const paymentCardPage = z.strictObject({
  asOf: cardDetails.shape.openingDate,
  items: z.array(paymentCardDto),
  nextCursor: z.uuid().nullable(),
})
export type PaymentCardPage = z.infer<typeof paymentCardPage>

import { z } from 'zod'

export const repairItem = z.strictObject({
  transactionId: z.uuid(),
  cardId: z.uuid(),
  expectedUpdatedAt: z.iso.datetime({ precision: 3 }),
  expectedCardRevision: z.int32().positive(),
  revisionId: z.uuid(),
})
export type RepairItem = z.infer<typeof repairItem>

export const repairManifest = z.strictObject({
  userId: z.string().trim().min(1).max(128),
  items: z
    .array(repairItem)
    .min(1)
    .max(50)
    .refine(
      (items) =>
        new Set(items.map((item) => item.transactionId)).size ===
          items.length &&
        new Set(items.map((item) => item.revisionId)).size === items.length,
      'Each transaction and revision must appear once.',
    ),
})

export const repairCommand = z.union([
  z.tuple([
    z.literal('scan'),
    repairManifest.shape.userId,
    z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    z.string().min(1),
  ]),
  z.tuple([
    z.enum(['preview', 'preview-undo']),
    z.string().min(1),
    z.string().min(1),
  ]),
  z.tuple([
    z.enum(['apply', 'undo']),
    z.string().min(1),
    z.literal('--confirm'),
  ]),
])

// Suggestions only. No matching text is copied into the review file.
export function isPaymentCandidate(category: string, notes: string | null) {
  return /card|credit|\bcred\b|\bcc\b|repay|bill payment/i.test(
    [category, notes].join(' '),
  )
}

export type RepairManifest = z.infer<typeof repairManifest>

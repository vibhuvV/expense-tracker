import { z } from 'zod'

export const reviewDecision = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({
    enabled: z.literal(true),
    token: z.string().length(64),
    excludedIds: z.array(z.string().min(1).max(128)),
    archiveBudgetIds: z.array(z.string().min(1).max(128)),
  }),
])

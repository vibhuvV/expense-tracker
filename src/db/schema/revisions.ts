/**
 * The revision log (ADR-0015): every create, update, delete and restore of a
 * soft-deletable entity writes one row here in the SAME transaction as the
 * mutation, with the changed fields as a JSON diff (field → before/after).
 * Append-only history: rows are never updated and never cascade from the
 * entity tables, so the audit trail survives a Trash purge.
 */
import {
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core'

import { users } from './auth'

export const revisionActionEnum = pgEnum('revision_action', [
  'create',
  'update',
  'delete',
  'restore',
])

/**
 * Entity-type discriminators that more than one feature writes (ADR-0015).
 * Feature-private ones live with their feature (e.g. TRANSACTION_ENTITY =
 * 'transaction' in features/transactions/server/service.ts); this shared
 * constant is imported by the recurring service so every writer spells the
 * recurring-rule discriminator identically.
 */
export const RECURRING_RULE_ENTITY = 'recurring_rule'

/** One field's before/after pair inside a revision diff. */
export interface RevisionFieldDiff {
  before: unknown
  after: unknown
}

export const entityRevisions = pgTable(
  'entity_revisions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Feature-chosen discriminator, e.g. 'transaction' (ADR-0009). */
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    action: revisionActionEnum('action').notNull(),
    /** Field-level diff: { [field]: { before, after } }; create fills after only. */
    diff: jsonb('diff').$type<Record<string, RevisionFieldDiff>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('entity_revisions_id_user_id_unique').on(t.id, t.userId),
    index('entity_revisions_user_entity_created_idx').on(
      t.userId,
      t.entityType,
      t.entityId,
      t.createdAt,
    ),
  ],
)

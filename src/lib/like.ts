/**
 * LIKE-pattern escaping for text search (AC12.3, Phase 8): the user's `q`
 * is a case-insensitive CONTAINS where the SQL LIKE wildcards `%`, `_` and
 * `\` are literal TEXT, never patterns. One helper, unit-tested, so every
 * scope a repository searches (notes, tag names, category names) escapes
 * identically. Pure string logic — client-safe, no database imports, so
 * repositories may use it under the boundaries rule (Architecture §3).
 */

/**
 * Escapes LIKE wildcards so a fragment matches itself literally: a lone
 * `\` doubles first (it is the escape character itself), then `%` and `_`
 * are neutralised. Order matters — escaping `%` before `\` would leave the
 * backslash in `\%` open to a second meaning.
 */
export function escapeLikePattern(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_')
}

/** The full ILIKE operand: the escaped literal wrapped in contains-wildcards. */
export function likeContains(text: string): string {
  return `%${escapeLikePattern(text)}%`
}

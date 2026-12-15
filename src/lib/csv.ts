/**
 * Hand-rolled RFC 4180 CSV writer (task 8.2, backlog #28: no CSV package —
 * ADR-0012). Pure string logic, client-safe, unit-tested:
 *
 * - Rows join with commas and END with CRLF (every row, including the last
 *   one — RFC 4180 §2.2 allows the trailing CRLF and Excel reads it fine).
 * - A cell containing a quote, comma, CR or LF is wrapped in double quotes
 *   with inner quotes doubled (§2.6-2.7).
 * - Formula-injection neutralisation (AC13.3): a cell whose FIRST character
 *   is `=`, `+`, `-`, `@` or tab is prefixed with a single quote, so a
 *   spreadsheet application treats it as text instead of a formula. This is
 *   applied to EVERY cell by the writer, never left to each caller.
 * - `csvDocument` prepends the UTF-8 BOM (U+FEFF): the string encodes to
 *   EF BB BF over the wire, which makes Excel and Google Sheets read the
 *   file as UTF-8 (Indian text survives).
 *
 * Cells are always strings — callers format numbers exactly (money stays
 * integer paise until formatMinorAsDecimal turns it into decimal text).
 */

/** Characters a cell must never START with on a spreadsheet grid (AC13.3). */
const FORMULA_PREFIXES = new Set(['=', '+', '-', '@', '\t'])

function needsQuotes(cell: string): boolean {
  return (
    cell.includes('"') ||
    cell.includes(',') ||
    cell.includes('\r') ||
    cell.includes('\n')
  )
}

/** One CSV cell: injection-neutralised and quote-escaped when needed. */
export function csvCell(raw: string): string {
  const safe = FORMULA_PREFIXES.has(raw.charAt(0)) ? `'${raw}` : raw
  if (!needsQuotes(safe)) return safe
  return `"${safe.replaceAll('"', '""')}"`
}

/** One CSV row: cells joined with commas, terminated with CRLF. */
export function csvRow(cells: string[]): string {
  return `${cells.map(csvCell).join(',')}\r\n`
}

/**
 * The whole document: BOM first, then the rows (header row first) each
 * CRLF-terminated. The BOM lives here so no response can forget it.
 */
export function csvDocument(rows: string[][]): string {
  return `\uFEFF${rows.map(csvRow).join('')}`
}

/**
 * The hand-rolled CSV writer (task 8.2, backlog #28 — no package, ADR-0012)
 * and the exact paise→decimal Amount formatting: RFC 4180 quoting, CRLF
 * endings, the UTF-8 BOM, formula-injection neutralisation (AC13.3) and
 * lossless integer money text (AC13.4). Pure logic — no I/O.
 */
import { describe, expect, test } from 'vitest'

import { csvCell, csvDocument, csvRow } from '../../src/lib/csv'
import { formatMinorAsDecimal } from '../../src/lib/money'

describe('csvDocument', () => {
  test('the header row is exact and the document starts with the UTF-8 BOM', () => {
    const csv = csvDocument([
      [
        'Date',
        'Type',
        'Category',
        'Amount',
        'Currency',
        'Tags',
        'Notes',
        'Recurring rule',
      ],
    ])
    expect(csv).toBe(
      '\uFEFFDate,Type,Category,Amount,Currency,Tags,Notes,Recurring rule\r\n',
    )
    // The BOM must be the body's first bytes (EF BB BF) so Excel reads UTF-8.
    expect([...Buffer.from(csv, 'utf8').subarray(0, 3)]).toEqual([
      0xef, 0xbb, 0xbf,
    ])
  })

  test('every row ends with CRLF, including the last one', () => {
    const csv = csvDocument([
      ['2026-12-01', 'expense'],
      ['2026-12-02', 'income'],
    ])
    expect(csv).toBe('\uFEFF2026-12-01,expense\r\n2026-12-02,income\r\n')
    expect(csv.endsWith('\r\n')).toBe(true)
    expect(csv.includes('\n')).toBe(true) // CRLF is a two-character pair
    expect(csv.match(/\r\n/gu)?.length).toBe(2)
  })
})

describe('csvCell quoting (RFC 4180)', () => {
  test('wraps cells that contain commas in quotes', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('Groceries, fresh')).toBe('"Groceries, fresh"')
  })

  test('doubles inner quotes and wraps the cell', () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('"')).toBe('""""')
  })

  test('wraps cells with CR or LF (a multi-line note stays one cell)', () => {
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"')
    expect(csvCell('line1\r\nline2')).toBe('"line1\r\nline2"')
  })

  test('leaves plain text and empty strings alone', () => {
    expect(csvCell('Groceries')).toBe('Groceries')
    expect(csvCell('')).toBe('')
    expect(csvCell('किराना 🛒 ₹१२३')).toBe('किराना 🛒 ₹१२३')
  })

  test('a quoted cell keeps CRLF row framing intact (round trip)', () => {
    const csv = csvDocument([
      ['Date', 'Notes'],
      ['2026-12-01', 'a,b "c"'],
    ])
    expect(csv.split('\r\n')[0]).toBe('\uFEFFDate,Notes')
    expect(csv.split('\r\n')[1]).toBe('2026-12-01,"a,b ""c"""')
  })
})

describe('csvCell formula-injection neutralisation (AC13.3)', () => {
  test('prefixes a single quote for every dangerous first character', () => {
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)")
    expect(csvCell('+1800-000')).toBe("'+1800-000")
    expect(csvCell('-refund')).toBe("'-refund")
    expect(csvCell('@import(url)')).toBe("'@import(url)")
    expect(csvCell('\t=tabbed')).toBe("'\t=tabbed")
  })

  test('neutralises first and quotes when both apply', () => {
    expect(csvCell('=1,2')).toBe('"\'=1,2"')
    expect(csvCell('=cmd|"calc"')).toBe('"\'=cmd|""calc"""')
  })

  test('a safe leading character is never prefixed', () => {
    expect(csvCell('3+4')).toBe('3+4')
    expect(csvCell('rent = 20000')).toBe('rent = 20000')
  })

  test('the prefix is only for the FIRST character', () => {
    expect(csvCell('a=b')).toBe('a=b')
    expect(csvCell('x\ty')).toBe('x\ty')
  })
})

describe('formatMinorAsDecimal (AC13.1, AC13.4)', () => {
  test('converts paise to exact plain decimal rupees', () => {
    expect(formatMinorAsDecimal(123_450)).toBe('1234.50')
    expect(formatMinorAsDecimal(30_000_000_000)).toBe('300000000.00')
    expect(formatMinorAsDecimal(5)).toBe('0.05')
    expect(formatMinorAsDecimal(100)).toBe('1.00')
    expect(formatMinorAsDecimal(99_999)).toBe('999.99')
  })

  test('no thousands grouping, no currency symbol', () => {
    expect(formatMinorAsDecimal(12_000_000)).toBe('120000.00')
    expect(formatMinorAsDecimal(9_000_000_000_000_000)).toBe(
      '90000000000000.00',
    )
  })

  test('negative minor units keep a leading minus', () => {
    expect(formatMinorAsDecimal(-123_450)).toBe('-1234.50')
    expect(formatMinorAsDecimal(-5)).toBe('-0.05')
  })

  test('refuses non-safe-integer input (money is never a float)', () => {
    expect(() => formatMinorAsDecimal(1.5)).toThrow(RangeError)
    expect(() => formatMinorAsDecimal(Number.MAX_SAFE_INTEGER + 1)).toThrow(
      RangeError,
    )
    expect(() => formatMinorAsDecimal(Number.NaN)).toThrow(RangeError)
  })
})

describe('csvRow', () => {
  test('joins cells with commas and terminates with CRLF', () => {
    expect(csvRow(['2026-12-15', 'expense', '1234.50'])).toBe(
      '2026-12-15,expense,1234.50\r\n',
    )
  })
})

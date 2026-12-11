import { expect, test } from 'vitest'

import { DATE_FORMATS } from '../../src/features/auth/contracts'
import { addDays, dayNumberOf } from '../../src/lib/dates'
import {
  formatDay,
  formatDayHeading,
  formatTimestamp,
} from '../../src/components/format'

/**
 * The date-format preference's style matrix (owner feature). Pure string
 * work, so it lives beside the other client suites; the assertions pin the
 * exact bytes every style produces — SSR and the browser must never drift.
 */
test('formatDay renders every DATE_FORMATS style from one ISO day', () => {
  expect(formatDay('2026-12-11', 'DD_MMM_YYYY')).toBe('11 Dec 2026')
  expect(formatDay('2026-12-11', 'DD/MM/YYYY')).toBe('11/12/2026')
  expect(formatDay('2026-12-11', 'MM/DD/YYYY')).toBe('12/11/2026')
  expect(formatDay('2026-12-11', 'YYYY-MM-DD')).toBe('2026-12-11')
})

test('the default style is the historical DD_MMM_YYYY output', () => {
  // Existing call sites omit the style: byte-identical to before.
  expect(formatDay('2026-01-02')).toBe('2 Jan 2026')
  expect(formatDay('2026-12-11')).toBe(formatDay('2026-12-11', 'DD_MMM_YYYY'))
})

test('numeric styles keep the zero padding of the ISO parts', () => {
  expect(formatDay('2026-02-06', 'DD/MM/YYYY')).toBe('06/02/2026')
  expect(formatDay('2026-02-06', 'MM/DD/YYYY')).toBe('02/06/2026')
})

test('formatDayHeading keeps Today/Yesterday and styles the rest', () => {
  const today = '2026-12-11'
  expect(formatDayHeading(today, today)).toBe('Today')
  expect(formatDayHeading(addDays(today, -1), today)).toBe('Yesterday')
  // 0001-01-01 was a Monday; 2026-12-11 is a Friday (day count mod 7).
  expect(formatDayHeading('2026-12-11', '2026-12-15')).toBe('Fri, 11 Dec 2026')
  expect(formatDayHeading('2026-12-11', '2026-12-15', 'MM/DD/YYYY')).toBe(
    'Fri, 12/11/2026',
  )
})

test('every tuple member yields a distinct, complete rendering', () => {
  const renderings = DATE_FORMATS.map((style) => formatDay('2026-06-15', style))
  expect(new Set(renderings).size).toBe(DATE_FORMATS.length)
  for (const rendering of renderings) {
    expect(rendering).toContain('2026')
    expect(rendering.toLowerCase()).not.toContain('undefined')
  }
})

test('timestamps stay in the fixed DD_MMM form regardless of the style', () => {
  // formatTimestamp is deliberately untouched by the preference.
  expect(formatTimestamp('2026-12-11T09:30:00.000Z', 'UTC')).toBe(
    '11 Dec 2026, 09:30',
  )
  // 0001-01-01 was a Monday; the day count mod 7 maps 0 → Monday, so
  // Friday (2026-12-11) maps to 4.
  expect(dayNumberOf('2026-12-11') % 7).toBe(4)
})

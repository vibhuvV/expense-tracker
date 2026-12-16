/**
 * The 18 default categories seeded for every new account (AC1.9, AC2.1,
 * ADR-0009 appendix). Names verbatim; expense sort_order 1–13, income 1–5.
 * `is_fixed` true only for Rent, Utilities, Subscriptions (AC2.7).
 *
 * `icon` is a lucide icon NAME string (kebab-case, per ADR-0009) — each one
 * distinct and verified present in the installed lucide-react. `color` is a
 * 6-digit hex string; all 18 are distinct. Seeds are archived=false and
 * is_seed=true; they become ordinary user data on edit/reorder (AC2.6).
 */
import type { categoryKindEnum } from '../../db/schema/categories'

export type CategoryKind = (typeof categoryKindEnum.enumValues)[number]

export interface SeedCategory {
  name: string
  kind: CategoryKind
  icon: string
  color: string
  isFixed: boolean
  isInvestment?: boolean
  sortOrder: number
}

const EXPENSE = 'expense' as const
const INCOME = 'income' as const

export const defaultCategories: readonly SeedCategory[] = [
  // Expense — sort_order 1–13 (AC2.1 order)
  {
    name: 'Food & Dining',
    kind: EXPENSE,
    icon: 'utensils',
    color: '#f97316',
    isFixed: false,
    sortOrder: 1,
  },
  {
    name: 'Groceries',
    kind: EXPENSE,
    icon: 'shopping-cart',
    color: '#22c55e',
    isFixed: false,
    sortOrder: 2,
  },
  {
    name: 'Rent',
    kind: EXPENSE,
    icon: 'house',
    color: '#8b5cf6',
    isFixed: true,
    sortOrder: 3,
  },
  {
    name: 'Transport',
    kind: EXPENSE,
    icon: 'bus',
    color: '#3b82f6',
    isFixed: false,
    sortOrder: 4,
  },
  {
    name: 'Utilities',
    kind: EXPENSE,
    icon: 'zap',
    color: '#eab308',
    isFixed: true,
    sortOrder: 5,
  },
  {
    name: 'Shopping',
    kind: EXPENSE,
    icon: 'shopping-bag',
    color: '#ec4899',
    isFixed: false,
    sortOrder: 6,
  },
  {
    name: 'Health',
    kind: EXPENSE,
    icon: 'heart',
    color: '#ef4444',
    isFixed: false,
    sortOrder: 7,
  },
  {
    name: 'Entertainment',
    kind: EXPENSE,
    icon: 'clapperboard',
    color: '#14b8a6',
    isFixed: false,
    sortOrder: 8,
  },
  {
    name: 'Subscriptions',
    kind: EXPENSE,
    icon: 'repeat',
    color: '#6366f1',
    isFixed: true,
    sortOrder: 9,
  },
  {
    name: 'Investments/SIP',
    isInvestment: true,
    kind: EXPENSE,
    icon: 'trending-up',
    color: '#10b981',
    isFixed: false,
    sortOrder: 10,
  },
  {
    name: 'Education',
    kind: EXPENSE,
    icon: 'graduation-cap',
    color: '#f59e0b',
    isFixed: false,
    sortOrder: 11,
  },
  {
    name: 'Travel',
    kind: EXPENSE,
    icon: 'plane',
    color: '#06b6d4',
    isFixed: false,
    sortOrder: 12,
  },
  {
    name: 'Other',
    kind: EXPENSE,
    icon: 'circle-ellipsis',
    color: '#64748b',
    isFixed: false,
    sortOrder: 13,
  },
  // Income — sort_order 1–5
  {
    name: 'Salary',
    kind: INCOME,
    icon: 'banknote',
    color: '#16a34a',
    isFixed: false,
    sortOrder: 1,
  },
  {
    name: 'Freelance',
    kind: INCOME,
    icon: 'laptop',
    color: '#a855f7',
    isFixed: false,
    sortOrder: 2,
  },
  {
    name: 'Interest/Dividends',
    kind: INCOME,
    icon: 'percent',
    color: '#d946ef',
    isFixed: false,
    sortOrder: 3,
  },
  {
    name: 'Gifts',
    kind: INCOME,
    icon: 'gift',
    color: '#f43f5e',
    isFixed: false,
    sortOrder: 4,
  },
  {
    name: 'Other',
    kind: INCOME,
    icon: 'circle-plus',
    color: '#0ea5e9',
    isFixed: false,
    sortOrder: 5,
  },
]

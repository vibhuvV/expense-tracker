import {
  Banknote,
  Bus,
  CircleEllipsis,
  CirclePlus,
  Clapperboard,
  Gift,
  GraduationCap,
  Heart,
  House,
  Laptop,
  Percent,
  Plane,
  Repeat,
  ShoppingBag,
  ShoppingCart,
  Tag,
  TrendingUp,
  Utensils,
  Zap,
  type LucideIcon,
} from 'lucide-react'

export const categoryColors = [
  { value: '#ef4444', label: 'Red' },
  { value: '#f97316', label: 'Orange' },
  { value: '#eab308', label: 'Yellow' },
  { value: '#22c55e', label: 'Green' },
  { value: '#14b8a6', label: 'Teal' },
  { value: '#06b6d4', label: 'Cyan' },
  { value: '#3b82f6', label: 'Blue' },
  { value: '#6366f1', label: 'Indigo' },
  { value: '#8b5cf6', label: 'Violet' },
  { value: '#ec4899', label: 'Pink' },
  { value: '#f43f5e', label: 'Rose' },
  { value: '#64748b', label: 'Slate' },
]

export const categoryIcons = {
  tag: { label: 'Tag', Icon: Tag },
  utensils: { label: 'Utensils', Icon: Utensils },
  'shopping-cart': { label: 'Shopping cart', Icon: ShoppingCart },
  house: { label: 'House', Icon: House },
  bus: { label: 'Bus', Icon: Bus },
  zap: { label: 'Lightning', Icon: Zap },
  'shopping-bag': { label: 'Shopping bag', Icon: ShoppingBag },
  heart: { label: 'Heart', Icon: Heart },
  clapperboard: { label: 'Clapperboard', Icon: Clapperboard },
  repeat: { label: 'Repeat', Icon: Repeat },
  'trending-up': { label: 'Trending up', Icon: TrendingUp },
  'graduation-cap': { label: 'Graduation cap', Icon: GraduationCap },
  plane: { label: 'Plane', Icon: Plane },
  'circle-ellipsis': { label: 'Circle with dots', Icon: CircleEllipsis },
  banknote: { label: 'Banknote', Icon: Banknote },
  laptop: { label: 'Laptop', Icon: Laptop },
  percent: { label: 'Percent', Icon: Percent },
  gift: { label: 'Gift', Icon: Gift },
  'circle-plus': { label: 'Circle with plus', Icon: CirclePlus },
} satisfies Record<string, { label: string; Icon: LucideIcon }>

export function getCategoryIcon(name: string) {
  return Object.hasOwn(categoryIcons, name)
    ? categoryIcons[name as keyof typeof categoryIcons]
    : undefined
}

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

import { categoryColors, categoryIconLabels } from '../choices'

export { categoryColors }

/** Picker options: the shared allowlist, labelled for assistive tech. */
export const categoryIconOptions = Object.entries(categoryIconLabels).map(
  ([name, label]) => ({ name, label }),
)

const categoryIcons: Record<keyof typeof categoryIconLabels, LucideIcon> = {
  tag: Tag,
  utensils: Utensils,
  'shopping-cart': ShoppingCart,
  house: House,
  bus: Bus,
  zap: Zap,
  'shopping-bag': ShoppingBag,
  heart: Heart,
  clapperboard: Clapperboard,
  repeat: Repeat,
  'trending-up': TrendingUp,
  'graduation-cap': GraduationCap,
  plane: Plane,
  'circle-ellipsis': CircleEllipsis,
  banknote: Banknote,
  laptop: Laptop,
  percent: Percent,
  gift: Gift,
  'circle-plus': CirclePlus,
}

export interface CategoryIconAppearance {
  label: string
  Icon: LucideIcon
}

export function getCategoryIcon(
  name: string,
): CategoryIconAppearance | undefined {
  return Object.hasOwn(categoryIcons, name)
    ? {
        label: categoryIconLabels[name as keyof typeof categoryIcons],
        Icon: categoryIcons[name as keyof typeof categoryIcons],
      }
    : undefined
}

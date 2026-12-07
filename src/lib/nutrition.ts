import type { Ingredient, NutritionEstimate } from '../types'
import { uid } from '../db/database'
import {
  COUNT_UNITS,
  FOODS,
  VOLUME_ML,
  WEIGHT_G,
  type FoodItem,
} from './nutrition-data'

// ------------------------------------------------------------------ text utils

const UNICODE_FRACTIONS: Record<string, number> = {
  '½': 0.5,
  '⅓': 1 / 3,
  '⅔': 2 / 3,
  '¼': 0.25,
  '¾': 0.75,
  '⅕': 0.2,
  '⅖': 0.4,
  '⅗': 0.6,
  '⅘': 0.8,
  '⅙': 1 / 6,
  '⅚': 5 / 6,
  '⅛': 0.125,
  '⅜': 0.375,
  '⅝': 0.625,
  '⅞': 0.875,
}

function expandFractions(text: string): string {
  let out = text
  for (const [glyph, value] of Object.entries(UNICODE_FRACTIONS)) {
    // "1¾" must become "1.75", not "1 0.75".
    const mixed = new RegExp(`(\\d+)\\s*${escapeRegExp(glyph)}`, 'g')
    out = out.replace(mixed, (_match: string, whole: string) => String(Number(whole) + value))
    out = out.replaceAll(glyph, ` ${value} `)
  }
  return out
}

const NOISE_WORDS = new Set([
  'fresh', 'freshly', 'large', 'medium', 'small', 'ripe', 'chopped', 'diced', 'minced',
  'sliced', 'grated', 'shredded', 'crushed', 'peeled', 'halved', 'quartered', 'cubed',
  'boneless', 'skinless', 'unsalted', 'salted', 'frozen', 'thawed', 'canned', 'cooked',
  'uncooked', 'raw', 'organic', 'extra', 'virgin', 'to', 'taste', 'as', 'needed',
  'optional', 'plus', 'more', 'for', 'serving', 'garnish', 'divided', 'about', 'roughly',
  'good', 'quality', 'cold', 'warm', 'room', 'temperature', 'finely', 'thinly', 'roughly',
  'of', 'a', 'an', 'pinch', 'dash', 'handful', 'sprig', 'sprigs',
])

/** One-word keys too generic to match in the middle of an ingredient name. */
const NUTRITION_GENERIC_KEYS = new Set([
  'oil', 'water', 'salt', 'sugar', 'flour', 'butter', 'cheese', 'milk', 'cream',
  'stock', 'broth', 'wine', 'sauce', 'juice', 'egg', 'bread', 'rice', 'pasta',
  'chocolate', 'pepper',
])

export function normalizeName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s%.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function stripNoise(text: string): string {
  return normalizeName(text)
    .split(' ')
    .filter((w) => w && !NOISE_WORDS.has(w))
    .join(' ')
}

// ------------------------------------------------------------------ food index

interface IndexEntry {
  key: string
  food: FoodItem
}

let INDEX: IndexEntry[] | null = null

function ensureIndex(): IndexEntry[] {
  if (INDEX) return INDEX
  const entries: IndexEntry[] = []
  for (const food of FOODS) {
    entries.push({ key: normalizeName(food.name), food })
    if (food.aliases) {
      for (const alias of food.aliases) entries.push({ key: normalizeName(alias), food })
    }
  }
  // Longest keys first so "cream cheese" beats "cheese".
  entries.sort((a, b) => b.key.length - a.key.length)
  INDEX = entries
  return entries
}

export function findFood(name: string): FoodItem | null {
  const cleaned = stripNoise(name)
  if (!cleaned) return null
  const entries = ensureIndex()
  for (const entry of entries) {
    if (cleaned === entry.key) return entry.food
  }
  // try singular exact before the contains pass: otherwise "chicken breasts"
  // matches the shorter "chicken" entry first and treats four breasts as four
  // whole birds.
  const singular = cleaned.replace(/ies$/, 'y').replace(/(es|s)$/, '')
  if (singular !== cleaned) {
    for (const entry of entries) {
      if (singular === entry.key) return entry.food
    }
  }
  const tokenSingular = cleaned
    .split(/\s+/)
    .map((word) => {
      if (word.length <= 3) return word
      return word.replace(/ies$/, 'y').replace(/(es|s)$/, '')
    })
    .join(' ')

  const phrases = [...new Set([cleaned, singular, tokenSingular].filter(Boolean))]
  const generic = new Set(NUTRITION_GENERIC_KEYS)
  const matches: Array<{
    food: FoodItem
    length: number
    position: number
    atStart: boolean
    generic: boolean
  }> = []

  for (const entry of entries) {
    const isGeneric = generic.has(entry.key)
    const re = new RegExp(`(?<!\\S)${escapeRegExp(entry.key)}(?!\\S)`)

    for (const phrase of phrases) {
      const position = phrase.search(re)
      if (position === -1) continue
      const atStart = position === 0
      const atEnd = position + entry.key.length >= phrase.length
      const before = phrase.slice(0, position)

      // Generic words such as "oil" only count at the start or as the head
      // noun, and not after a preposition ("anchovies in oil").
      if (isGeneric) {
        const afterPreposition = /\b(?:in|with|of|for|on|into|from)\s*$/i.test(before)
        if (!atStart && (!atEnd || afterPreposition)) continue
      }

      matches.push({
        food: entry.food,
        length: entry.key.length,
        position,
        atStart,
        generic: isGeneric,
      })
    }
  }

  if (matches.length === 0) return null

  matches.sort((a, b) => {
    if (a.generic !== b.generic) return a.generic ? 1 : -1
    if (a.length !== b.length) return b.length - a.length
    if (a.atStart !== b.atStart) return a.atStart ? -1 : 1
    // "chicken sausages": both keys are one word; the head noun is last.
    return b.position - a.position
  })

  return matches[0].food
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ------------------------------------------------------------------ parsing

export interface ParsedIngredient {
  quantity?: number
  unit?: string
  name: string
  /** grams declared in parentheses, e.g. "2 (14.5 oz) cans" */
  declaredGrams?: number
  /** the declared weight is per item, not the total */
  declaredPerUnit?: boolean
  /** number of cans/packages described by the size in parentheses */
  packageCount?: number
}

const UNIT_ALIASES: Record<string, string> = {
  t: 'tsp',
  tsps: 'tsp',
  tbs: 'tbsp',
  tbsps: 'tbsp',
  'fl.': 'fl oz',
  c: 'cup',
  gr: 'g',
  grs: 'g',
  ml: 'ml',
  ltr: 'l',
}

export function parseIngredient(raw: string): ParsedIngredient {
  const text = expandFractions(raw.replace(/\u00a0/g, ' '))
    .replace(
      /(\d+)\s*-\s*(\d+)\s*\/\s*(\d+)/g,
      (_match: string, whole: string, numerator: string, denominator: string) =>
        String(Number(whole) + Number(numerator) / Math.max(1, Number(denominator))),
    )
    .replace(
      /(\d)\s*-\s*(oz|ounce|ounces|g|gram|grams|kg|lb|pounds?|ml|l|tsp|teaspoons?|tbsp|tablespoons?|cups?)\b/gi,
      '$1 $2',
    )
    .trim()
  let working = text
  let declaredGrams: number | undefined
  let declaredPerUnit = false
  let packageCount: number | undefined

  // capture a size hint like "(14.5 oz)" or "(400 g)"
  const parenMatch = working.match(/\(([^)]*)\)/)
  if (parenMatch) {
    declaredPerUnit = /^\s*\d+\s*\(/.test(working)
    const inner = parenMatch[1].replace(
      /(\d+)\s*\/\s*(\d+)/g,
      (_match: string, numerator: string, denominator: string) =>
        String(Number(numerator) / Math.max(1, Number(denominator))),
    )
    const size = inner.match(/(\d*\.?\d+)\s*(oz|ounce|ounces|g|gram|grams|kg|lb|pound|pounds|ml|l)\b/i)
    if (size) {
      const q = parseFloat(size[1])
      const u = size[2].toLowerCase()
      if (WEIGHT_G[u]) declaredGrams = q * WEIGHT_G[u]
      else if (VOLUME_ML[u]) declaredGrams = q * VOLUME_ML[u]
    }
    const count = inner.match(/(\d+)\s*(cans?|jars?|packages?|pkg|slices?)/i)
    if (count) packageCount = parseInt(count[1], 10)
    working = working.replace(parenMatch[0], ' ').trim()
  }

  // leading quantity: "1 1/2", "1/2", "2-3", "1.5", "3"
  let quantity: number | undefined
  const qtyMatch = working.match(
    /^(\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d*\.?\d+)(\s*[-–]\s*(\d*\.?\d+))?/,
  )
  if (qtyMatch) {
    const parseQty = (s: string): number => {
      const t = s.trim()
      if (/^\d+\s+\d+\s*\/\s*\d+$/.test(t)) {
        const [whole, frac] = t.split(/\s+/)
        const [n, d] = frac.split('/').map(Number)
        return Number(whole) + n / d
      }
      if (/^\d+\s*\/\s*\d+$/.test(t)) {
        const [n, d] = t.split('/').map(Number)
        return n / d
      }
      return parseFloat(t)
    }
    const first = parseQty(qtyMatch[1])
    const second = qtyMatch[3] ? parseFloat(qtyMatch[3]) : undefined
    quantity = second !== undefined ? (first + second) / 2 : first
    working = working.slice(qtyMatch[0].length).trim()

    const toRange = working.match(/^to\s+(\d*\.?\d+)\s*(.*)$/i)
    if (toRange) {
      quantity = (quantity + parseFloat(toRange[1])) / 2
      working = toRange[2].trim()
    }
  }

  // unit
  let unit: string | undefined

  // "1 litre/quart oil": two equivalent units without a number. Keep the
  // first when both are real units.
  const unitPair = working.match(/^([a-zA-Z.]+)\s*\/\s*([a-zA-Z.]+)(?:\s+|$)/)
  if (unitPair) {
    const first = (UNIT_ALIASES[unitPair[1].toLowerCase().replace(/\.$/, '')] ?? unitPair[1].toLowerCase().replace(/\.$/, ''))
    const second = (UNIT_ALIASES[unitPair[2].toLowerCase().replace(/\.$/, '')] ?? unitPair[2].toLowerCase().replace(/\.$/, ''))
    const isUnit = (value: string) => Boolean(VOLUME_ML[value] || WEIGHT_G[value] || COUNT_UNITS.has(value))
    if (isUnit(first) && isUnit(second)) {
      working = `${unitPair[1]} ${working.slice(unitPair[0].length).trimStart()}`
    }
  }

  // "400g/14oz", "250ml/1 cup": keep the first unit and discard the
  // parenthetical equivalent.
  const slashUnit = working.match(/^([a-zA-Z.]+)\s*\/\s*\d*\.?\d+\s*[a-zA-Z]+(?:\s+|$)/)
  if (slashUnit) {
    const candidate = slashUnit[1].toLowerCase().replace(/\.$/, '')
    const normalized = UNIT_ALIASES[candidate] ?? candidate
    if (VOLUME_ML[normalized] || WEIGHT_G[normalized] || COUNT_UNITS.has(normalized)) {
      working = `${slashUnit[1]} ${working.slice(slashUnit[0].length).trimStart()}`
    }
  }

  const words = working.split(/\s+/)
  for (let take = 2; take >= 1; take--) {
    const candidate = words.slice(0, take).join(' ').toLowerCase().replace(/\.$/, '')
    const normalized = UNIT_ALIASES[candidate] ?? candidate
    if (VOLUME_ML[normalized] || WEIGHT_G[normalized] || COUNT_UNITS.has(normalized)) {
      unit = normalized
      working = words.slice(take).join(' ').trim()
      break
    }
  }

  // "3 large eggs" -> quantity without unit
  if (!unit && quantity === undefined && /^\d/.test(working)) {
    const again = working.match(/^(\d*\.?\d+)\s+(.*)$/)
    if (again) {
      quantity = parseFloat(again[1])
      working = again[2]
    }
  }

  return {
    quantity,
    unit,
    name: working.replace(/\s+/g, ' ').replace(/^[,;-]\s*/, '').trim() || raw.trim(),
    declaredGrams,
    declaredPerUnit,
    packageCount,
  }
}

export function ingredientFromRaw(raw: string, section?: string): Ingredient {
  const parsed = parseIngredient(raw)
  return {
    id: uid('ing_'),
    raw: raw.trim(),
    name: parsed.name,
    quantity: parsed.quantity,
    unit: parsed.unit,
    section,
  }
}

// ------------------------------------------------------------------ grams

function gramsFor(food: FoodItem, quantity: number, unit?: string, parsed?: ParsedIngredient): number {
  // Package with a declared size, e.g. "2 (14.5 oz) cans"
  if (parsed?.declaredGrams) {
    const declared = parsed.declaredGrams

    if (
      unit &&
      (unit === 'can' || unit === 'cans' || unit === 'jar' || unit === 'jars' || unit === 'package' || unit === 'packages' || unit === 'pkg')
    ) {
      return quantity * declared
    }

    // "2 (8-oz.) blocks" / "7 (31g) chiles": the stated weight is per item.
    let total = declared
    if (parsed.declaredPerUnit && (!unit || COUNT_UNITS.has(unit))) {
      total = quantity * declared
    }

    // "1 (10- to 12-pound) turkey": the bird weight includes bone and skin.
    if ((food.name === 'turkey' || food.name === 'chicken') && total > 2000) {
      return total * 0.55
    }
    return total
  }

  if (unit && WEIGHT_G[unit]) return quantity * WEIGHT_G[unit]

  if (unit && VOLUME_ML[unit]) {
    const ml = quantity * VOLUME_ML[unit]
    if (food.cup) return (ml / VOLUME_ML.cup) * food.cup
    return ml * (food.liquid ? 1 : 0.85)
  }

  if (unit && COUNT_UNITS.has(unit)) {
    if ((unit === 'can' || unit === 'cans') && food.can) return quantity * food.can
    if (food.piece && (unit === 'piece' || unit === 'pieces' || unit === 'whole' || unit === 'slice' || unit === 'slices' || unit === 'clove' || unit === 'cloves' || unit === 'stick' || unit === 'sticks')) {
      return quantity * food.piece
    }
    if (food.piece) return quantity * food.piece
    return quantity * 100
  }

  // no unit: assume "pieces" of this food, else 100 g
  if (food.piece) return quantity * food.piece
  return quantity * 100
}

// ------------------------------------------------------------------ estimate

const FRYING_OIL_ABSORPTION = 0.1

export function nutritionForIngredient(ingredient: Ingredient): { food: FoodItem; grams: number; fried: boolean } | null {
  const food = findFood(ingredient.name || ingredient.raw)
  if (!food) return null
  const parsed = parseIngredient(ingredient.raw)
  const quantity = ingredient.quantity ?? parsed.quantity
  const unit = ingredient.unit ?? parsed.unit
  const isOil = food.name.toLowerCase().includes('oil')
  const isFrying = /\b(?:for\s+(?:deep[- ]?)?frying|deep[- ]?fry(?:ing)?)\b/i.test(ingredient.raw)

  let grams: number
  if (quantity === undefined) {
    // "oil for frying" with no amount is a shallow pan or a splash, not 15 g.
    if (isOil && isFrying) grams = 50
    else if (food.groups?.includes('seasoning')) grams = 1
    else if (food.piece) grams = food.piece
    else grams = 15
  } else {
    grams = gramsFor(food, quantity, unit, parsed)
  }

  // Most of a deep-frying vat is discarded; count a conservative share of a
  // large "for frying" quantity, or of an obvious vat-sized amount.
  const originalGrams = grams
  const fried = isOil && (isFrying || originalGrams > 500)

  if (fried && grams > 100) {
    grams *= FRYING_OIL_ABSORPTION
  }

  if (!Number.isFinite(grams) || grams <= 0) return null
  return { food, grams, fried }
}

export function healthRating(score: number): NutritionEstimate['rating'] {
  if (score >= 80) return 'excellent'
  if (score >= 60) return 'good'
  if (score >= 45) return 'fair'
  if (score >= 30) return 'indulgent'
  return 'unhealthy'
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

function scoreNutrition(
  per: { cal: number; protein: number; carbs: number; fat: number; fiber: number; sugar: number; sodium: number },
  groupsWeight: Record<string, number>,
): number {
  if (per.cal <= 0) return 50
  const per1000 = (v: number) => (v / per.cal) * 1000

  let score = 50

  // positive
  score += clamp(per1000(per.fiber) / 14, 0, 1) * 18 // fiber density
  score += clamp(per1000(per.protein) / 50, 0, 1) * 14 // protein density

  const totalGroups = Object.values(groupsWeight).reduce((a, b) => a + b, 0) || 1
  const goodShare =
    (['veg', 'fruit', 'legume', 'wholegrain', 'nut'] as const).reduce(
      (a, g) => a + (groupsWeight[g] ?? 0),
      0,
    ) / totalGroups
  const badShare =
    (['added-sugar', 'refined', 'processed', 'rich-fat'] as const).reduce(
      (a, g) => a + (groupsWeight[g] ?? 0),
      0,
    ) / totalGroups
  score += goodShare * 16
  score -= badShare * 10

  // negative
  score -= clamp((per1000(per.sugar) - 25) / 50, 0, 1) * 16
  score -= clamp((per1000(per.sodium) - 700) / 1300, 0, 1) * 16
  score -= clamp((per1000(per.fat) - 35) / 40, 0, 1) * 10
  // very calorie-dense single servings
  score -= clamp((per.cal - 700) / 700, 0, 1) * 6

  return Math.round(clamp(score, 0, 100))
}

/**
 * Estimates calories/macros for the whole recipe as entered, plus a 0-100
 * health score. Missing ingredients are reported so the UI can nudge the user.
 */
export function estimateNutrition(
  ingredients: Ingredient[],
  servings?: number,
  title = '',
): NutritionEstimate {
  let cal = 0
  let protein = 0
  let carbs = 0
  let fat = 0
  let fiber = 0
  let sugar = 0
  let sodium = 0
  let matched = 0
  let fried = false
  const groupsWeight: Record<string, number> = {}

  for (const ingredient of ingredients) {
    if (/\b(?:french fries|frozen fries|frozen french fries)\b/i.test(ingredient.raw)) fried = true

    const result = nutritionForIngredient(ingredient)
    if (!result) continue
    const { food, grams } = result
    matched++
    const k = grams / 100

    if (result.fried) fried = true


    cal += food.kcal * k
    protein += food.protein * k
    carbs += food.carbs * k
    fat += food.fat * k
    fiber += food.fiber * k
    sugar += food.sugar * k
    sodium += food.sodium * k
    if (food.groups) {
      for (const g of food.groups) groupsWeight[g] = (groupsWeight[g] ?? 0) + grams
    }
  }


  if (title && /\b(?:fried|deep[- ]?fried)\b/i.test(title) && !/\b(?:stir[- ]?fried?|pan[- ]?fried?)\b/i.test(title)) {
    fried = true
  }

  const perServings = servings && servings > 0 ? servings : 1
  const per = {
    cal: cal / perServings,
    protein: protein / perServings,
    carbs: carbs / perServings,
    fat: fat / perServings,
    fiber: fiber / perServings,
    sugar: sugar / perServings,
    sodium: sodium / perServings,
  }

  const rawScore = matched > 0 ? scoreNutrition(per, groupsWeight) : 50
  const total = ingredients.length
  let score = rawScore

  // A score built from a small part of the ingredient list should not look as
  // certain as one built from all of it.
  if (matched > 0 && total > 0) {
    const confidence = 0.5 + 0.5 * Math.min(1, matched / total)
    score = Math.round(Math.max(0, Math.min(100, 50 + (rawScore - 50) * confidence)))
  }

  // Deep-fried food gets an explicit penalty; nutrient density alone can
  // otherwise make fries or fried chicken look better than they are.
  if (fried) score = Math.max(0, score - 12)

  return {
    calories: Math.round(cal),
    protein: Math.round(protein * 10) / 10,
    carbs: Math.round(carbs * 10) / 10,
    fat: Math.round(fat * 10) / 10,
    fiber: Math.round(fiber * 10) / 10,
    sugar: Math.round(sugar * 10) / 10,
    sodium: Math.round(sodium),
    matched,
    total: ingredients.length,
    score,
    rating: healthRating(score),
    computedAt: Date.now(),
  }
}

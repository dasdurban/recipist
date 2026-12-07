import type { Recipe } from '../types'

/**
 * Words that make an ingredient non-vegetarian.
 *
 * Matched on whole words, so "beefsteak tomato" and "hamburger bun" do not
 * count as meat, and plurals and common compound names are listed explicitly.
 * Dairy and eggs are vegetarian, so they are deliberately absent.
 */
const NON_VEGETARIAN =
  /\b(beef|chicken|turkey|pork|bacon|ham|hams|sausage|sausages|chorizo|prosciutto|pancetta|salami|pepperoni|meat|meats|steak|steaks|lamb|veal|duck|rabbit|venison|liver|livers|pate|pâté|anchovy|anchovies|fish|salmon|tuna|cod|haddock|halibut|tilapia|mackerel|sardine|sardines|shrimp|prawn|prawns|crab|lobster|clam|clams|mussel|mussels|oyster|oysters|scallop|scallops|squid|octopus|caviar|gelatin|gelatine|lard|suet|tallow|bone|bones|broth|stock|bouillon|worcestershire|fish sauce|oyster sauce|caesar dressing)\b/i

/** Every ingredient name and raw line, joined for one pass of the matcher. */
function ingredientText(recipe: Recipe): string {
  return recipe.ingredients
    .map((ingredient) => `${ingredient.name ?? ''} ${ingredient.raw ?? ''}`)
    .join(' ')
    .toLowerCase()
}

/**
 * True when no ingredient is meat, fish, seafood or a meat-derived product.
 *
 * The app has no vegetarian field, so the view is derived from the ingredient
 * list. It is intentionally conservative: when an ingredient is ambiguous the
 * recipe is left out rather than shown as vegetarian.
 */
export function isVegetarianRecipe(recipe: Recipe): boolean {
  if (!recipe.ingredients.length) return false
  return !NON_VEGETARIAN.test(ingredientText(recipe))
}

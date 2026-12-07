import type { Table } from 'dexie'
import type { BackupFile } from '../types'
import { DEFAULT_SETTINGS, db } from '../db/database'

/** True when running inside the Tauri shell rather than a browser. */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/**
 * Fills an empty database from the seed shipped inside the app.
 *
 * This is how a Store build, an Apple build, a Linux package or a future mobile
 * build starts with the same content: the seed is plain JSON bundled with the
 * app, so every platform reads it the same way. Copying IndexedDB files only
 * ever worked on Chromium (WebView2); WKWebView and Android's WebView store
 * them differently and would ignore the copy.
 *
 * The JSON is read through the Tauri file-system plugin from the resource
 * directory. Both `fetch()` and dynamic `import()` fail on the macOS webview:
 * `fetch()` is refused on the `tauri://` scheme, and WKWebView can silently
 * fail to load ES modules from a custom protocol. Reading the file natively
 * works on macOS, Windows and Linux.
 *
 * It is deliberately a no-op once there is any content. Seeding only decides
 * what a *fresh* install starts with; it must never overwrite what a person has
 * since added, and it must not resurrect recipes they deleted.
 *
 * Returns true when the seed was applied.
 */
export async function seedFromBundledBackup(): Promise<boolean> {
  // One-time per database. A build that only shipped the starter categories
  // left installs with content, and those would never see the library if we
  // required an empty database. The marker also means a recipe deleted after
  // the merge does not come back on the next launch.
  const current = await db.settings.get('settings')
  if (current?.librarySeededAt) return false

  let seed: Partial<BackupFile>
  try {
    if (isTauri()) {
      const { BaseDirectory, readTextFile } = await import('@tauri-apps/plugin-fs')
      const raw = await readTextFile('preseed.json', { baseDir: BaseDirectory.Resource })
      seed = JSON.parse(raw) as Partial<BackupFile>
    } else {
      // Browser / PWA dev builds: fall back to a public asset if one exists.
      const response = await fetch(`${import.meta.env.BASE_URL}preseed.json`, { cache: 'no-store' })
      if (!response.ok) return false
      seed = (await response.json()) as Partial<BackupFile>
    }
  } catch (error) {
    // No seed shipped, or it could not be read. A fresh install then falls back
    // to the starter categories and sample recipe.
    console.error('[seed] could not load bundled seed:', error)
    return false
  }

  if (!seed || !Array.isArray(seed.categories) || !Array.isArray(seed.recipes)) return false

  // Only rows that are not there yet, so an upgrade never overwrites a recipe
  // the person has since edited and never duplicates one they already have.
  const [
    categories,
    recipes,
    shoppingLists,
    events,
    eventRecipes,
    eventShoppingItems,
    eventIngredientChecks,
    eventTodos,
    recipeOrders,
    mealPlans,
    mealPlanEntries,
    mealPlanShoppingItems,
    mealPlanIngredientChecks,
    mealPlanTodos,
    mealPlanTemplates,
    mealPlanTemplateEntries,
    mealPlanTemplateTodos,
  ] = await Promise.all([
    missingRows(db.categories, seed.categories),
    missingRows(db.recipes, seed.recipes),
    missingRows(db.shoppingLists, seed.shoppingLists),
    missingRows(db.events, seed.events),
    missingRows(db.eventRecipes, seed.eventRecipes),
    missingRows(db.eventShoppingItems, seed.eventShoppingItems),
    missingRows(db.eventIngredientChecks, seed.eventIngredientChecks),
    missingRows(db.eventTodos, seed.eventTodos),
    missingRows(db.recipeOrders, seed.recipeOrders),
    missingRows(db.mealPlans, seed.mealPlans),
    missingRows(db.mealPlanEntries, seed.mealPlanEntries),
    missingRows(db.mealPlanShoppingItems, seed.mealPlanShoppingItems),
    missingRows(db.mealPlanIngredientChecks, seed.mealPlanIngredientChecks),
    missingRows(db.mealPlanTodos, seed.mealPlanTodos),
    missingRows(db.mealPlanTemplates, seed.mealPlanTemplates),
    missingRows(db.mealPlanTemplateEntries, seed.mealPlanTemplateEntries),
    missingRows(db.mealPlanTemplateTodos, seed.mealPlanTemplateTodos),
  ])

  await db.transaction(
    'rw',
    [
      db.categories,
      db.recipes,
      db.shoppingLists,
      db.settings,
      db.events,
      db.eventRecipes,
      db.eventShoppingItems,
      db.eventIngredientChecks,
      db.eventTodos,
      db.recipeOrders,
      db.mealPlans,
      db.mealPlanEntries,
      db.mealPlanShoppingItems,
      db.mealPlanIngredientChecks,
      db.mealPlanTodos,
      db.mealPlanTemplates,
      db.mealPlanTemplateEntries,
      db.mealPlanTemplateTodos,
    ],
    async () => {
      if (categories.length) await db.categories.bulkPut(categories)
      if (recipes.length) await db.recipes.bulkPut(recipes)
      if (shoppingLists.length) await db.shoppingLists.bulkPut(shoppingLists)
      if (events.length) await db.events.bulkPut(events)
      if (eventRecipes.length) await db.eventRecipes.bulkPut(eventRecipes)
      if (eventShoppingItems.length) await db.eventShoppingItems.bulkPut(eventShoppingItems)
      if (eventIngredientChecks.length) {
        await db.eventIngredientChecks.bulkPut(eventIngredientChecks)
      }
      if (eventTodos.length) await db.eventTodos.bulkPut(eventTodos)
      if (recipeOrders.length) await db.recipeOrders.bulkPut(recipeOrders)
      if (mealPlans.length) await db.mealPlans.bulkPut(mealPlans)
      if (mealPlanEntries.length) await db.mealPlanEntries.bulkPut(mealPlanEntries)
      if (mealPlanShoppingItems.length) {
        await db.mealPlanShoppingItems.bulkPut(mealPlanShoppingItems)
      }
      if (mealPlanIngredientChecks.length) {
        await db.mealPlanIngredientChecks.bulkPut(mealPlanIngredientChecks)
      }
      if (mealPlanTodos.length) await db.mealPlanTodos.bulkPut(mealPlanTodos)
      if (mealPlanTemplates.length) await db.mealPlanTemplates.bulkPut(mealPlanTemplates)
      if (mealPlanTemplateEntries.length) {
        await db.mealPlanTemplateEntries.bulkPut(mealPlanTemplateEntries)
      }
      if (mealPlanTemplateTodos.length) {
        await db.mealPlanTemplateTodos.bulkPut(mealPlanTemplateTodos)
      }

      // Keep the person's settings; the seed only supplies the library. Mark
      // the merge even when every row already existed, so it runs once.
      const latest = await db.settings.get('settings')
      await db.settings.put({
        ...DEFAULT_SETTINGS,
        ...latest,
        id: 'settings',
        librarySeededAt: Date.now(),
      })
    },
  )

  return true
}

/** Rows from the seed whose primary key is not in the table yet. */
async function missingRows<T extends { id: string }>(
  table: Table<T, string>,
  rows: T[] | undefined,
): Promise<T[]> {
  if (!rows?.length) return []
  const keys = new Set(await table.toCollection().primaryKeys())
  return rows.filter((row) => !keys.has(row.id))
}

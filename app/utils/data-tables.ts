import type { DatabaseSummaryDTO } from '~~/shared/types'

/** Group only the granted tables. The first visible sibling represents a hidden or deleted root. */
export function groupDataTables(tables: DatabaseSummaryDTO[]) {
  const stores = new Map<string, DatabaseSummaryDTO[]>()
  for (const table of tables) {
    const key = table.storeId ?? table.id
    const siblings = stores.get(key) ?? []
    if (table.id === key) siblings.unshift(table)
    else siblings.push(table)
    stores.set(key, siblings)
  }
  return Array.from(stores.values(), siblings => ({
    ...siblings[0]!,
    tables: siblings,
    itemCount: siblings.reduce((total, table) => total + table.itemCount, 0),
  }))
}

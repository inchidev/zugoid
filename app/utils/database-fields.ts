import { DatabaseFieldTypes, DatabaseOptionColors, DatabaseViewLayouts, filterOperatorsFor, isTextLikeFieldType, type DatabaseFieldType, type DatabaseOptionColor, type DatabaseScalarValue, type DatabaseValue, type DatabaseViewFilterOperator, type DatabaseViewLayout } from '~~/shared/database'
import { coverGradientCss, type ItemAttachmentDTO } from '~~/shared/data-items'
import type { DatabaseFieldDTO, DatabaseItemDTO } from '~~/shared/types'

/** How a field type shows in menus and column headers. */
export function fieldTypeLabel(type: DatabaseFieldType): string {
  switch (type) {
    case 'boolean': return 'Checkbox'
    case 'multi_select': return 'Multi-select'
    case 'url': return 'URL'
    case 'email': return 'Email'
    case 'phone': return 'Phone'
    case 'person': return 'Person'
    case 'relation': return 'Relation'
    case 'media': return 'Files & Media'
    default: return type.charAt(0).toUpperCase() + type.slice(1)
  }
}

export function fieldIcon(type: DatabaseFieldType): string {
  switch (type) {
    case 'number': return 'i-ph-hash'
    case 'boolean': return 'i-ph-check-square'
    case 'date': return 'i-ph-calendar-blank'
    case 'select': return 'i-ph-caret-circle-down'
    case 'multi_select': return 'i-ph-list-checks'
    case 'url': return 'i-ph-link-simple'
    case 'email': return 'i-ph-at'
    case 'phone': return 'i-ph-phone'
    case 'person': return 'i-ph-user'
    case 'relation': return 'i-ph-arrows-left-right'
    case 'media': return 'i-ph-image'
    default: return 'i-ph-text-t'
  }
}

/** A short line for the type picker. */
export function fieldTypeHint(type: DatabaseFieldType): string {
  switch (type) {
    case 'text': return 'A line or a paragraph'
    case 'number': return 'Amounts, counts, scores'
    case 'boolean': return 'Done or not'
    case 'date': return 'One day'
    case 'select': return 'One option from a list'
    case 'multi_select': return 'Any number of options'
    case 'url': return 'A web address'
    case 'email': return 'An email address'
    case 'phone': return 'A phone number'
    case 'person': return 'Members of this Server'
    case 'relation': return 'Records of a database'
    case 'media': return 'Images and files'
  }
}

export const OPTION_COLOR_CLASSES: Record<DatabaseOptionColor, string> = {
  neutral: 'bg-elevated text-highlighted border-default',
  red: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  orange: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30',
  amber: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
  green: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  teal: 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30',
  blue: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  indigo: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
  purple: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30',
  pink: 'bg-pink-500/15 text-pink-700 dark:text-pink-300 border-pink-500/30',
}

export const OPTION_COLOR_DOTS: Record<DatabaseOptionColor, string> = {
  neutral: 'bg-zinc-400',
  red: 'bg-rose-500',
  orange: 'bg-orange-500',
  amber: 'bg-amber-500',
  green: 'bg-emerald-500',
  teal: 'bg-teal-500',
  blue: 'bg-sky-500',
  indigo: 'bg-indigo-500',
  purple: 'bg-violet-500',
  pink: 'bg-pink-500',
}

const AUTO_PALETTE: DatabaseOptionColor[] = ['blue', 'green', 'amber', 'purple', 'pink', 'teal', 'orange', 'indigo', 'red']

export function optionColorFor(field: Pick<DatabaseFieldDTO, 'options' | 'optionColors'>, option: string): DatabaseOptionColor {
  const explicit = field.optionColors?.[option]
  if (explicit && (DatabaseOptionColors as readonly string[]).includes(explicit)) return explicit
  const index = field.options.indexOf(option)
  return index >= 0 ? AUTO_PALETTE[index % AUTO_PALETTE.length]! : 'neutral'
}

export function optionBadgeClass(field: Pick<DatabaseFieldDTO, 'options' | 'optionColors'>, option: string): string {
  return OPTION_COLOR_CLASSES[optionColorFor(field, option)]
}

/** Resolves a visual cover preview for a Gallery or Board card: media field image, page cover image, or gradient. */
export function cardCoverFor(
  item: DatabaseItemDTO,
  fields: DatabaseFieldDTO[],
  attachments: Record<string, ItemAttachmentDTO>,
  mode = 'auto',
): { kind: 'image'; src: string } | { kind: 'gradient'; css: string } | null {
  if (mode === 'none') return null
  const firstImageFromField = (fieldId: string): string | null => {
    const val = item.values[fieldId]
    if (!Array.isArray(val)) return null
    for (const id of val) {
      const att = attachments[id]
      if (att && att.contentType.startsWith('image/')) return att.thumbUrl ?? att.url
    }
    return null
  }
  if (mode !== 'page_cover' && mode !== 'auto') {
    const src = firstImageFromField(mode)
    return src ? { kind: 'image', src } : null
  }
  if (mode === 'auto') {
    for (const field of fields) {
      if (field.type !== 'media') continue
      const src = firstImageFromField(field.id)
      if (src) return { kind: 'image', src }
    }
  }
  if (item.cover) {
    const gradient = coverGradientCss(item.cover)
    if (gradient) return { kind: 'gradient', css: gradient }
    return { kind: 'image', src: item.cover }
  }
  return null
}

export const fieldTypeChoices = DatabaseFieldTypes.map(type => ({ value: type, label: fieldTypeLabel(type), icon: fieldIcon(type), hint: fieldTypeHint(type) }))

export function viewLabel(layout: DatabaseViewLayout): string {
  return layout.charAt(0).toUpperCase() + layout.slice(1)
}

export function viewIcon(layout: DatabaseViewLayout): string {
  switch (layout) {
    case 'board': return 'i-ph-kanban'
    case 'calendar': return 'i-ph-calendar-blank'
    case 'list': return 'i-ph-list-bullets'
    case 'gallery': return 'i-ph-squares-four'
    default: return 'i-ph-table'
  }
}

export const viewLayoutChoices = DatabaseViewLayouts.map(layout => ({ value: layout, label: viewLabel(layout), icon: viewIcon(layout) }))

/** The HTML input type that edits a scalar field inline. */
export function fieldInputType(type: DatabaseFieldType): string {
  if (type === 'number') return 'number'
  if (type === 'date') return 'date'
  if (type === 'url') return 'url'
  if (type === 'email') return 'email'
  if (type === 'phone') return 'tel'
  return 'text'
}

/** A plain-text rendering with no lookups: list values show their raw entries. */
export function displayValue(value: DatabaseValue | undefined): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) return value.join(', ')
  return String(value)
}

/** A web address without its scheme, for a chip. */
export function shortUrl(value: string): string {
  try {
    const url = new URL(value)
    return `${url.host}${url.pathname === '/' ? '' : url.pathname}`.replace(/^www\./u, '')
  }
  catch {
    return value
  }
}

export type EditableViewFilter = { fieldId: string; operator: DatabaseViewFilterOperator; value: string }

export function filterFieldFor(fields: DatabaseFieldDTO[], filter: Pick<EditableViewFilter, 'fieldId'>): DatabaseFieldDTO | null {
  return fields.find(field => field.id === filter.fieldId) ?? null
}

export function filterOperatorOptionsFor(fields: DatabaseFieldDTO[], filter: EditableViewFilter) {
  const type = filter.fieldId === 'title' ? 'text' : filterFieldFor(fields, filter)?.type ?? null
  return filterOperatorsFor(type).map(operator => ({ label: operator.replaceAll('_', ' '), value: operator }))
}

export function filterNeedsValue(filter: Pick<EditableViewFilter, 'operator'>): boolean {
  return filter.operator !== 'is_empty' && filter.operator !== 'is_not_empty'
}

/** Whether the value is picked from the field's options rather than typed. */
export function filterUsesChoice(fields: DatabaseFieldDTO[], filter: EditableViewFilter): boolean {
  const type = filterFieldFor(fields, filter)?.type
  return filterNeedsValue(filter) && (type === 'multi_select' || (type === 'select' && filter.operator !== 'contains'))
}

export function filterUsesPerson(fields: DatabaseFieldDTO[], filter: EditableViewFilter): boolean {
  return filterNeedsValue(filter) && filterFieldFor(fields, filter)?.type === 'person'
}

/** Keeps a filter row consistent after its field or condition changes. */
export function normalizeEditableFilter(fields: DatabaseFieldDTO[], filter: EditableViewFilter): void {
  const allowed = filterOperatorOptionsFor(fields, filter)
  if (!allowed.some(option => option.value === filter.operator)) filter.operator = allowed[0]?.value ?? 'is_not_empty'
  const field = filterFieldFor(fields, filter)
  if (field?.type === 'boolean' && !['true', 'false'].includes(filter.value)) filter.value = ''
  if (filterUsesChoice(fields, filter) && !field?.options.includes(filter.value)) filter.value = ''
  if (!filterNeedsValue(filter)) filter.value = ''
}

export function filterValueFor(fields: DatabaseFieldDTO[], filter: EditableViewFilter): DatabaseScalarValue {
  const field = filterFieldFor(fields, filter)
  if (field?.type === 'number') return Number(filter.value)
  if (field?.type === 'boolean') return filter.value === 'true'
  return filter.value
}

export function filterComplete(fields: DatabaseFieldDTO[], filter: EditableViewFilter): boolean {
  return Boolean(filter.fieldId) && (!filterNeedsValue(filter) || filter.value !== '')
}

export { isTextLikeFieldType }

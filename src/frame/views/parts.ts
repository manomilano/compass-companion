// The pieces every tab is built from. Each returns a view tree; none of them touches the page.
// Status is always written out in words: colour alone never carries it.
import type { Failure } from '../../shared/types.ts'
import type { App } from '../app.ts'
import { failureTitle, relativeLong, timeLeft, type Tone } from '../format.ts'
import { h, type Child, type VNode } from '../vnode.ts'

type Kids = Child | number | null | undefined | false | Kids[]

export function badge(tone: Tone, label: string): VNode {
  return h('span', { class: `badge badge-${tone}` }, label)
}

/** A section heading. */
export function sectionLabel(text: string): VNode {
  return h('h2', { class: 'label' }, text)
}

export function muted(...children: Kids[]): VNode {
  return h('p', { class: 'muted' }, ...children)
}

export function callout(tone: 'warning' | 'danger' | 'success', title: string | null, ...children: Kids[]): VNode {
  return h('div', { class: `callout callout-${tone}`, role: tone === 'danger' ? 'alert' : 'note', 'aria-label': title ?? undefined }, title ? h('p', { class: 'callout-title' }, title) : null, ...children)
}

export function code(text: string): VNode {
  return h('pre', { class: 'command' }, h('code', null, text))
}

export interface ButtonOptions {
  kind?: 'primary' | 'plain' | 'ghost' | 'danger'
  small?: boolean
  /** As wide as the form it ends: the one action of a set of fields. */
  block?: boolean
  disabled?: boolean
  title?: string
  /** The name read out when the words on the button are not enough to tell it from its twins. */
  label?: string
  onPress: () => unknown
}

export function button(label: string, options: ButtonOptions): VNode {
  return h(
    'button',
    {
      type: 'button',
      class: `btn btn-${options.kind ?? 'plain'}${options.small ? ' btn-small' : ''}${options.block ? ' btn-block' : ''}`,
      disabled: options.disabled === true,
      title: options.title,
      'aria-label': options.label,
      onclick: () => void options.onPress()
    },
    label
  )
}

export function actions(...children: Kids[]): VNode {
  return h('div', { class: 'actions' }, ...children)
}

export function busy(label: string): VNode {
  return h('p', { class: 'busy', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), label)
}

export function skeleton(label: string, lines = 4): VNode {
  return h('div', { class: 'skeleton', role: 'status', 'aria-label': label }, Array.from({ length: lines }, () => h('span', { class: 'skeleton-line' })))
}

/** A moment as words. The exact time is its tooltip. */
export function relative(at: number, now: number): VNode {
  const date = new Date(at)
  return h('time', { datetime: date.toISOString(), title: date.toLocaleString() }, relativeLong(at, now))
}

/** The time left until a moment, with the moment itself for the pointer. Null once it has come. */
export function countdown(at: number, now: number, short = false): VNode | null {
  const left = timeLeft(at, now, short)
  const date = new Date(at)
  return left === null ? null : h('time', { datetime: date.toISOString(), title: date.toLocaleString() }, left)
}

export function keyValues(items: { label: string; value: Kids; mono?: boolean; hint?: string }[], label?: string): VNode {
  return h(
    'dl',
    { class: 'kv', 'aria-label': label },
    // A hint says in a sentence what the row means, for the pointer that rests on its name.
    items.map((item) => [h('dt', { title: item.hint }, item.label), h('dd', { class: item.mono ? 'mono' : undefined }, item.value)])
  )
}

/** A titled section the person opens and closes. Closed sections are not drawn at all. */
const COST_LEVELS = ['economy', 'standard', 'premium', 'xpremium']
const COST_LABEL: Record<string, string> = { economy: 'Economy', standard: 'Standard', premium: 'Premium', xpremium: 'Extra premium' }

/**
 * OrcaCompass's cost tier as signal bars: one for the cheapest, four for the dearest. The count
 * carries the level and the name is the label, so the colour is never the only cue. A tier name
 * this panel does not know stays as text.
 */
/** A cost tier in words, for where the bars stand beside text. */
export function costWord(tier: string): string {
  return COST_LABEL[tier.toLowerCase()] ?? tier
}

export function costBars(tier: string | null): VNode | string {
  if (tier === null) return '—'
  const level = COST_LEVELS.indexOf(tier.toLowerCase()) + 1
  if (!level) return tier
  const label = `${COST_LABEL[tier.toLowerCase()]} cost, ${level} of ${COST_LEVELS.length}`
  return h('span', { class: `cost cost-${level}`, role: 'img', 'aria-label': label, title: label }, COST_LEVELS.map((_, index) => h('i', { class: index < level ? 'on' : undefined })))
}

/**
 * The answer a closed section already gives, shown as a pill at the end of its title. `quiet` is an
 * answer of nothing (none, no, off), `set` one that is in force, `good` a check that passed, and
 * `caution` one to look at: it can cost money, or something is wrong.
 */
export interface SectionValue {
  text: string
  tone: 'quiet' | 'set' | 'good' | 'caution'
}

export function disclosure(app: App, id: string, title: string, body: () => Kids, byDefault = false, value?: SectionValue): VNode {
  const open = app.isOpen(id, byDefault)
  return h(
    'section',
    { class: 'disclosure' },
    h(
      'button',
      // Read out as one name, with a space the two parts do not have between them on the page.
      { type: 'button', class: 'disclosure-toggle', 'aria-expanded': String(open), 'aria-label': value ? `${title} ${value.text}` : undefined, onclick: () => app.toggle(id, byDefault) },
      h('span', { class: 'chevron', 'aria-hidden': 'true' }),
      h('span', { class: 'disclosure-title' }, title),
      value ? h('span', { class: `disclosure-value value-${value.tone}` }, value.text) : null
    ),
    open ? h('div', { class: 'disclosure-body' }, body()) : null
  )
}

/**
 * Further detail behind small labels: a row of chips, each opening its part below the row. For
 * what most people never open, where a full-width section would outweigh the answer above it.
 */
export function details(app: App, items: ({ id: string; title: string; count?: number; body: () => Kids } | null)[]): VNode | null {
  const shown = items.filter((item) => item !== null)
  if (!shown.length) return null
  const open = shown.filter((item) => app.isOpen(item.id))
  return h(
    'div',
    { class: 'details' },
    h(
      'div',
      { class: 'filters' },
      shown.map((item) =>
        h(
          'button',
          { type: 'button', class: 'chip chip-more', 'aria-expanded': String(app.isOpen(item.id)), 'aria-label': item.count === undefined ? undefined : `${item.title} ${item.count}`, onclick: () => app.toggle(item.id) },
          item.title,
          item.count === undefined ? null : h('span', { class: 'count' }, String(item.count)),
          h('span', { class: 'caret', 'aria-hidden': 'true' })
        )
      )
    ),
    // With both open, each part says which it is.
    open.map((item) => h('section', { class: 'details-body', 'aria-label': item.title }, open.length > 1 ? h('h4', { class: 'kv-caption' }, item.title) : null, item.body()))
  )
}

/**
 * A page of OrcaCompass's documentation, opened in the person's browser from their press. Where
 * Orca cannot open a browser, or the page did not open, the address is shown to copy instead.
 */
export function docLink(app: App, label: string, url: string): VNode {
  if (!app.opensLinks || app.state.linkFailed === url) return h('span', { class: 'doc-address' }, `${label}: `, h('span', { class: 'mono' }, url.replace(/^https:\/\//, '')))
  return h('button', { type: 'button', class: 'link', role: 'link', title: url, onclick: () => void app.openLink(url) }, label, h('span', { 'aria-hidden': 'true' }, ' ↗'))
}

export interface Column {
  key: string
  label: string
  /** `num` right-aligns, `mono` sets the code face, `wide` hides the column in a narrow sidebar. */
  class?: string
  /** Makes the heading a button that reorders the rows; `direction` is set on the column in use. */
  sort?: { direction: 'ascending' | 'descending' | null; hint: string; onSort: () => void }
}

export interface Row {
  key: string
  quiet?: boolean
  cells: Record<string, Kids>
}

export interface TableOptions {
  label: string
  columns: Column[]
  rows: Row[]
  /** A single selection opens its detail below the table. */
  mode?: 'single'
  selected?: string[]
  onSelect?: (keys: string[]) => void
  empty?: string
  /** Keeps a long list to a scrolling area with its header in view. */
  scroll?: boolean
}

export function table(options: TableOptions): VNode {
  const { columns, rows, mode } = options
  const selected = options.selected ?? []
  const choose = (row: Row): void => {
    if (!options.onSelect) return
    const on = selected.includes(row.key)
    options.onSelect(on ? [] : [row.key])
  }
  const onKey = (row: Row) => (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    choose(row)
  }
  return h(
    'div',
    { class: `table-frame${options.scroll ? ' table-scroll' : ''}` },
    h(
      'table',
      { 'aria-label': options.label, class: mode ? 'selectable' : undefined },
      h('thead', null, h('tr', null, columns.map((column) => column.sort
        ? h('th', { scope: 'col', class: column.class, 'aria-sort': column.sort.direction ?? 'none' },
            h('button', { type: 'button', class: 'sort', 'aria-label': `Sort by ${column.label.toLowerCase()}`, title: column.sort.hint, onclick: column.sort.onSort },
              h('span', { class: 'sort-label' }, column.label), h('span', { class: `sort-mark${column.sort.direction ? ` sort-${column.sort.direction}` : ''}`, 'aria-hidden': 'true' })))
        : h('th', { scope: 'col', class: column.class }, column.label)))),
      h(
        'tbody',
        null,
        rows.length === 0 && options.empty ? h('tr', { class: 'empty' }, h('td', { colspan: columns.length }, options.empty)) : null,
        rows.map((row) => {
          const on = selected.includes(row.key)
          const cells = columns.map((column) => h('td', { class: column.class }, row.cells[column.key]))
          if (mode === 'single') return h('tr', { 'data-row': row.key, class: row.quiet ? 'row-off' : undefined, 'aria-selected': String(on), tabindex: '0', onclick: () => choose(row), onkeydown: onKey(row) }, cells)
          return h('tr', { 'data-row': row.key }, cells)
        })
      )
    )
  )
}

/**
 * `note` sits beside the label. `detail` is a sentence under the control that says what it does:
 * it describes the control without becoming part of its name.
 */
export function checkbox(label: string, checked: boolean, onChange: (checked: boolean) => void, options: { disabled?: boolean; switch?: boolean; note?: string | null; detail?: string | null } = {}): VNode {
  const about = options.detail ? `about-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : undefined
  const control = h(
    'label',
    { class: `check${options.switch ? ' switch' : ''}${options.disabled ? ' check-off' : ''}` },
    h('input', { type: 'checkbox', role: options.switch ? 'switch' : undefined, checked, disabled: options.disabled === true, 'aria-describedby': about, onchange: (event: Event) => onChange((event.target as HTMLInputElement).checked) }),
    h('span', null, label),
    options.note ? h('small', { class: 'check-note' }, options.note) : null
  )
  return options.detail ? h('div', { class: 'check-group' }, control, h('p', { id: about, class: 'check-detail' }, options.detail)) : control
}

export function select(label: string, value: string, choices: { value: string; label: string; disabled?: boolean }[], onChange: (value: string) => void, options: { hideLabel?: boolean; inline?: boolean } = {}): VNode {
  return h(
    'label',
    // Inline: the name sits before the list on one line, for a column of short questions.
    { class: options.inline ? 'field field-inline' : 'field' },
    h('span', { class: options.hideLabel ? 'sr' : 'field-label' }, label),
    h(
      'select',
      { value, onchange: (event: Event) => onChange((event.target as HTMLSelectElement).value) },
      choices.map((choice) => h('option', { value: choice.value, disabled: choice.disabled === true }, choice.label))
    )
  )
}

/** An error with its reviewed manual command, when the plugin could not run it itself. */
export function failureNote(error: Failure): VNode {
  return callout(
    error.code === 'cancelled' || error.code === 'unsupported' ? 'warning' : 'danger',
    failureTitle(error),
    h('p', null, error.message),
    error.command ? [muted('You can run this yourself in that workspace’s terminal, then press Refresh:'), code(error.command)] : null
  )
}

/** What a tab shows before its first answer: the reason it is empty and the way to load it. */
export function unread(error: Failure | null, placeholder: string, load: () => unknown): VNode {
  return h('div', { class: 'stack' }, error ? failureNote(error) : muted(placeholder), actions(button(error ? 'Try again' : 'Load', { onPress: load })))
}

// Draws a view tree into the page and, on the next draw, changes only what differs. Elements are
// matched by position and tag, so a field being typed in keeps its focus and caret.
import type { Child, Props, VNode } from './vnode.ts'

const SVG = 'http://www.w3.org/2000/svg'
/** Set as properties, because the attribute only gives the starting value. */
const LIVE = new Set(['value', 'checked', 'disabled', 'selected', 'indeterminate'])

type Drawn = Element & { __props?: Props; __key?: unknown }

function setProp(element: Drawn, name: string, value: unknown): void {
  if (name === 'key') return
  if (name.startsWith('on')) {
    ;(element as unknown as Record<string, unknown>)[name] = typeof value === 'function' ? value : null
    return
  }
  if (LIVE.has(name) && name in element) {
    const target = element as unknown as Record<string, unknown>
    const next = name === 'value' ? String(value ?? '') : Boolean(value)
    if (target[name] !== next) target[name] = next
    return
  }
  if (value === null || value === undefined || value === false) element.removeAttribute(name)
  else element.setAttribute(name, value === true ? '' : String(value))
}

function apply(element: Drawn, next: Props): void {
  const before = element.__props ?? {}
  for (const name of Object.keys(before)) if (!(name in next)) setProp(element, name, null)
  // `value` goes last: a select only takes it once its options are in place.
  for (const name of Object.keys(next)) if (name !== 'value') setProp(element, name, next[name])
  element.__props = next
  element.__key = next.key
}

function create(node: Child, namespace: string | null): Node {
  if (typeof node === 'string') return document.createTextNode(node)
  const space = node.tag === 'svg' ? SVG : namespace
  const element: Drawn = space ? document.createElementNS(space, node.tag) : document.createElement(node.tag)
  apply(element, node.props)
  for (const child of node.children) element.appendChild(create(child, space))
  if ('value' in node.props) setProp(element, 'value', node.props.value)
  return element
}

function matches(existing: Node, node: Child): boolean {
  if (typeof node === 'string') return existing.nodeType === Node.TEXT_NODE
  if (existing.nodeType !== Node.ELEMENT_NODE) return false
  const element = existing as Drawn
  return element.localName === node.tag && element.__key === node.props.key
}

export function patch(parent: Element, children: Child[]): void {
  const namespace = parent.namespaceURI === SVG ? SVG : null
  const existing = Array.from(parent.childNodes)
  children.forEach((node, index) => {
    const current = existing[index]
    if (!current) {
      parent.appendChild(create(node, namespace))
    } else if (!matches(current, node)) {
      parent.replaceChild(create(node, namespace), current)
    } else if (typeof node === 'string') {
      if (current.nodeValue !== node) current.nodeValue = node
    } else {
      const element = current as Drawn
      apply(element, node.props)
      patch(element, node.children)
      if ('value' in node.props) setProp(element, 'value', node.props.value)
    }
  })
  for (let index = existing.length - 1; index >= children.length; index -= 1) parent.removeChild(existing[index]!)
}

export function draw(parent: Element, tree: VNode): void {
  patch(parent, [tree])
}

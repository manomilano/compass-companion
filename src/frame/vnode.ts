// The panel's views are plain functions that return this tree. src/frame/dom.ts turns a tree
// into the page; tests read the tree itself, so no browser is needed to check what is drawn.

export type Child = VNode | string
export type Props = Record<string, unknown>
export interface VNode {
  tag: string
  props: Props
  children: Child[]
}

type Input = Child | number | null | undefined | false | Input[]

export function h(tag: string, props?: Props | null, ...children: Input[]): VNode {
  const flat: Child[] = []
  const add = (item: Input): void => {
    if (item === null || item === undefined || item === false || item === '') return
    if (Array.isArray(item)) item.forEach(add)
    else flat.push(typeof item === 'number' ? String(item) : item)
  }
  children.forEach(add)
  return { tag, props: props ?? {}, children: flat }
}

/** Every piece of text under a node, in reading order. */
export function textOf(node: Child): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('')
}

/** Every element under (and including) a node, in document order. */
export function walk(node: Child, into: VNode[] = []): VNode[] {
  if (typeof node === 'string') return into
  into.push(node)
  for (const child of node.children) walk(child, into)
  return into
}

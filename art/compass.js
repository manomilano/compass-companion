// Draws the compass rose used by the icon and the cover: sky rings and bearing ticks, a gold
// needle toward the route. Called from each page with the group to fill and a radius.
export function drawCompass(group, radius, { letters = false, bearing = 40 } = {}) {
  const NS = 'http://www.w3.org/2000/svg'
  const add = (name, attrs, parent = group) => {
    const node = document.createElementNS(NS, name)
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
    parent.appendChild(node)
    return node
  }
  const r = radius
  add('circle', { r, fill: '#06182b', 'fill-opacity': 0.82, stroke: '#8cc9ee', 'stroke-width': r * 0.026 })
  add('circle', { r: r * 0.86, fill: 'none', stroke: '#8cc9ee', 'stroke-width': r * 0.008, opacity: 0.55 })
  for (let step = 0; step < 72; step += 1) {
    const angle = step * 5
    const major = angle % 45 === 0
    const mid = angle % 15 === 0
    add('line', {
      x1: 0,
      y1: -r * 0.97,
      x2: 0,
      y2: -r * (major ? 0.86 : mid ? 0.9 : 0.93),
      stroke: '#8cc9ee',
      'stroke-width': r * (major ? 0.02 : 0.008),
      'stroke-linecap': 'round',
      opacity: major ? 1 : 0.7,
      transform: `rotate(${angle})`
    })
  }
  const star = (long, short, attrs, parent = group) => {
    const points = []
    for (let i = 0; i < 8; i += 1) {
      const a = (i * Math.PI) / 4
      const d = i % 2 === 0 ? long : short
      points.push(`${(Math.sin(a) * d).toFixed(2)},${(-Math.cos(a) * d).toFixed(2)}`)
    }
    add('polygon', { points: points.join(' '), 'stroke-linejoin': 'round', ...attrs }, parent)
  }
  // The half-winds, smaller and behind the four cardinal points.
  star(r * 0.4, r * 0.08, { fill: 'none', stroke: '#8cc9ee', 'stroke-width': r * 0.008, opacity: 0.55 }, add('g', { transform: 'rotate(45)' }))
  star(r * 0.74, r * 0.11, { fill: '#8cc9ee', 'fill-opacity': 0.1, stroke: '#8cc9ee', 'stroke-width': r * 0.012 })
  const needle = add('g', { transform: `rotate(${bearing})` })
  add('path', { d: `M0 ${-r * 0.7} L${r * 0.12} 0 L${-r * 0.12} 0 Z`, fill: '#f0b429', stroke: '#041221', 'stroke-width': r * 0.014, 'stroke-linejoin': 'round' }, needle)
  add('path', { d: `M0 ${r * 0.7} L${-r * 0.12} 0 L${r * 0.12} 0 Z`, fill: '#f3f8fb', stroke: '#041221', 'stroke-width': r * 0.014, 'stroke-linejoin': 'round' }, needle)
  add('circle', { r: r * 0.055, fill: '#06182b', stroke: '#f3f8fb', 'stroke-width': r * 0.016 })
  if (letters) {
    for (const [letter, angle] of [['N', 0], ['E', 90], ['S', 180], ['W', 270]]) {
      const a = (angle * Math.PI) / 180
      const text = add('text', { x: Math.sin(a) * r * 1.13, y: -Math.cos(a) * r * 1.13, 'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'mono', 'font-size': r * 0.1, fill: '#8cc9ee' })
      text.textContent = letter
    }
  }
}

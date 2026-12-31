// Just enough SemVer for release comparison: x.y.z with an optional prerelease.
const PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseVersion(text: string | null | undefined): { parts: [number, number, number]; pre: string | null } | null {
  const match = typeof text === 'string' ? PATTERN.exec(text.trim()) : null
  if (!match) return null
  return { parts: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ?? null }
}

export function isVersion(text: string | null | undefined): text is string {
  return parseVersion(text) !== null
}

/** Negative when `a` is older than `b`; null when either is not a version. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number | null {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return null
  for (let i = 0; i < 3; i++) {
    const diff = left.parts[i]! - right.parts[i]!
    if (diff !== 0) return diff
  }
  if (left.pre === right.pre) return 0
  if (left.pre === null) return 1
  if (right.pre === null) return -1
  return left.pre < right.pre ? -1 : 1
}

// Everything the worker sends to the panel, logs or shows in an error goes through here first.

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
// A home folder on Windows, macOS or Linux, with either separator or JSON-escaped backslashes.
const HOME_LIKE = /(?:[A-Za-z]:)?(?:\\\\|\\|\/)(?:Users|home)(?:\\\\|\\|\/)[^\\/\s"'<>|:]+/g

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function createRedactor(home: string | null | undefined): (text: string) => string {
  const variants: RegExp[] = []
  if (home && home.length > 1) {
    const forms = new Set([home, home.replace(/\\/g, '/'), home.replace(/\\/g, '\\\\'), home.replace(/\//g, '\\')])
    for (const form of forms) variants.push(new RegExp(escapeRegExp(form), 'gi'))
  }
  return (text) => {
    let result = text
    for (const variant of variants) result = result.replace(variant, '~')
    return result.replace(HOME_LIKE, '~').replace(EMAIL, '<email>')
  }
}

/** Redacts every string in a JSON-like value, keys included. */
export function redactDeep<T>(value: T, redact: (text: string) => string): T {
  if (typeof value === 'string') return redact(value) as unknown as T
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, redact)) as unknown as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[redact(key)] = redactDeep(item, redact)
    return out as T
  }
  return value
}

/** The first lines of a tool's error output, redacted and bounded, for a message. */
export function briefError(text: string, redact: (text: string) => string, maxLength = 400): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 4)
    .join(' ')
  const cleaned = redact(lines)
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned
}

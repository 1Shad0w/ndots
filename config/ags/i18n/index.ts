import enMessages from "./en.json" with { type: "json" }

export interface LocaleDict {
  [key: string]: string | LocaleDict
}

const DEFAULT_LOCALE = "en"
const catalogs = new Map<string, LocaleDict>([[DEFAULT_LOCALE, enMessages]])
let activeLocale = DEFAULT_LOCALE

function lookup(dict: LocaleDict | undefined, key: string): string | undefined {
  if (!dict) return undefined
  const parts = key.split(".")
  let current: string | LocaleDict | undefined = dict
  for (const part of parts) {
    if (typeof current !== "object" || current === null || !(part in current)) {
      return undefined
    }
    current = current[part]
  }
  return typeof current === "string" ? current : undefined
}

export function registerLocale(locale: string, messages: LocaleDict): void {
  catalogs.set(locale.toLowerCase(), messages)
}

export function setLocale(locale: string): void {
  const normalized = locale.trim().toLowerCase()
  activeLocale = catalogs.has(normalized) ? normalized : DEFAULT_LOCALE
}

export function getLocale(): string {
  return activeLocale
}

export function t(key: string, params?: Record<string, string | number>): string {
  const template =
    lookup(catalogs.get(activeLocale), key) ??
    lookup(catalogs.get(DEFAULT_LOCALE), key) ??
    key

  if (!params) return template

  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    return Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  })
}

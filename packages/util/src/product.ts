export const PRODUCT_NAME = "Valimart Harness"
export const PRODUCT_SLUG = "valimart-harness"
export const PRODUCT_VERSION = "5.0.0"

export const CONFIG_NAMES = ["valimart-harness.json", "valimart-harness.jsonc"] as const
export const LEGACY_CONFIG_NAMES = ["opencode.json", "opencode.jsonc"] as const
export const PROJECT_CONFIG_DIRECTORY = ".valimart-harness"
export const LEGACY_PROJECT_CONFIG_DIRECTORY = ".opencode"

export const PERSONAL_PROVIDER_PREFIX = "valimart-custom-"

export function isPersonalProvider(id: string) {
  return id.startsWith(PERSONAL_PROVIDER_PREFIX) && /^[a-zA-Z0-9]{26}$/.test(id.slice(PERSONAL_PROVIDER_PREFIX.length))
}

export function isValimartProvider(id: string) {
  return id === "valimart" || isPersonalProvider(id)
}

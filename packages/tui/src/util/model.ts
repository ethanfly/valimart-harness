import { tuiText, variantLabel } from "./i18n"
export function parse(value: string) {
  const [providerID, ...modelID] = value.split("/")
  return { providerID, modelID: modelID.join("/") }
}

export function formatRef(model: { providerID: string; id: string; variant?: string }) {
  return [model.providerID, model.id, model.variant].filter((value) => value !== undefined).join("/")
}

export function isLegacyProvider(providerID?: string) {
  return providerID === "opencode" || providerID === "opencode-go"
}

export function switchLabel(
  model: { providerID: string; id: string; variant?: string },
  models?: readonly { providerID: string; id: string; name: string }[],
  previous?: { providerID: string; id: string; variant?: string },
) {
  if (previous?.providerID === model.providerID && previous.id === model.id)
    return tuiText("Switched variant to {0}", variantLabel(model.variant ?? "default"))
  const display = isLegacyProvider(model.providerID)
    ? model.id
    : models?.find((item) => item.providerID === model.providerID && item.id === model.id)?.name
  if (display === undefined) return tuiText("Switched model to {0}", formatRef(model))
  const variant = model.variant && model.variant !== "default" ? ` (${variantLabel(model.variant)})` : ""
  return tuiText("Switched model to {0}{1}", display, variant)
}

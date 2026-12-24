import { isValimartProvider } from "@opencode/util/product"
import { tuiText } from "../util/i18n"
import { createMemo, createSignal } from "solid-js"
import { useLocal } from "../context/local"
import { DialogSelect } from "../ui/dialog-select"
import { DIALOG_LIST_INSET, useDialog } from "../ui/dialog"
import { DialogVariant } from "./dialog-variant"
import * as fuzzysort from "fuzzysort"
import { useData } from "../context/data"
import { modelPreferenceKey } from "../model-preference"
import { useLocation } from "../context/location"
import { useNewDesigns } from "../config"
import { FavoriteMarker, prioritizeFavorites, sortModelOptions } from "./model-options"

export function DialogModel() {
  const local = useLocal()
  const dialog = useDialog()
  function select(providerID: string, modelID: string) {
    local.model.set({ providerID, modelID }, { recent: true })
    const list = local.model.variant.list()
    const cur = local.model.variant.current()
    if (cur && list.includes(cur)) {
      dialog.clear()
      return
    }
    if (list.length > 0) {
      dialog.replace(() => <DialogVariant />)
      return
    }
    dialog.clear()
  }

  const newDesigns = useNewDesigns()
  const data = useData()
  const location = useLocation()
  const [query, setQuery] = createSignal("")
  // Under new designs, favoriting does not reorder the list until the dialog is reopened.
  const favoritesAtOpen = [...local.model.favorite()]
  const favoritePriority = new Set(favoritesAtOpen.map(modelPreferenceKey))
  const isFavorite = (value: { providerID: string; modelID: string } | undefined) =>
    value !== undefined &&
    local.model.favorite().some((item) => item.providerID === value.providerID && item.modelID === value.modelID)
  const trailing = (favorite: boolean) => (newDesigns() && favorite ? <FavoriteMarker /> : undefined)
  const providers = createMemo(
    () => new Map((data.location.provider.list(location.ref) ?? []).map((item) => [item.id, item])),
  )
  // 旧服务可能仍返回上游模型，收藏、最近和搜索都必须复用公司和个人端点目录。
  const models = createMemo(() =>
    (data.location.model.list(location.ref) ?? []).filter((m) => isValimartProvider(m.providerID)),
  )

  // Built apart from the query so that typing reuses the same options and the list keeps its rows instead of
  // rebuilding one per model on every key.
  const modelOptions = createMemo(() =>
    sortModelOptions(
      models()
        .filter((model) => model.status !== "deprecated")
        .map((model) => {
          const provider = providers().get(model.providerID)
          const value = { providerID: model.providerID, modelID: model.id }
          const favorite = isFavorite(value)
          return {
            value,
            providerID: model.providerID,
            providerName: provider?.name ?? model.providerID,
            title: model.name,
            releaseDate: model.time.released,
            description: newDesigns() ? undefined : favorite ? tuiText("(Favorite)") : undefined,
            category: provider?.name ?? model.providerID,
            footer: trailing(favorite),
            // Search results name the provider inline. The trailing slot keeps the favorite marker instead of
            // falling back to the provider name.
            searchDescription: newDesigns() ? (provider?.name ?? model.providerID) : undefined,
            searchFooter: newDesigns() ? (trailing(favorite) ?? "") : undefined,
            onSelect() {
              select(model.providerID, model.id)
            },
          }
        }),
      true,
    ),
  )

  const options = createMemo(() => {
    const needle = query().trim()
    if (needle)
      return prioritizeFavorites(
        sortModelOptions(
          fuzzysort.go(needle, modelOptions(), { keys: ["title", "category"] }).map((item) => item.obj),
          false,
        ),
        favoritePriority,
      )

    const favorites = newDesigns() ? favoritesAtOpen : local.model.favorite()
    const recents = local.model.recent()

    function toOptions(items: typeof favorites, category: string) {
      return items.flatMap((item) => {
        const model = models().find((model) => model.providerID === item.providerID && model.id === item.modelID)
        if (!model) return []
        const provider = providers().get(model.providerID)
        return [
          {
            key: item,
            value: { providerID: model.providerID, modelID: model.id },
            title: model.name,
            releaseDate: model.time.released,
            description: provider?.name ?? model.providerID,
            category,
            footer: trailing(isFavorite(item)),
            onSelect: () => {
              select(model.providerID, model.id)
            },
          },
        ]
      })
    }

    const favoriteOptions = toOptions(favorites, tuiText("Favorites"))
    const recentOptions = toOptions(
      recents.filter(
        (item) => !favorites.some((fav) => fav.providerID === item.providerID && fav.modelID === item.modelID),
      ),
      tuiText("Recent"),
    )

    const listed = modelOptions().filter((option) => {
      if (
        favorites.some((item) => item.providerID === option.value.providerID && item.modelID === option.value.modelID)
      )
        return false
      if (recents.some((item) => item.providerID === option.value.providerID && item.modelID === option.value.modelID))
        return false
      return true
    })

    return [...favoriteOptions, ...recentOptions, ...listed]
  })

  return (
    <DialogSelect<ReturnType<typeof options>[number]["value"]>
      searchInTitle
      titlePlaceholder={tuiText("Search models")}
      options={options()}
      actions={[
        {
          command: "model.dialog.favorite",
          title: newDesigns()
            ? (option) => (isFavorite(option?.value) ? tuiText("unfavorite") : tuiText("favorite"))
            : tuiText("Favorite"),
          onTrigger: (option) => {
            local.model.toggleFavorite(option.value as { providerID: string; modelID: string })
          },
        },
      ]}
      onFilter={setQuery}
      emptyView={
        models().length === 0 ? (
          <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
            <text>{tuiText("Use /valimart to sign in or add a model endpoint.")}</text>
          </box>
        ) : undefined
      }
      flat={true}
      skipFilter={true}
      title={tuiText("Select model")}
      current={local.model.current()}
    />
  )
}

// New imports and legacy links both change the public story catalog.
export function shouldRefreshTelegramCatalog({ imported = 0, linked = 0 } = {}) {
  return Number(imported) > 0 || Number(linked) > 0
}

export function clampReplayStep(events, requested) {
  const parsed = Number.parseInt(String(requested ?? 0), 10)
  if (!Number.isFinite(parsed) || events.length === 0) return 0
  return Math.min(Math.max(0, parsed), events.length - 1)
}

export function moveReplayStep(events, current, delta) {
  return clampReplayStep(events, current + delta)
}

export function resolveReplayAction(tracks, action) {
  const track = tracks.find((item) => item.id === action.targetTrack)
  if (!track || track.events.length === 0) return undefined
  return { track: track.id, step: clampReplayStep(track.events, action.targetStep) }
}

/** @param {import('./replay').ReplayCatalogEntry[]} catalog
 * @param {URLSearchParams} params
 * @param {import('./replay').ReplayProduct | undefined} fixedProduct */
export function replayLocation(catalog, params, fixedProduct) {
  const requestedProduct = fixedProduct ?? params.get('product')
  const product = catalog.some(item => item.product === requestedProduct) ? requestedProduct : 'rabbitmq'
  const scenarios = catalog.filter(item => item.product === product)
  const entry = scenarios.find(item => item.id === params.get('scenario'))
    ?? scenarios.find(item => item.id === 'basic') ?? scenarios[0]
  if (!entry) return
  const tracks = entry.scenario?.tracks ?? []
  const track = tracks.find(item => item.id === params.get('track'))
    ?? tracks.find(item => item.id === entry.scenario?.defaultTrack) ?? tracks[0]
  const step = params.get('step')
  return {
    product: entry.product, scenario: entry.id, track: track?.id ?? '',
    step: step && /^\d+$/.test(step) ? clampReplayStep(track?.events ?? [], step) : 0,
  }
}

/** @param {KeyboardEvent} event */
export function replayShortcut(event) {
  // Only the focused group owns these shortcuts. Its controls keep native keyboard behavior.
  if (event.target !== event.currentTarget || event.defaultPrevented || event.isComposing
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (event.key === 'ArrowLeft') return 'previous'
  if (event.key === 'ArrowRight') return 'next'
  if (event.key === ' ' && !event.repeat) return 'toggle'
}

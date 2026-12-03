import { TOP_LEFT, placement } from '../../../visual-components/layout'
import { NAMEPLATE_TRACKER_BAND } from './nameplate-layout'

/**
 * Geometry for the optional match deck tracker on the left side of the board.
 * The tracker owns the vertical band between the two corner nameplates, so a
 * full 30-card list scrolls inside the band instead of running under them.
 */
export const DECK_TRACKER_LAYOUT = {
  panel: placement(
    { x: 10, y: NAMEPLATE_TRACKER_BAND.top },
    { width: 250, height: NAMEPLATE_TRACKER_BAND.height },
    {
      anchor: TOP_LEFT,
      note: 'Transparent row overlay between the corner nameplates.'
    }
  ),
  viewport: placement(
    { x: 10, y: 0 },
    { width: 250, height: NAMEPLATE_TRACKER_BAND.height },
    {
      anchor: TOP_LEFT,
      note: 'Bounded viewport for dynamic vertical centering and scrolling.'
    }
  )
} as const

/** Row geometry intentionally matches the collection deck-editor rows. */
export const DECK_TRACKER_ROW_LAYOUT = {
  height: 34,
  gap: 1,
  inset: 0,
  costWidth: 27,
  copiesWidth: 24
} as const

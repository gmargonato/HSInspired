import {
  CENTER,
  GAME_HEIGHT,
  TOP_LEFT,
  placement,
  type LayoutPoint
} from '../../../visual-components/layout'
import { outlinedTextStyle } from '../../../visual-components/text-style'

/** Plate-local anchor for left-aligned, vertically centered name text. */
const LEFT_CENTER: LayoutPoint = { x: 0, y: 0.5 }

/** Canvas gap between the screen edge and each nameplate. */
const EDGE_GAP = 80
/** Height shared by both corner plates. The medal is larger and overhangs it. */
const PLATE_HEIGHT = 48
/** Breathing room between a plate and the deck tracker band. */
const TRACKER_GAP = 14
/** Inner horizontal padding before/after the plate contents. */
const PADDING_X = 10
/** Displayed height of the rank medal; it deliberately protrudes past the plate. */
const MEDAL_SIZE = 80
/** Authored square rank-medal canvas. */
const MEDAL_CANVAS_SIZE = 512
/** Space between the rank medal and the name. */
const MEDAL_GAP = 9
/** Minimum plate width; longer names grow the plate to fit. */
const MIN_PLATE_WIDTH = 210
/** Rank number drawn over the medal. */
const RANK_NUMBER_FONT_SIZE = 30
/** Player name drawn beside the medal. */
const NAME_FONT_SIZE = 21

/**
 * Corner nameplate geometry for the match board. The remote plate hugs the
 * top-left edge and the local plate the bottom-left edge, leaving a small
 * canvas gap at each corner. The rank medal is taller than the plate and
 * overhangs it above and below. The optional deck tracker owns the band
 * between the plates, so a full 30-card list scrolls instead of running under
 * them.
 *
 * Plate children (medal, rank number, name) are declared in plate-local
 * coordinates; the plate itself is anchored to the left screen edge.
 */
export const NAMEPLATE_LAYOUT = {
  name: 'Match nameplates',
  height: PLATE_HEIGHT,
  paddingX: PADDING_X,
  minWidth: MIN_PLATE_WIDTH,
  medal: placement(
    { x: PADDING_X + MEDAL_SIZE / 2, y: PLATE_HEIGHT / 2 },
    { width: MEDAL_CANVAS_SIZE, height: MEDAL_CANVAS_SIZE },
    {
      anchor: CENTER,
      scale: MEDAL_SIZE / MEDAL_CANVAS_SIZE,
      note: 'Rank medal hexagon at the left edge; taller than the plate on purpose.'
    }
  ),
  /** Rank number centered in the medal's bottom half. */
  rankNumber: placement(
    { x: PADDING_X + MEDAL_SIZE / 2, y: PLATE_HEIGHT / 2 + MEDAL_SIZE / 4 },
    { width: 0, height: 0 },
    { anchor: CENTER, note: 'Rank number in the lower half of the medal.' }
  ),
  rankNumberStyle: {
    ...outlinedTextStyle('number', RANK_NUMBER_FONT_SIZE),
    fill: 0xffffff,
    align: 'center' as const
  },
  /** Name text, shifted right of the medal when a rank is shown. */
  nameWithRank: placement(
    { x: PADDING_X + MEDAL_SIZE + MEDAL_GAP, y: PLATE_HEIGHT / 2 },
    { width: 0, height: 0 },
    { anchor: LEFT_CENTER, note: 'Player name right of the rank medal.' }
  ),
  /** Name text when the match mode has no rank (arena, tavern brawl). */
  nameWithoutRank: placement(
    { x: PADDING_X, y: PLATE_HEIGHT / 2 },
    { width: 0, height: 0 },
    {
      anchor: LEFT_CENTER,
      note: 'Player name at the left edge when no rank is shown.'
    }
  ),
  nameStyle: {
    ...outlinedTextStyle('label', NAME_FONT_SIZE),
    fill: 0xffffff,
    align: 'left' as const
  },
  background: {
    color: 0x000000,
    alpha: 0.62
  }
} as const

export const NAMEPLATE_PLACEMENTS = {
  remote: placement(
    { x: 0, y: EDGE_GAP },
    { width: 0, height: PLATE_HEIGHT },
    {
      anchor: TOP_LEFT,
      note: 'Opponent plate flush with the top-left edge; width grows to fit the name.'
    }
  ),
  local: placement(
    { x: 0, y: GAME_HEIGHT - EDGE_GAP - PLATE_HEIGHT },
    { width: 0, height: PLATE_HEIGHT },
    {
      anchor: TOP_LEFT,
      note: 'Local plate flush with the bottom-left edge; width grows to fit the name.'
    }
  )
} as const

const TRACKER_TOP =
  EDGE_GAP + (PLATE_HEIGHT + Math.max(PLATE_HEIGHT, MEDAL_SIZE)) / 2 + TRACKER_GAP

/** Full-width vertical band the optional deck tracker may occupy. */
export const NAMEPLATE_TRACKER_BAND = {
  top: TRACKER_TOP,
  height: GAME_HEIGHT - TRACKER_TOP * 2
} as const

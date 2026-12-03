import type { Texture } from 'pixi.js'
import type { ConstructedRankSnapshot } from '../../desktop/contracts/ipc/player-stats'
import { RANK_MEDAL_ASSET_KEYS, type DeckSelectionAssets } from './index'

export type RankMedalAssetKey = (typeof RANK_MEDAL_ASSET_KEYS)[number]

/** The medal textures alone, without the rest of the deck-selection bundle. */
export type RankMedalTextures = Readonly<Record<RankMedalAssetKey, Texture>>

const MEDAL_KEYS_BY_RANK: Readonly<Record<number, RankMedalAssetKey>> =
  Object.fromEntries(
    RANK_MEDAL_ASSET_KEYS.filter(
      (key): key is Exclude<RankMedalAssetKey, 'rankLegend'> => key !== 'rankLegend'
    ).map((key, index) => [index + 1, key])
  )

/**
 * Vertical nudge (design pixels) applied to the Legend medal. The hexagonal
 * socket seats both medal shapes centered, so this stays at 0 unless tuning
 * proves otherwise.
 */
export const LEGEND_MEDAL_Y_OFFSET = 0

/** Resolves the deck-selection medal texture key for the player's ladder state. */
export function getRankMedalAssetKey(rank: ConstructedRankSnapshot): RankMedalAssetKey {
  return rank.tier === 'legend'
    ? 'rankLegend'
    : (MEDAL_KEYS_BY_RANK[rank.rank] ?? 'rankMedal25')
}

export function getRankMedalTexture(
  assets: RankMedalTextures,
  rank: ConstructedRankSnapshot
): Texture {
  return assets[getRankMedalAssetKey(rank)]
}

/** Copies the rank-medal textures out of the deck-selection bundle. */
export function pickRankMedalTextures(
  assets: DeckSelectionAssets
): RankMedalTextures {
  const textures = {} as Record<RankMedalAssetKey, Texture>
  for (const key of RANK_MEDAL_ASSET_KEYS) textures[key] = assets[key]
  return textures
}

import { Container, Graphics, Sprite, Text } from 'pixi.js'
import type { ConstructedRankSnapshot } from '../../../desktop/contracts/ipc/player-stats'
import {
  getRankMedalTexture,
  type RankMedalTextures
} from '../../../visual-components/assets/rank-medals'
import {
  applyAnchoredPlacement,
  applyPlacement,
  type LayoutPlacement
} from '../../../visual-components/layout'
import { NAMEPLATE_LAYOUT } from './nameplate-layout'

/** Player-facing names shown in the match nameplates. */
export const LOCAL_PLAYER_NAME = 'Local Player'
export const REMOTE_PLAYER_NAME = 'The Innkeeper'

export interface NameplateOptions {
  readonly placement: LayoutPlacement
  readonly name: string
  readonly rank: ConstructedRankSnapshot | null
  readonly showRank: boolean
  readonly medals?: RankMedalTextures
}

/**
 * One corner plate: a dark translucent rounded rectangle holding an optional
 * rank medal and the player's name in white Belwe.
 */
export class NameplateView extends Container {
  private readonly background = new Graphics()
  private readonly nameText: Text
  private readonly medal: Sprite | null
  private readonly rankNumber: Text | null
  private rank: ConstructedRankSnapshot | null
  private showRank: boolean

  constructor(private readonly options: NameplateOptions) {
    super()
    this.label = 'game.nameplate'
    this.eventMode = 'none'
    applyPlacement(this, options.placement)

    this.rank = options.rank
    this.showRank = options.showRank && options.rank !== null

    this.background.label = 'game.nameplate.background'
    this.background.eventMode = 'none'
    this.addChild(this.background)

    this.medal = options.medals ? new Sprite() : null
    if (this.medal) {
      this.medal.label = 'game.nameplate.rank-medal'
      this.medal.eventMode = 'none'
      applyAnchoredPlacement(this.medal, NAMEPLATE_LAYOUT.medal)
      this.addChild(this.medal)
    }

    this.rankNumber = options.medals
      ? new Text({
          text: '',
          style: NAMEPLATE_LAYOUT.rankNumberStyle
        })
      : null
    if (this.rankNumber) {
      this.rankNumber.label = 'game.nameplate.rank-number'
      this.rankNumber.eventMode = 'none'
      applyAnchoredPlacement(this.rankNumber, NAMEPLATE_LAYOUT.rankNumber)
      this.addChild(this.rankNumber)
    }

    this.nameText = new Text({
      text: options.name,
      style: NAMEPLATE_LAYOUT.nameStyle
    })
    this.nameText.label = 'game.nameplate.name'
    this.nameText.eventMode = 'none'
    this.addChild(this.nameText)

    this.refresh()
  }

  setRank(rank: ConstructedRankSnapshot | null, showRank: boolean): void {
    this.rank = rank
    this.showRank = showRank
    this.refresh()
  }

  private refresh(): void {
    const rank = this.rank
    const medals = this.options.medals
    const showRank = this.showRank && rank !== null && this.medal !== null
    if (this.medal) {
      if (showRank && rank && medals) {
        this.medal.texture = getRankMedalTexture(medals, rank)
      }
      this.medal.visible = showRank
    }
    if (this.rankNumber) {
      if (showRank && rank) {
        this.rankNumber.text =
          rank.tier === 'legend' ? String(rank.legendRank) : String(rank.rank)
      }
      this.rankNumber.visible = showRank
    }

    const namePlacement = showRank
      ? NAMEPLATE_LAYOUT.nameWithRank
      : NAMEPLATE_LAYOUT.nameWithoutRank
    applyAnchoredPlacement(this.nameText, namePlacement)
    const width = Math.max(
      NAMEPLATE_LAYOUT.minWidth,
      namePlacement.position.x +
        Math.ceil(this.nameText.width) +
        NAMEPLATE_LAYOUT.paddingX
    )
    this.background.clear().rect(0, 0, width, NAMEPLATE_LAYOUT.height).fill({
      color: NAMEPLATE_LAYOUT.background.color,
      alpha: NAMEPLATE_LAYOUT.background.alpha
    })
  }
}

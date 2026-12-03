import { outlinedTextStyle } from '../../../visual-components/text-style'
import { EndTurnControl, type TurnControlFace } from './end-turn-control'
import {
  createEndTurnOutlineProxy,
  END_TURN_OUTLINE_SHAPE_KEY
} from './end-turn-outline-shape'
import type { MatchControls3D } from '../board/match-controls-3d'
import type { AnimationScope } from '../../../visual-components/animation/animations'
import { Container, Sprite, Text, type Texture } from 'pixi.js'
import type {
  PlayerId,
  OpeningCard,
  OpeningMatchState
} from '../../../game-rules/match'
import { GAME_BOARD_LAYOUT } from '../game-scene-layout'
import {
  applyPlacement,
  applyAnchoredPlacement,
  type LayoutPlacement
} from '../../../visual-components/layout'
import { ManaTray, resolveManaCrystalStates } from './mana-tray'
import { DeckTrackerView } from './deck-tracker-view'
import { DeckInfoView } from './deck-info-view'
import type { DeckTrackerSortMode } from './deck-tracker-model'
import { Button } from '../../../visual-components/controls/button'
import { AnimatedOutline } from '../../../visual-components/effects/animated-outline'
import type { GameAssets } from '../../../visual-components/assets'
import type { CardAssetResolver } from '../../../visual-components/assets/card-asset-resolver'
import type { RankMedalTextures } from '../../../visual-components/assets/rank-medals'
import type { ConstructedRankSnapshot } from '../../../desktop/contracts/ipc/player-stats'
import { LOCAL_PLAYER_NAME, NameplateView, REMOTE_PLAYER_NAME } from './nameplate-view'
import { NAMEPLATE_PLACEMENTS } from './nameplate-layout'

type Player = OpeningMatchState['players'][number]

const END_TURN_FLIP_DURATION = 0.5
const YOUR_TURN_TIMING = {
  yourTurnGrow: 0.35,
  yourTurnHold: 1,
  yourTurnFadeOut: 0.15
} as const

/** Owned HUD composition for turn controls, mana, deck counts, and tracker. */
export class GameHudView {
  readonly turnLayer = new Container()
  readonly deckInfoLayer = new Container()
  deckInfo: DeckInfoView | null = null
  readonly turnButtonLayer = new Container()
  readonly nameplateLayer = new Container()
  readonly deckTracker: DeckTrackerView
  private nameplates: readonly NameplateView[] = []
  endTurnButton: Button | EndTurnControl | null = null
  private endTurnOutlineTarget: Container | null = null
  private endTurnOutline: AnimatedOutline | null = null
  private endTurnHoverOutlineTarget: Container | null = null
  private endTurnHoverOutline: AnimatedOutline | null = null
  private endTurnHovered = false
  private endTurnHeld = false
  private endTurnHoverSuppressed = false
  private endTurnTexture: Texture | null = null
  private endTurnEnabled = false
  private endTurnBlockedPress = false
  private endTurnExhausted = false
  deckCountLabels: { local: Text; remote: Text } | null = null
  manaLabels: { local: Text; remote: Text } | null = null
  manaLocalTray: ManaTray | null = null
  private lastManaTurnNumber: number | null = null
  private yourTurnFlag: Sprite | null = null
  private yourTurnTimeline: gsap.core.Timeline | null = null

  constructor(
    resolver: CardAssetResolver,
    private readonly animations: Pick<AnimationScope, 'timeline' | 'cancel'>
  ) {
    this.deckTracker = new DeckTrackerView(resolver)
    this.turnLayer.label = 'game.turn-hud'
    this.deckInfoLayer.label = 'game.deck-info-layer'
    this.deckInfoLayer.eventMode = 'none'
    this.turnButtonLayer.label = 'game.turn-button'
    this.nameplateLayer.label = 'game.nameplates'
    this.nameplateLayer.eventMode = 'none'
    this.nameplateLayer.visible = false
    // Keep the HUD container passive so its interactive children (notably the
    // End Turn button) still participate in Pixi hit testing. `none` skips the
    // entire subtree, which makes a rendered/enabled button impossible to
    // click.
    this.turnLayer.eventMode = 'passive'
    this.turnButtonLayer.eventMode = 'passive'
  }

  mount(
    assets: Pick<
      GameAssets,
      | 'endTurn'
      | 'manaAvailable'
      | 'manaSpent'
      | 'manaGlow'
      | 'manaOverload'
      | 'deckInfo'
    >,
    onEndTurn: () => void,
    initialTurnTexture: Texture = assets.endTurn,
    controls3d?: MatchControls3D,
    initialFace: TurnControlFace = 'endTurn'
  ): void {
    this.deckInfo = new DeckInfoView(assets.deckInfo)
    this.deckInfoLayer.addChild(this.deckInfo)
    const createOutlineTarget = (): Container => {
      if (controls3d) {
        const proxy = createEndTurnOutlineProxy()
        applyPlacement(proxy, GAME_BOARD_LAYOUT.endTurnButton)
        return proxy
      }
      const proxy = new Sprite(initialTurnTexture)
      applyAnchoredPlacement(proxy, GAME_BOARD_LAYOUT.endTurnButton)
      return proxy
    }
    this.endTurnOutlineTarget = createOutlineTarget()
    this.endTurnOutlineTarget.eventMode = 'none'
    this.endTurnOutlineTarget.label = 'game.end-turn-exhausted-outline-target'
    this.endTurnOutline = new AnimatedOutline(this.endTurnOutlineTarget, {
      palette: 'green',
      preset: 'end-turn',
      sharedShapeKey: controls3d ? END_TURN_OUTLINE_SHAPE_KEY : undefined
    })
    this.endTurnOutline.setEnabled(false)
    this.turnButtonLayer.addChild(this.endTurnOutlineTarget)

    this.endTurnHoverOutlineTarget = createOutlineTarget()
    this.endTurnHoverOutlineTarget.eventMode = 'none'
    this.endTurnHoverOutlineTarget.label = 'game.end-turn-hover-outline-target'
    this.endTurnHoverOutline = new AnimatedOutline(this.endTurnHoverOutlineTarget, {
      palette: 'white',
      preset: 'end-turn',
      sharedShapeKey: controls3d ? END_TURN_OUTLINE_SHAPE_KEY : undefined
    })
    this.endTurnHoverOutline.setEnabled(false)
    this.turnButtonLayer.addChild(this.endTurnHoverOutlineTarget)

    this.endTurnButton = controls3d
      ? new EndTurnControl(
          controls3d,
          initialTurnTexture,
          initialFace,
          onEndTurn,
          (held) => {
            this.endTurnHeld = held
            this.syncEndTurnOutlines()
          }
        )
      : new Button(initialTurnTexture, {
          highlightOnHover: false,
          pressedScale: 0.9,
          pressedBrightness: 1,
          onClick: onEndTurn
        })
    applyPlacement(this.endTurnButton, GAME_BOARD_LAYOUT.endTurnButton)
    this.endTurnButton.label = 'game.end-turn'
    if (this.endTurnButton instanceof Button)
      this.endTurnButton.setBaseY(GAME_BOARD_LAYOUT.endTurnButton.position.y)
    this.endTurnButton.setEnabled(false)
    this.endTurnButton.on('pointerover', () => {
      this.endTurnHovered = true
      this.syncEndTurnVisualState()
    })
    this.endTurnButton.on('pointerout', () => {
      this.endTurnHovered = false
      this.syncEndTurnVisualState()
    })
    this.turnButtonLayer.addChild(this.endTurnButton)
    this.endTurnTexture = initialTurnTexture

    // Deck card-count labels are intentionally hidden for now.
    // const localCount = this.createHudLabel(GAME_BOARD_LAYOUT.decks.localCount, 34)
    // const remoteCount = this.createHudLabel(GAME_BOARD_LAYOUT.decks.remoteCount, 34)
    // this.deckCountLabels = { local: localCount, remote: remoteCount }
    // this.turnLayer.addChild(localCount, remoteCount)

    const localMana = this.createHudLabel(GAME_BOARD_LAYOUT.mana.localLabel, 30)
    const remoteMana = this.createHudLabel(GAME_BOARD_LAYOUT.mana.remoteLabel, 30)
    this.manaLabels = { local: localMana, remote: remoteMana }
    this.turnLayer.addChild(localMana, remoteMana)

    this.manaLocalTray = new ManaTray(
      assets.manaAvailable,
      assets.manaSpent,
      assets.manaGlow,
      assets.manaOverload,
      GAME_BOARD_LAYOUT.mana.crystals
    )
    this.turnLayer.addChild(this.manaLocalTray)
    this.turnLayer.visible = false
  }

  setEndTurnHoverSuppressed(suppressed: boolean): void {
    if (this.endTurnHoverSuppressed === suppressed) return
    this.endTurnHoverSuppressed = suppressed
    this.syncEndTurnVisualState()
  }

  syncEndTurnButton(
    texture: Texture,
    enabled: boolean,
    exhausted: boolean,
    face: TurnControlFace = 'endTurn',
    allowBlockedPress = false
  ): void {
    this.endTurnTexture = texture
    this.endTurnEnabled = enabled
    this.endTurnBlockedPress = allowBlockedPress
    this.endTurnExhausted = exhausted
    const button = this.endTurnButton
    if (!button) return

    if (button instanceof EndTurnControl) {
      const transition = button.setFace(face, texture)
      this.syncEndTurnVisualState()
      void transition.then(() => {
        if (!button.destroyed) this.syncEndTurnVisualState()
      })
      return
    }
    if (button.sprite.texture === texture && !button.isTextureFlipping()) {
      this.syncEndTurnVisualState()
      return
    }

    // The outline is hidden throughout the flip, so its texture can safely
    // advance to the next face before the button reaches its midpoint.
    this.endTurnOutline?.setEnabled(false)
    this.endTurnHoverOutline?.setEnabled(false)
    if (this.endTurnOutlineTarget instanceof Sprite)
      this.endTurnOutlineTarget.texture = texture
    if (this.endTurnHoverOutlineTarget instanceof Sprite) {
      this.endTurnHoverOutlineTarget.texture = texture
    }
    void button.flipTextureVertically(texture, END_TURN_FLIP_DURATION).then(() => {
      this.syncEndTurnVisualState()
    })
  }

  sync(
    state: OpeningMatchState,
    findPlayer: (state: OpeningMatchState, participantId: PlayerId) => Player,
    ids: { local: PlayerId; remote: PlayerId } | null,
    highlightCost: number | null = null
  ): void {
    if (!ids) return
    const local = findPlayer(state, ids.local)
    const remote = findPlayer(state, ids.remote)
    this.deckInfo?.sync(local, remote)
    if (this.deckCountLabels) {
      this.deckCountLabels.local.text = String(local.deck.length)
      this.deckCountLabels.remote.text = String(remote.deck.length)
    }
    if (this.manaLabels) {
      this.manaLabels.local.text = `${local.mana.available}/${local.mana.maximum}`
      this.manaLabels.remote.text = `${remote.mana.available}/${remote.mana.maximum}`
    }
    this.manaLocalTray?.sync(
      resolveManaCrystalStates(
        // The engine retains temporary mana until the owner's next turn starts.
        state.activePlayerId === ids.local
          ? local.mana
          : { ...local.mana, temporary: 0 },
        highlightCost
      ),
      local.mana.overloadNextTurn,
      this.lastManaTurnNumber !== null &&
        state.turnNumber !== this.lastManaTurnNumber &&
        state.activePlayerId === ids.local
    )
    if (this.manaLocalTray) this.lastManaTurnNumber = state.turnNumber
  }

  toggleDeckTracker(deck: readonly OpeningCard[]): boolean {
    const visible = !this.deckTracker.visible
    this.deckTracker.setVisible(visible)
    if (visible) this.deckTracker.update(deck)
    return visible
  }

  setDeckTracker(
    visibility: 'hidden' | 'local',
    sortMode: DeckTrackerSortMode,
    localDeck: readonly OpeningCard[]
  ): void {
    this.deckTracker.setSortMode(sortMode)
    this.deckTracker.setVisible(visibility === 'local')
    if (this.deckTracker.visible) this.deckTracker.update(localDeck)
  }

  /** Builds the two corner plates; rank is shown only in constructed matches. */
  mountNameplates(config: {
    readonly rank: ConstructedRankSnapshot | null
    readonly showRank: boolean
    readonly medals?: RankMedalTextures
  }): void {
    for (const nameplate of this.nameplates) nameplate.destroy({ children: true })
    const local = new NameplateView({
      placement: NAMEPLATE_PLACEMENTS.local,
      name: LOCAL_PLAYER_NAME,
      ...config
    })
    local.label = 'game.nameplate.local'
    const remote = new NameplateView({
      placement: NAMEPLATE_PLACEMENTS.remote,
      name: REMOTE_PLAYER_NAME,
      ...config
    })
    remote.label = 'game.nameplate.remote'
    this.nameplates = [local, remote]
    this.nameplateLayer.addChild(local, remote)
  }

  setNameplateRank(rank: ConstructedRankSnapshot | null, showRank: boolean): void {
    for (const nameplate of this.nameplates) nameplate.setRank(rank, showRank)
  }

  /**
   * Shows the "Your turn" banner, always centred on the board: it fades in
   * while growing from a small scale up to full size, holds briefly, then fades
   * out. Fire-and-forget — turn flow and draw animations continue underneath
   * it. No sound.
   */
  presentYourTurnFlag(texture: Texture): void {
    this.clearYourTurnFlag()
    const layout = GAME_BOARD_LAYOUT.yourTurnFlag
    const flag = new Sprite(texture)
    applyAnchoredPlacement(flag, layout)
    flag.scale.set(GAME_BOARD_LAYOUT.yourTurnStartScale)
    flag.alpha = 0
    flag.label = 'game.your-turn-flag'
    flag.eventMode = 'none'
    this.turnLayer.addChild(flag)
    this.yourTurnFlag = flag

    const finalScale = layout.scale ?? { x: 1, y: 1 }
    const timeline = this.animations.timeline()
    this.yourTurnTimeline = timeline
    timeline.to(flag, {
      alpha: 1,
      duration: YOUR_TURN_TIMING.yourTurnGrow,
      ease: 'power2.out'
    })
    timeline.to(
      flag.scale,
      {
        x: finalScale.x,
        y: finalScale.y,
        duration: YOUR_TURN_TIMING.yourTurnGrow,
        ease: 'power2.out'
      },
      0
    )
    timeline.to(
      flag,
      {
        alpha: 0,
        duration: YOUR_TURN_TIMING.yourTurnFadeOut,
        ease: 'power2.in'
      },
      YOUR_TURN_TIMING.yourTurnGrow + YOUR_TURN_TIMING.yourTurnHold
    )
    const completed = new Promise<void>((resolve) => {
      timeline.eventCallback('onComplete', resolve)
      timeline.eventCallback('onInterrupt', resolve)
    })
    void completed.then(() => {
      if (this.yourTurnFlag !== flag || flag.destroyed) return
      this.yourTurnTimeline = null
      this.yourTurnFlag = null
      flag.destroy({ children: true })
    })
  }

  private clearYourTurnFlag(): void {
    if (this.yourTurnTimeline) this.animations.cancel(this.yourTurnTimeline)
    this.yourTurnTimeline = null
    this.yourTurnFlag?.destroy({ children: true })
    this.yourTurnFlag = null
  }

  dispose(): void {
    this.endTurnButton?.dispose()
    this.endTurnButton = null
    this.deckInfoLayer.destroy({ children: true })
    this.deckInfo = null
    this.endTurnOutline?.dispose()
    this.endTurnOutline = null
    this.endTurnOutlineTarget = null
    this.endTurnHoverOutline?.dispose()
    this.endTurnHoverOutline = null
    this.endTurnHoverOutlineTarget = null
    this.endTurnTexture = null
    this.deckTracker.dispose()
    this.manaLocalTray?.dispose()
    this.manaLocalTray = null
    this.clearYourTurnFlag()
    this.nameplateLayer.destroy({ children: true })
    this.nameplates = []
    this.turnLayer.destroy({ children: true })
    this.turnButtonLayer.destroy({ children: true })
  }

  private createHudLabel(placement: LayoutPlacement, fontSize: number): Text {
    const label = new Text({
      text: '',
      style: {
        ...outlinedTextStyle('number', fontSize),
        fill: 0xffffff,
        align: 'center'
      }
    })
    applyPlacement(label, placement)
    label.anchor.set(placement.anchor.x, placement.anchor.y)
    label.eventMode = 'none'
    return label
  }

  private syncEndTurnVisualState(): void {
    const button = this.endTurnButton
    if (!button) return
    button.setEnabled(this.endTurnEnabled, this.endTurnBlockedPress)
    this.syncEndTurnOutlines()
  }

  private syncEndTurnOutlines(): void {
    const button = this.endTurnButton
    if (!button) return
    if (
      !this.endTurnEnabled ||
      button.eventMode === 'none' ||
      button.isTextureFlipping()
    ) {
      // Pixi stops hit testing a disabled button, so `pointerout` never fires.
      this.endTurnHovered = false
    }
    if (this.endTurnOutlineTarget instanceof Sprite) {
      this.endTurnOutlineTarget.texture = button.sprite.texture
    }
    if (this.endTurnHoverOutlineTarget instanceof Sprite) {
      this.endTurnHoverOutlineTarget.texture = button.sprite.texture
    }
    const settled =
      button.sprite.texture === this.endTurnTexture &&
      !button.isTextureFlipping() &&
      !this.endTurnHeld &&
      button.eventMode !== 'none'
    this.endTurnOutline?.setEnabled(
      this.endTurnEnabled && this.endTurnExhausted && settled
    )
    this.endTurnHoverOutline?.setEnabled(
      this.endTurnEnabled &&
        this.endTurnHovered &&
        !this.endTurnHoverSuppressed &&
        settled
    )
  }
}

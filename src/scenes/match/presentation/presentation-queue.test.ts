import { MinionLandingCracks, hasMinionLandingCracks } from './minion-landing-cracks'
import { setShadowsEnabled } from '../../../visual-components/effects/shadow-visibility'
import { MinionLandingDust, hasMinionLandingDust } from './minion-landing-dust'
import { WeaponView, type WeaponViewTextures } from '../board/weapon-view'
import * as ShatterEffect from '../../../visual-components/effects/shatter'
import * as ScreenShake from '../combat/screen-shake'
import { CARD_PLAY_LAYOUT } from './card-play-layout'
import { hasSummonGlow, summonPresentationBatch } from './summon-presentation'
import { appendSummonGlow } from './summon-glow'
import { SUMMON_GLOW_LAYOUT } from './summon-glow-layout'
import { returnPresentationBatch } from './return-presentation'
import { PresentationQueue } from './presentation-queue'
import type { MatchVfxPresenter } from './match-vfx-presenter'
import { randomSpellPresentationStates } from './random-spell-presentation'
import type { RemoteCardPlayPreview } from './remote-card-play-preview'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Container,
  Graphics,
  Sprite,
  Texture,
  DOMAdapter,
  RenderTexture,
  PerspectiveMesh,
  type FederatedPointerEvent
} from 'pixi.js'
import { GameMulliganView } from '../game-mulligan-view'
import type { GameHandView } from '../hand/game-hand-view'
import { HAND_PREPARATION_DWELL_MS } from '../hand/game-hand-drag'
import type { GameCardTargeting } from '../targeting/game-card-targeting'
import type { GameCombatPresentation } from '../combat/game-combat-presentation'
import { Button } from '../../../visual-components/controls/button'
import { GameBoardView, type GameBoardViewOptions } from '../board/game-board-view'
import { gsap, AnimationScope } from '../../../visual-components/animation/animations'
import { createMatchScenario } from '../../../game-rules/match/testing/match-scenario-builder'
import { resolveCardPlay } from '../../../game-rules/match/effects/effect-runtime'
import { GameBoardSession } from '../game-board-session'
import type {
  OpeningCard,
  OpeningMatchEvent,
  OpeningMatchState,
  BoardMinion,
  PlayerId
} from '../../../game-rules/match'
import { HeroView } from '../board/hero-view'
import type { GameCardSlot } from '../hand/game-card-slot'
import { TargetGestureController } from '../targeting/target-gesture'
import { asCardId, CARD_CATALOG } from '../../../game-rules/content/cards'
import { boardMinionAbilityMarkers } from '../board/board-ability-markers'
import { GAME_BOARD_LAYOUT } from '../game-scene-layout'
import {
  BOARD_TIMING,
  handEaseOutExpo,
  OPENING_TIMING,
  RESOLUTION_TIMING
} from './game-presentation-timing'
import { DEFAULT_HAND_LAYOUT, layoutHand } from '../hand/hand-layout'
import {
  attachShadow,
  getShadowCaster
} from '../../../visual-components/effects/shadow-caster'
import { layoutBoardRow } from '../board/board-layout'
import type { BoardPositionController } from '../board/board-position-controller'
import type { HandEntry } from '../hand/game-hand-entry'
import type { PlayCardInput } from '../../../game-rules/match'
import { MinionView, type MinionViewTextures } from '../board/minion-view'
import type {
  MinionPreviewPresentation,
  PendingMinionTargetPreview
} from '../targeting/game-card-targeting-types'
import type { CardSelectionOverlay } from './card-selection-overlay'
import { CardDepartureAnimation } from './card-departure-animation'
import { Burn } from '../../../visual-components/effects/burn'
import { CARD_DEPARTURE_LAYOUT } from './card-departure-layout'
import { HandCardPerspectivePool } from '../hand/hand-card-perspective-pool'
import { CardView } from '../../../visual-components/cards/card-view'
import { MATCH_LAYERS, ACTIVE_HAND_CARD_DEPTH } from '../match-layers'
import { DeckInfoView } from '../hud/deck-info-view'
import { DeckStackView } from '../hud/deck-stack-view'
import { MatchHistoryView } from '../history/match-history-view'
import { SecretRevealView, SecretZoneView } from '../board/secret-view'
import { SECRET_LAYOUT } from '../board/secret-layout'
import type { CardAssetResolver } from '../../../visual-components/assets/card-asset-resolver'
import { CardPlayAnimation } from './card-play-animation'
import { createDrawProfileFlight, type DrawCorners } from './card-draw-animation'
import { CARD_DRAW_LAYOUT } from './card-draw-layout'
import { CardMotionVisual } from './card-motion-visual'
import { createCardMotion } from './card-motion'
import { CARD_MOTION_LAYOUT } from './card-motion-layout'
import { CARD_REVEAL_LAYOUT } from './card-reveal-layout'
import { presentDeckAddition } from './deck-addition-presenter'
import { DECK_ADDITION_LAYOUT } from './deck-addition-layout'
import type { DeckAddition } from '../../../game-rules/match'
import type { MinionCardMovement } from '../../../game-rules/match'

vi.mock('../../../visual-components/effects/ghost-mist-particles', () => ({
  createMistParticles: () => ({
    container: new Container(),
    foreground: new Container(),
    refresh: vi.fn(),
    update: vi.fn(),
    destroy() {
      this.container.destroy({ children: true })
      this.foreground.destroy({ children: true })
    }
  })
}))

describe('engine-driven minion card departures', () => {
  function departureSlot(instanceId: string): GameCardSlot {
    const slot = mulliganSlot(instanceId)
    const card = Object.assign(new Container(), {
      plan: { width: 620, cardId: 'basic_bloodfen_raptor' },
      renderedHeight: 900,
      setManaCost: vi.fn(),
      setManaCostColor: vi.fn()
    })
    card.position.set(-310, -900)
    const artwork = new Container()
    artwork.label = 'basic_bloodfen_raptor:card.artwork'
    const image = new Sprite(Texture.WHITE)
    image.scale.set(300)
    artwork.addChild(image)
    artwork.position.set(150, 100)
    card.addChild(artwork)
    slot.addChild(card)
    return Object.assign(slot, {
      card,
      suppressPlayableOutline: vi.fn()
    }) as unknown as GameCardSlot
  }

  function setup() {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      hand: GameHandView
      animationScope: AnimationScope
      boardPositions: BoardPositionController
      cardDepartureAnimation: CardDepartureAnimation
      cardPlayAnimation: CardPlayAnimation
      summonLayer: Container
      remoteBacks: Sprite[]
      remoteBackCount: number
      localMinionViews: readonly MinionView[]
      activeDepartureSlots: Set<GameCardSlot>
      createSlot(card: OpeningCard): Promise<GameCardSlot>
      presentEffectResolved(event: OpeningMatchEvent): Promise<void>
      presentMinionCardMovement(movement: MinionCardMovement): Promise<void>
      presentMinionReturnBatch(movements: readonly MinionCardMovement[]): Promise<void>
      reconcileEffectMovement(state: OpeningMatchState): Promise<void>
      presentDraw(participantId: PlayerId, card: OpeningCard): Promise<void>
      animateSlotToDeck(
        slot: GameCardSlot,
        deck: unknown,
        sequence: number
      ): Promise<void>
    }
    const source = Object.assign(new Container(), {
      instanceId: 'departure-source',
      cardId: asCardId('basic_bloodfen_raptor'),
      ownerId: internal.session.localParticipantId
    }) as unknown as MinionView
    Object.assign(source, {
      shadow: attachShadow(source, { x: -90, y: -120, width: 180, height: 240 })
    })
    const art = new Sprite(Texture.WHITE)
    art.label = 'minion.artwork-image'
    art.anchor.set(0.5)
    art.scale.set(180)
    source.addChild(art)
    internal.boardPositions.insert('local', 0, source)
    source.position.set(850, 670)
    source.scale.set(0.8)
    vi.spyOn(internal, 'createSlot').mockImplementation(async (card) =>
      departureSlot(card.instanceId)
    )
    vi.spyOn(internal.hand, 'configureSlot').mockImplementation(() => undefined)
    const animations: gsap.core.Animation[] = []
    const original = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const timeline = original(vars)
      animations.push(timeline)
      return timeline
    })
    const finish = async (job: Promise<unknown>) => {
      let done = false
      void job.then(() => {
        done = true
      })
      for (let pass = 0; pass < 100 && !done; pass++) {
        for (const animation of animations)
          if (animation.progress() < 1) animation.progress(1)
        await Promise.resolve()
      }
      expect(done).toBe(true)
      await job
    }
    const movement = (
      destination: MinionCardMovement['destination'],
      copy = false,
      count = 1
    ): MinionCardMovement => ({
      sourceInstanceId: source.instanceId!,
      participantId: internal.session.localParticipantId,
      destination,
      copy,
      cards: Array.from({ length: count }, (_, index) => ({
        instanceId: copy ? `departing-copy-${index}` : source.instanceId!,
        cardId: asCardId('basic_bloodfen_raptor'),
        zone: destination
      }))
    })
    return { value, internal, source, animations, finish, movement }
  }

  it('lifts, swaps to an artwork-aligned card, and inserts at the right without a second draw', async () => {
    const { internal, source, animations, finish, movement } = setup()
    const existing = departureSlot('existing')
    internal.hand.layer.addChild(existing)
    internal.hand.append({
      card: { instanceId: 'existing', cardId: asCardId('basic_bloodfen_raptor') },
      slot: existing,
      restTransform: undefined,
      displaced: false
    })
    const cue = movement('hand')
    const job = internal.presentEffectResolved({
      type: 'effect-resolved',
      revision: 1,
      sourceInstanceId: 'arbitrary-source',
      sourceCardId: null,
      controllerId: cue.participantId,
      action: 'future-effect',
      actionPath: 'fixture',
      cardMovement: cue
    })
    for (let pass = 0; pass < 5; pass++) await Promise.resolve()
    const slot = [...internal.activeDepartureSlots][0]
    expect(slot.alpha).toBe(0)
    const start = { x: source.x, y: source.y }
    animations[0].progress(0.5)
    expect(source.destroyed).toBe(true)
    const body = internal.summonLayer.getChildByLabel(
      'game.departing-minion.departure-source'
    )!
    expect(body.y).not.toBe(start.y)
    expect(slot.alpha).toBe(0)
    animations[0].progress(1)
    await Promise.resolve()
    expect(slot.alpha).toBe(1)
    expect(body.visible).toBe(false)
    const cardImage = slot.card.getChildByLabel('basic_bloodfen_raptor:card.artwork')!
      .children[0]
    const cardCenter = cardImage.toGlobal({ x: 0.5, y: 0.5 })
    const minionCenter = body.toGlobal({ x: 0, y: 0 })
    expect(minionCenter.x).toBeCloseTo(cardCenter.x)
    expect(minionCenter.y).toBeCloseTo(cardCenter.y)
    await finish(job)
    expect(internal.hand.entries.map((entry) => entry.card.instanceId)).toEqual([
      'existing',
      'departure-source'
    ])
    expect(slot.parent).toBe(internal.hand.layer)
    expect(internal.activeDepartureSlots.size).toBe(0)
    expect(internal.summonLayer.children).toHaveLength(0)
    const draw = vi.spyOn(internal, 'presentDraw').mockResolvedValue()
    const state = internal.session.getState()
    await internal.reconcileEffectMovement({
      ...state,
      players: state.players.map((player) => ({
        ...player,
        board: [],
        hand:
          player.participantId === cue.participantId
            ? internal.hand.entries.map((entry) => entry.card)
            : []
      })) as unknown as OpeningMatchState['players']
    })
    expect(draw).not.toHaveBeenCalled()
  })

  it('destroys a full-hand return above the board without hand or deck travel', async () => {
    const { internal, source, finish, movement } = setup()
    const destroy = vi.spyOn(internal.cardDepartureAnimation, 'destroyCard')
    const deck = vi.spyOn(internal, 'animateSlotToDeck')
    const hand = vi.spyOn(internal.hand, 'applyLayout')
    await finish(internal.presentMinionCardMovement(movement('discarded')))
    expect(destroy).toHaveBeenCalledTimes(1)
    expect(deck).not.toHaveBeenCalled()
    expect(hand).not.toHaveBeenCalled()
    expect(source.destroyed).toBe(true)
    expect(internal.hand.entries).toHaveLength(0)
    expect(internal.summonLayer.children).toHaveLength(0)
  })

  it('waits for all assets, lifts both rows together, then returns or burns in event order', async () => {
    const { internal, source, animations, finish, movement } = setup()
    const second = Object.assign(new Container(), {
      instanceId: 'second-return',
      cardId: source.cardId,
      ownerId: internal.session.remoteParticipantId
    }) as unknown as MinionView
    Object.assign(second, {
      shadow: attachShadow(second, { x: -90, y: -120, width: 180, height: 240 })
    })
    second.addChild(new Sprite(Texture.WHITE))
    internal.boardPositions.insert('remote', 0, second)
    second.position.set(850, 400)
    let resolveSlot!: (slot: GameCardSlot) => void
    vi.mocked(internal.createSlot).mockImplementation(async (card) => {
      if (card.instanceId === second.instanceId)
        return new Promise((resolve) => {
          resolveSlot = resolve
        })
      return departureSlot(card.instanceId)
    })
    const burn = vi
      .spyOn(internal.cardDepartureAnimation, 'burnCard')
      .mockResolvedValue()
    const layout = vi.spyOn(internal.hand, 'applyLayout')
    const job = internal.presentMinionReturnBatch([
      movement('hand'),
      {
        ...movement('discarded'),
        sourceInstanceId: second.instanceId!,
        participantId: internal.session.remoteParticipantId,
        cards: [{ ...movement('discarded').cards[0], instanceId: second.instanceId! }]
      }
    ])
    for (let pass = 0; pass < 5; pass++) await Promise.resolve()
    expect(animations).toHaveLength(0)
    expect(source.destroyed).toBe(false)
    expect(second.destroyed).toBe(false)
    resolveSlot(departureSlot(second.instanceId!))
    for (let pass = 0; pass < 5; pass++) await Promise.resolve()
    expect(animations).toHaveLength(2)
    expect(burn).not.toHaveBeenCalled()
    for (const animation of [...animations]) animation.progress(1)
    await Promise.resolve()
    expect(source.destroyed).toBe(true)
    expect(second.destroyed).toBe(true)
    expect(burn).not.toHaveBeenCalled()
    expect(layout).not.toHaveBeenCalled()
    await finish(job)
    expect(burn).toHaveBeenCalledOnce()
    expect(burn.mock.calls[0][0].instanceId).toBe(second.instanceId)
    expect(layout).toHaveBeenCalledOnce()
    expect(internal.hand.entries.map((entry) => entry.card.instanceId)).toEqual([
      source.instanceId
    ])
    expect(internal.activeDepartureSlots.size).toBe(0)
  })

  it('uses the burn path for a single full-hand return after materialization', async () => {
    const { internal, finish, movement } = setup()
    const burn = vi
      .spyOn(internal.cardDepartureAnimation, 'burnCard')
      .mockImplementation(async (slot) => {
        expect(slot.alpha).toBe(1)
        expect(
          internal.summonLayer.getChildByLabel('game.departing-minion.departure-source')
        ).toBeNull()
      })
    await finish(
      internal.presentEffectResolved({
        type: 'effect-resolved',
        action: 'return-to-hand',
        revision: 1,
        sourceInstanceId: 'sap',
        sourceCardId: null,
        controllerId: internal.session.localParticipantId,
        actionPath: 'cast.0',
        cardMovement: movement('discarded')
      })
    )
    expect(burn).toHaveBeenCalledOnce()
    expect(internal.hand.entries).toHaveLength(0)
  })

  it.each(['local', 'remote'] as const)(
    'reserves stable positions for multiple %s returns',
    async (side) => {
      const { internal, source, finish, movement } = setup()
      const second = Object.assign(new Container(), {
        instanceId: 'second-return',
        cardId: source.cardId,
        ownerId: source.ownerId
      }) as unknown as MinionView
      Object.assign(second, {
        shadow: attachShadow(second, { x: -90, y: -120, width: 180, height: 240 })
      })
      second.addChild(new Sprite(Texture.WHITE))
      internal.boardPositions.insert('local', 1, second)
      const participantId =
        side === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId
      const first = { ...movement('hand'), participantId }
      const count = internal.remoteBackCount
      const layout = vi.spyOn(internal.hand, 'applyLayout')
      await finish(
        internal.presentMinionReturnBatch([
          first,
          {
            ...first,
            sourceInstanceId: second.instanceId!,
            cards: [{ ...first.cards[0], instanceId: second.instanceId! }]
          }
        ])
      )
      if (side === 'local') {
        expect(layout).toHaveBeenCalledOnce()
        expect(internal.hand.entries.map((entry) => entry.card.instanceId)).toEqual([
          source.instanceId,
          second.instanceId
        ])
      } else {
        expect(internal.remoteBackCount).toBe(count + 2)
        expect(internal.remoteBacks[count].x).not.toBe(
          internal.remoteBacks[count + 1].x
        )
        expect(
          internal.remoteBacks.slice(count).every((back) => back.alpha === 1)
        ).toBe(true)
        expect(layout).not.toHaveBeenCalled()
      }
      expect(internal.activeDepartureSlots.size).toBe(0)
    }
  )

  it.each([false, true])(
    'cleans the burn filter and shadow on completion or interruption (%s)',
    async (interrupt) => {
      const { value, internal, animations, finish } = setup()
      vi.stubGlobal('document', {
        createElement: () => ({
          getContext: () => ({
            createLinearGradient: () => ({ addColorStop: vi.fn() }),
            fillRect: vi.fn()
          })
        })
      })
      const gradient = RenderTexture.create({ width: 256, height: 1 })
      vi.spyOn(Texture, 'from').mockReturnValue(gradient)
      const destroy = vi.spyOn(Burn.prototype, 'destroy')
      const slot = departureSlot('burning')
      const visual = slot.shadow.visual
      internal.summonLayer.addChild(slot)
      const job = internal.cardDepartureAnimation.burnCard(slot, Texture.WHITE)
      expect(slot.card.filters).toHaveLength(1)
      expect(slot.shadow.visual.visible).toBe(false)
      expect(animations[0].duration()).toBe(CARD_DRAW_LAYOUT.localReveal.burnDuration)
      if (interrupt) {
        animations[0].progress(0.5)
        value.dispose()
        await job
      } else {
        await finish(job)
        expect(slot.card.filters ?? []).toHaveLength(0)
        expect(slot.shadow.visual).toBe(visual)
      }
      expect(destroy).toHaveBeenCalledOnce()
    }
  )

  it('batches both owners and overflow, but stops at a different action or trigger', () => {
    const { internal, movement } = setup()
    const first: OpeningMatchEvent = {
      type: 'effect-resolved',
      action: 'return-to-hand',
      revision: 1,
      sourceInstanceId: 'vanish',
      sourceCardId: null,
      controllerId: internal.session.localParticipantId,
      actionPath: 'cast.0',
      cardMovement: movement('hand')
    }
    const second: OpeningMatchEvent = {
      ...first,
      cardMovement: {
        ...movement('discarded'),
        participantId: internal.session.remoteParticipantId
      }
    }
    expect(returnPresentationBatch([first, second], 0)).toEqual([first, second])
    for (const changed of [
      { action: 'damage' },
      { actionPath: 'cast.1' },
      { revision: 2 },
      { sourceInstanceId: 'another-cast' }
    ]) {
      expect(
        returnPresentationBatch([first, { ...second, ...changed }, second], 0)
      ).toEqual([first])
    }
  })

  it('groups real Vanish events across history records and preserves partial hand overflow', () => {
    const scenario = createMatchScenario({ cardId: 'basic_vanish' })
    scenario.confirmBothMulligans()
    const active = scenario.match.getState().activePlayerId!
    const opponent = scenario.participants.find((id) => id !== active)!
    const dispatch = (command: Parameters<typeof scenario.match.dispatch>[0]) => {
      const result = scenario.match.dispatch(command)
      expect(result.accepted).toBe(true)
      return result
    }
    dispatch({
      type: 'dev-set-mana',
      participantId: active,
      available: 10,
      maximum: 10
    })
    dispatch({ type: 'dev-clear-zone', participantId: opponent, zone: 'hand' })
    for (let index = 0; index < 9; index++)
      dispatch({
        type: 'dev-add-card',
        participantId: opponent,
        cardId: 'basic_acidic_swamp_ooze'
      })
    for (const participantId of scenario.participants)
      for (let index = 0; index < 2; index++)
        dispatch({
          type: 'dev-summon-minion',
          participantId,
          cardId: 'basic_acidic_swamp_ooze'
        })
    const spell = scenario.match
      .getState()
      .players.find((player) => player.participantId === active)!
      .hand.find((card) => card.cardId === 'basic_vanish')!
    const result = dispatch({
      type: 'play-card',
      participantId: active,
      cardInstanceId: spell.instanceId
    })
    if (!result.accepted) return
    const start = result.events.findIndex(
      (event) => event.type === 'effect-resolved' && event.action === 'return-to-hand'
    )
    const batch = returnPresentationBatch(result.events, start)
    expect(batch).toHaveLength(4)
    expect(
      batch.filter((event) => event.cardMovement.destination === 'discarded')
    ).toHaveLength(1)
    expect(new Set(batch.map((event) => event.cardMovement.participantId)).size).toBe(2)
    expect(result.state.players.every((player) => player.board.length === 0)).toBe(true)
  })

  it('releases every return slot when the scene is disposed during materialization', async () => {
    const { value, internal, animations, movement } = setup()
    const job = internal.presentMinionReturnBatch([movement('hand')])
    for (let pass = 0; pass < 5; pass++) await Promise.resolve()
    animations[0].progress(1)
    await Promise.resolve()
    const slots = [...internal.activeDepartureSlots]
    expect(slots).toHaveLength(1)
    value.dispose()
    await job
    expect(slots.every((slot) => slot.destroyed)).toBe(true)
    expect(internal.activeDepartureSlots.size).toBe(0)
  })

  it.each([false, true])(
    'uses the destination deck and keeps only copied sources (copy=%s)',
    async (copy) => {
      const { internal, source, finish, movement } = setup()
      const pose = { x: source.x, y: source.y, scale: source.scale.x }
      const materialize = vi.spyOn(internal.cardDepartureAnimation, 'materialize')
      const deck = vi.spyOn(internal, 'animateSlotToDeck')
      const cue = {
        ...movement('deck', copy, copy ? 3 : 1),
        participantId: internal.session.remoteParticipantId
      }
      await finish(internal.presentMinionCardMovement(cue))
      expect(deck).toHaveBeenCalledTimes(cue.cards.length)
      for (const [index, call] of deck.mock.calls.entries()) {
        expect(call[1]).toBe(GAME_BOARD_LAYOUT.decks.remote)
        expect(materialize.mock.calls[index][3]).toBe(
          copy ? index * CARD_DEPARTURE_LAYOUT.copyStagger : 0
        )
        expect(call[0].destroyed).toBe(true)
      }
      expect(source.destroyed).toBe(!copy)
      if (copy)
        expect({ x: source.x, y: source.y, scale: source.scale.x }).toEqual(pose)
      expect(internal.activeDepartureSlots.size).toBe(0)
    }
  )

  it('turns a public returning minion into a back in the opponent hand', async () => {
    const { internal, finish, movement } = setup()
    const count = internal.remoteBackCount
    await finish(
      internal.presentMinionCardMovement({
        ...movement('hand'),
        participantId: internal.session.remoteParticipantId
      })
    )
    expect(internal.remoteBackCount).toBe(count + 1)
    expect(internal.remoteBacks[count].alpha).toBe(1)
    expect(internal.hand.entries).toHaveLength(0)
    expect(internal.activeDepartureSlots.size).toBe(0)
  })

  it('cleans up an interrupted lift and releases the awaiting presentation', async () => {
    const { value, internal, animations, movement } = setup()
    const job = internal.presentMinionCardMovement(movement('deck', true, 3))
    for (let pass = 0; pass < 10; pass++) await Promise.resolve()
    for (const animation of animations) animation.progress(0.4)
    const slots = [...internal.activeDepartureSlots]
    expect(slots).toHaveLength(3)
    value.dispose()
    await job
    expect(slots.every((slot) => slot.destroyed)).toBe(true)
    expect(internal.activeDepartureSlots.size).toBe(0)
  })

  it('destroys cards whose artwork finishes loading after disposal', async () => {
    const { value, internal, movement } = setup()
    let complete!: (slot: GameCardSlot) => void
    vi.mocked(internal.createSlot).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve
        })
    )
    const job = internal.presentMinionCardMovement(movement('hand'))
    value.dispose()
    const slot = departureSlot('late-card')
    complete(slot)
    await job
    expect(slot.destroyed).toBe(true)
  })

  it('retains the replaced hand slot for generic board/hand swaps', async () => {
    const { internal, finish, movement } = setup()
    const replaced = departureSlot('replaced')
    const last = departureSlot('last')
    for (const slot of [replaced, last]) {
      internal.hand.layer.addChild(slot)
      internal.hand.append({
        card: {
          instanceId: slot.instanceId,
          cardId: asCardId('basic_bloodfen_raptor')
        },
        slot,
        restTransform: undefined,
        displaced: false
      })
    }
    await finish(
      internal.presentMinionCardMovement({
        ...movement('hand'),
        replacedHandCard: {
          participantId: internal.session.localParticipantId,
          instanceId: 'replaced'
        },
        handIndex: 0
      })
    )
    expect(replaced.destroyed).toBe(true)
    expect(internal.hand.entries.map((entry) => entry.card.instanceId)).toEqual([
      'departure-source',
      'last'
    ])
  })
})

function mulliganSlot(instanceId: string): GameCardSlot {
  const slot = new Container()
  return Object.assign(slot, {
    card: {
      createAppearanceSnapshot: vi.fn(() =>
        RenderTexture.create({ width: 620, height: 900 })
      )
    },
    shadow: attachShadow(
      slot,
      { x: 0, y: 0, width: 620, height: 900 },
      {
        restingScale: DEFAULT_HAND_LAYOUT.cardScale
      }
    ),
    instanceId,
    setSelected: vi.fn(),
    setPlayableOutlineEnabled: vi.fn(),
    setTradeableOutlineEnabled: vi.fn(),
    isTradeableOutlineEnabled: () => false,
    setPlayableOutlineEnhanced: vi.fn(),
    setMulliganInteractionEnabled: vi.fn(),
    prepareCardReplacement: vi.fn(),
    flipToCardReplacement: vi.fn().mockResolvedValue(undefined),
    disposePlayableOutline: vi.fn()
  }) as unknown as GameCardSlot
}

const boards: GameBoardView[] = []

describe('match layer and inspection contract', () => {
  it.each(['choice', 'confirm', 'announcement', 'waiting'])(
    'contains the %s disappearance below hands and restores its control on reuse',
    (kind) => {
      type Aura = {
        setEnabled(enabled: boolean): void
        disappearance: gsap.core.Tween | null
      }
      const value = board()
      value.position.set(17, 23)
      const view = value as unknown as {
        modalExitLayer: Container
        hand: GameHandView
        cardSelectionOverlay: CardSelectionOverlay
        mulligan: GameMulliganView
      }
      // Private component fields are inspected only in this lifecycle regression.
      const choice = view.cardSelectionOverlay as unknown as {
        visible: boolean
        toggle: Container
        toggleOutline: Aura
        clear(): void
      }
      const mulligan = view.mulligan as unknown as {
        createLayer(): void
        createControls(): void
        beginConfirmation(slots: readonly GameCardSlot[]): unknown
        showConfirmed(waiting: boolean): void
        disappearControls(): void
        layer: Container
        confirmButton: Container
        announcement: Container
        opponentStillChoosing: Container
        confirmMulliganOutline: Aura
        mulliganAnnouncementOutline: Aura
        opponentStillChoosingOutline: Aura
      }
      mulligan.createLayer()
      mulligan.createControls()
      const [control, aura] =
        kind === 'choice'
          ? [choice.toggle, choice.toggleOutline]
          : kind === 'confirm'
            ? [mulligan.confirmButton, mulligan.confirmMulliganOutline]
            : kind === 'announcement'
              ? [mulligan.announcement, mulligan.mulliganAnnouncementOutline]
              : [mulligan.opponentStillChoosing, mulligan.opponentStillChoosingOutline]
      choice.visible = true
      aura.setEnabled(true)
      const parent = control.parent
      const position = control.getGlobalPosition().clone()
      if (kind === 'choice') choice.clear()
      else if (kind === 'confirm') mulligan.beginConfirmation([])
      else if (kind === 'announcement') mulligan.showConfirmed(false)
      else mulligan.disappearControls()
      const exit = control.parent!
      expect(exit.parent).toBe(view.modalExitLayer)
      expect(control.getGlobalPosition()).toEqual(position)
      expect(exit.eventMode).toBe('none')
      expect(exit.interactiveChildren).toBe(false)
      expect(view.modalExitLayer.zIndex).toBeLessThan(view.hand.layer.zIndex)
      expect(view.modalExitLayer.zIndex).toBeLessThan(MATCH_LAYERS.selection)
      expect(aura.disappearance!.duration()).toBe(1.8)
      aura.setEnabled(true)
      expect(control.parent).toBe(parent)
      expect(control.getGlobalPosition()).toEqual(position)
      expect(exit.destroyed).toBe(true)
      // Dismissal can also animate the announcement; finish concurrent exits.
      for (const effect of [
        choice.toggleOutline,
        mulligan.confirmMulliganOutline,
        mulligan.mulliganAnnouncementOutline,
        mulligan.opponentStillChoosingOutline
      ])
        effect.disappearance?.progress(1)
      expect(view.modalExitLayer.children).toHaveLength(0)
    }
  )

  function layers() {
    return board() as unknown as {
      gameplayLayer: Container
      travelLayer: Container
      hand: GameHandView
      cardSelectionOverlay: CardSelectionOverlay
      heroPowerTargeting: boolean
      selectedCombatView: Container | null
      cardPlay: GameCardTargeting
      historyView: MatchHistoryView | null
      hud: { deckInfo: DeckInfoView | null }
      mountMatchLayers(): void
      syncPassiveInspection(): void
      setHistoryBoardDesaturated(active: boolean): void
    }
  }

  it('keeps every ordinary presentation below hands and modal choices above them', () => {
    const view = layers()
    // Opening transport is the explicit exception until the mulligan finishes.
    expect(view.travelLayer.zIndex).toBe(MATCH_LAYERS.mulliganTravel)
    view.travelLayer.zIndex = MATCH_LAYERS.travel
    view.gameplayLayer.sortChildren()
    for (const child of view.gameplayLayer.children) {
      if (child.zIndex < MATCH_LAYERS.remoteHand)
        expect(view.gameplayLayer.getChildIndex(child)).toBeLessThan(
          view.gameplayLayer.getChildIndex(view.hand.layer)
        )
    }
    expect(view.cardSelectionOverlay.zIndex).toBeGreaterThan(view.hand.layer.zIndex)
    expect(view.cardPlay.cardChoiceLayer.zIndex).toBeGreaterThan(view.hand.layer.zIndex)
  })

  it.each(['hover', 'drag', 'return', 'card', 'hero-power', 'combat'])(
    'closes passive inspection during %s ownership and restores eligibility afterward',
    (kind) => {
      const view = layers()
      const history = new MatchHistoryView(
        new Proxy({}, { get: () => Texture.WHITE }) as ConstructorParameters<
          typeof MatchHistoryView
        >[0],
        'local',
        vi.fn()
      )
      view.historyView = history
      view.gameplayLayer.addChild(history, history.rail)
      const deckInfo = new DeckInfoView(Texture.WHITE)
      view.hud.deckInfo = deckInfo
      view.gameplayLayer.addChild(deckInfo)
      deckInfo.show('local', new Sprite(Texture.WHITE))
      if (kind === 'hover')
        vi.spyOn(view.hand, 'hoveredSlot', 'get').mockReturnValue(
          mulliganSlot('hovered')
        )
      if (kind === 'drag') vi.spyOn(view.hand.drag, 'index', 'get').mockReturnValue(0)
      if (kind === 'return')
        vi.spyOn(view.hand.drag, 'returning', 'get').mockReturnValue(true)
      if (kind === 'card')
        vi.spyOn(view.cardPlay, 'current', 'get').mockReturnValue({} as never)
      if (kind === 'hero-power') view.heroPowerTargeting = true
      if (kind === 'combat') view.selectedCombatView = new Container()
      view.syncPassiveInspection()
      expect(deckInfo.visible).toBe(false)
      expect(history.rail.eventMode).toBe('none')
      deckInfo.show('local', new Sprite(Texture.WHITE))
      expect(deckInfo.visible).toBe(false)
      vi.restoreAllMocks()
      view.heroPowerTargeting = false
      view.selectedCombatView = null
      view.syncPassiveInspection()
      expect(history.rail.eventMode).toBe('static')
      deckInfo.show('local', new Sprite(Texture.WHITE))
      expect(deckInfo.visible).toBe(true)
    }
  )

  it('keeps the history rail at its declared depth throughout desaturation', () => {
    const view = layers()
    const history = new MatchHistoryView(
      new Proxy({}, { get: () => Texture.WHITE }) as ConstructorParameters<
        typeof MatchHistoryView
      >[0],
      'local',
      (active) => view.setHistoryBoardDesaturated(active)
    )
    view.historyView = history
    history.rail.zIndex = MATCH_LAYERS.historyRail
    history.zIndex = MATCH_LAYERS.historyPreview
    view.gameplayLayer.addChild(history, history.rail)
    view.setHistoryBoardDesaturated(true)
    expect(history.rail.parent).toBe(view.gameplayLayer)
    expect(history.rail.zIndex).toBe(MATCH_LAYERS.historyRail)
    expect(history.rail.filters ?? []).toHaveLength(0)
    expect(view.hand.layer.filters).toHaveLength(1)
    view.setHistoryBoardDesaturated(false)
    expect(history.rail.parent).toBe(view.gameplayLayer)
    expect(view.hand.layer.filters ?? []).toHaveLength(0)
  })

  it('keeps a returning card above the hand until its animation completes', async () => {
    const view = layers()
    const slot = mulliganSlot('return-depth')
    const rest = layoutHand(1)[0]!
    view.hand.append({
      card: { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') },
      slot,
      restTransform: rest,
      displaced: true
    })
    view.hand.layer.addChild(slot)
    slot.zIndex = ACTIVE_HAND_CARD_DEPTH
    const returning = view.hand.animateSlotToHand(slot, rest, 0, 1, 1)
    expect(slot.zIndex).toBe(ACTIVE_HAND_CARD_DEPTH)
    gsap.getTweensOf(slot)[0]!.parent!.progress(1)
    await returning
    expect(slot.zIndex).toBe(rest.zIndex)
  })

  it('limits hover to the resting hand zone even over enlarged card artwork', () => {
    const view = layers()
    const slot = mulliganSlot('hover-hit')
    slot.addChild(new Graphics().rect(-100, -150, 200, 300).fill(0xffffff))
    slot.position.set(960, 400)
    view.hand.layer.addChild(slot)
    view.hand.append({
      card: { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') },
      slot,
      restTransform: layoutHand(1)[0],
      displaced: true
    })
    view.hand.activate()
    view.hand.hoverForBenchmark(slot)
    expect(view.hand.layer.hitArea!.contains(960, 400)).toBe(false)
    const rest = view.hand.restTransforms[0]!
    expect(view.hand.layer.hitArea!.contains(rest.x, 1000)).toBe(true)
    view.hand.layer.emit('pointermove', {
      getLocalPosition: () => ({ x: 960, y: 400 })
    } as unknown as FederatedPointerEvent)
    expect(view.hand.hoveredSlot).toBeNull()
    view.hand.layer.emit('pointermove', {
      getLocalPosition: () => ({ x: rest.x, y: 1000 })
    } as unknown as FederatedPointerEvent)
    expect(view.hand.hoveredSlot).toBe(slot)
  })

  it('blocks inspection for visible choices but permits the explicit board view', () => {
    const view = layers()
    const history = new MatchHistoryView(
      new Proxy({}, { get: () => Texture.WHITE }) as ConstructorParameters<
        typeof MatchHistoryView
      >[0],
      'local',
      vi.fn()
    )
    view.historyView = history
    view.gameplayLayer.addChild(history)
    view.cardSelectionOverlay.visible = true
    Object.assign(view.cardSelectionOverlay, { boardVisible: false })
    view.syncPassiveInspection()
    expect(history.rail.eventMode).toBe('none')
    Object.assign(view.cardSelectionOverlay, { boardVisible: true })
    view.syncPassiveInspection()
    expect(history.rail.eventMode).toBe('static')
    view.heroPowerTargeting = true
    view.syncPassiveInspection()
    expect(history.rail.eventMode).toBe('none')
    view.heroPowerTargeting = false
  })

  it.each(['opening', 'mulligan'])(
    'blocks inspection during %s presentation',
    (kind) => {
      const value = board()
      const view = value as unknown as {
        openingLayer: Container
        mulligan: GameMulliganView
        isPassiveInspectionEnabled(): boolean
      }
      if (kind === 'opening') view.openingLayer.addChild(new Container())
      else {
        const dimmer = new Container()
        dimmer.label = 'game.mulligan.dark-overlay'
        view.mulligan.layer.addChild(dimmer)
      }
      expect(view.isPassiveInspectionEnabled()).toBe(false)
      if (kind === 'opening') view.openingLayer.visible = false
      else view.mulligan.layer.visible = false
      expect(view.isPassiveInspectionEnabled()).toBe(true)
    }
  )
})

function board(options: Partial<GameBoardViewOptions> = {}) {
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    location: { search: '' }
  })
  vi.spyOn(DOMAdapter.get(), 'createCanvas').mockReturnValue({
    getContext: () => null
  } as unknown as HTMLCanvasElement)
  const scenario = createMatchScenario()
  const assets = new Proxy({}, { get: () => Texture.WHITE })
  const value = new GameBoardView({
    gameAssets: assets,
    heroAssets: assets,
    renderer: {
      canvas: {
        parentElement: null,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 })
      },
      width: 1920,
      height: 1080,
      resolution: 1,
      screen: { width: 1920, height: 1080 },
      render: vi.fn(),
      generateTexture: () => RenderTexture.create({ width: 620, height: 900 })
    },
    route: { setup: scenario.setup },
    decks: scenario.decks,
    ...options
  } as unknown as GameBoardViewOptions)
  Object.assign(value, { session: new GameBoardSession(scenario) })
  boards.push(value)
  return value
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const value of boards.splice(0)) if (!value.destroyed) value.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('minion identity decorations', () => {
  it.each(['local', 'remote'] as const)(
    'refreshes legendary decorations on a reused %s board view',
    async (side) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        resolver: CardAssetResolver
        insertLocalMinionView(position: number, view: MinionView): void
        insertRemoteMinionView(position: number, view: MinionView): void
        syncBoardMinionPresentation(state: OpeningMatchState): void
      }
      vi.spyOn(internal.resolver, 'loadArtwork').mockResolvedValue(Texture.WHITE)
      const state = internal.session.getState()
      const owner =
        side === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId
      const definition = CARD_CATALOG.require('classic_tirion_fordring')
      const minion: BoardMinion = {
        instanceId: 'transformed-minion',
        cardId: definition.id,
        attack: 6,
        health: 6,
        maxHealth: 6,
        keywords: definition.keywords,
        summonedOnTurn: 1,
        lastAttackedOnTurn: null
      }
      const view = await MinionView.create(
        {
          label: 'identity-regression',
          attack: 6,
          health: 6,
          maxHealth: 6,
          legendary: true,
          frozen: false,
          ...boardMinionAbilityMarkers(minion, definition, state.turnNumber)
        },
        new Proxy({} as MinionViewTextures, { get: () => Texture.WHITE }),
        Texture.WHITE
      )
      view.instanceId = minion.instanceId
      view.cardId = definition.id
      view.ownerId = owner
      if (side === 'local') internal.insertLocalMinionView(0, view)
      else internal.insertRemoteMinionView(0, view)
      const sync = (current: BoardMinion) =>
        internal.syncBoardMinionPresentation({
          ...state,
          players: [
            state.players[0].participantId === owner
              ? { ...state.players[0], board: [current] }
              : state.players[0],
            state.players[1].participantId === owner
              ? { ...state.players[1], board: [current] }
              : state.players[1]
          ]
        })
      const legendary = view.getChildByLabel('minion.frame-legendary')!
      const taunt = view.getChildByLabel('minion.taunt')!
      sync({ ...minion, dormant: true })
      expect(legendary.visible || taunt.visible).toBe(false)
      sync(minion)
      expect(legendary.visible && taunt.visible).toBe(true)
      sync({
        ...minion,
        cardId: asCardId('basic_sheep'),
        keywords: [],
        attack: 1,
        health: 1,
        maxHealth: 1
      })
      expect(view.cardId).toBe('basic_sheep')
      expect(legendary.visible || taunt.visible).toBe(false)
      sync({ ...minion, dormant: true })
      expect(legendary.visible || taunt.visible).toBe(false)
      sync(minion)
      expect(legendary.visible && taunt.visible).toBe(true)
    }
  )
})

describe('opponent-turn hand pickup', () => {
  function setup() {
    const value = board()
    const view = value as unknown as {
      session: GameBoardSession
      hand: GameHandView
      targetGestures: TargetGestureController<unknown>
      onHandPointerDown(event: FederatedPointerEvent): void
      handleWindowPointerDown(event: PointerEvent): void
      handleWindowPointerUp(event: PointerEvent): void
      localManaHighlightCost(): number | null
      shakeCard(index: number): void
    }
    for (const player of view.session.getState().players) {
      view.session.dispatch({
        type: 'confirm-mulligan',
        participantId: player.participantId,
        replaceInstanceIds: []
      })
    }
    if (view.session.getState().activePlayerId === view.session.localParticipantId) {
      view.session.dispatch({
        type: 'end-turn',
        participantId: view.session.localParticipantId
      })
    }
    const local = view.session
      .getState()
      .players.find(
        (player) => player.participantId === view.session.localParticipantId
      )!
    const card = Object.assign(new Container(), {
      plan: { width: 620, template: 'minion' },
      renderedHeight: 900,
      createAppearanceSnapshot: vi.fn(() =>
        RenderTexture.create({ width: 620, height: 900 })
      ),
      flushAppearanceSnapshot: vi.fn()
    })
    card.addChild(new Sprite(Texture.WHITE))
    const slot = Object.assign(mulliganSlot(local.hand[0]!.instanceId), {
      card,
      playableOutlineTexture: Texture.WHITE,
      suppressPlayableOutline: vi.fn(),
      isPlayableOutlineEnabled: () => false,
      getPlayableOutlinePalette: () => 'green',
      getPlayableOutlineTuning: () => undefined,
      getPlayableOutlinePreset: () => 'card'
    })
    slot.addChild(card)
    const rest = layoutHand(1)[0]!
    slot.position.set(rest.x, rest.y)
    slot.scale.set(rest.scale)
    const entry: HandEntry = {
      card: local.hand[0]!,
      slot,
      restTransform: rest,
      displaced: false
    }
    view.hand.append(entry)
    view.hand.layer.addChild(slot)
    view.hand.drag.activate()
    const point = { x: rest.x, y: rest.y - 40 }
    const pick = () =>
      view.onHandPointerDown({
        button: 0,
        pointerId: 1,
        getLocalPosition: () => point
      } as unknown as FederatedPointerEvent)
    const shake = vi.spyOn(view, 'shakeCard')
    const dispatch = vi.spyOn(view.session, 'dispatch')
    const target = vi.spyOn(view.targetGestures, 'begin')
    const finishReturn = async () => {
      gsap.getTweensOf(slot)[0]!.parent!.progress(1)
      await Promise.resolve()
      expect(view.hand.drag.index).toBeNull()
    }
    return {
      value,
      view,
      slot,
      entry,
      point,
      pick,
      shake,
      dispatch,
      target,
      finishReturn
    }
  }

  it('picks up, follows the pointer, and returns at the playfield before release', async () => {
    const { view, slot, point, pick, shake, dispatch, target, finishReturn } = setup()
    pick()
    expect(view.hand.drag.cosmetic).toBe(true)
    expect(shake).not.toHaveBeenCalled()
    view.hand.drag.flushPointer({ x: point.x + 80, y: point.y }, 1)
    view.hand.drag.update(16)
    expect(view.hand.drag.pointer?.x).toBe(point.x + 80)
    expect(view.localManaHighlightCost()).toBeNull()
    const drop = GAME_BOARD_LAYOUT.cardPlay.localDropZone
    // An unrelated pointer cannot move or cancel the held card.
    view.hand.drag.flushPointer({ x: drop.x + 10, y: drop.y + 10 }, 2)
    expect(view.hand.drag.returning).toBe(false)
    view.hand.drag.flushPointer({ x: drop.x + 10, y: drop.y + 10 }, 1)
    expect(view.hand.drag.returning).toBe(true)
    expect(view.hand.drag.pointer).toBeNull()
    expect(dispatch).not.toHaveBeenCalled()
    expect(target).not.toHaveBeenCalled()
    await finishReturn()
    expect(slot.suppressPlayableOutline).toHaveBeenLastCalledWith(false)
  })

  it.each(['release', 'outside', 'click', 'right-click'] as const)(
    'cancels cosmetic pickup on %s',
    async (action) => {
      const { view, point, pick, dispatch, finishReturn } = setup()
      pick()
      const event = (x: number, y: number) =>
        ({
          button: 0,
          pointerId: 1,
          clientX: x,
          clientY: y,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        }) as unknown as PointerEvent
      // A stationary first release keeps click-to-hold active.
      view.handleWindowPointerUp(event(point.x, point.y))
      expect(view.hand.drag.returning).toBe(false)
      if (action === 'click') view.handleWindowPointerDown(event(point.x, point.y))
      else if (action === 'right-click')
        view.handleWindowPointerDown({ ...event(point.x, point.y), button: 2 })
      else
        view.handleWindowPointerUp(
          event(action === 'outside' ? -50 : point.x + 50, point.y)
        )
      expect(view.hand.drag.returning).toBe(true)
      expect(dispatch).not.toHaveBeenCalled()
      await finishReturn()
    }
  )

  it('returns on turn change without making the held card playable', async () => {
    const { view, pick, dispatch, target, finishReturn } = setup()
    pick()
    const result = view.session.dispatch({
      type: 'end-turn',
      participantId: view.session.remoteParticipantId
    })
    expect(result.accepted).toBe(true)
    dispatch.mockClear()
    view.hand.drag.update(16)
    expect(view.hand.drag.returning).toBe(true)
    expect(view.localManaHighlightCost()).toBeNull()
    expect(dispatch).not.toHaveBeenCalled()
    expect(target).not.toHaveBeenCalled()
    await finishReturn()
  })

  it.each(['before', 'during'] as const)(
    'settles into the updated fan when a draw occurs %s automatic return',
    async (drawTiming) => {
      const { view, slot, entry, pick, target, dispatch } = setup()
      pick()
      view.hand.drag.update(16)
      const draw = () => {
        const neighbor = mulliganSlot('drawn-neighbor')
        view.hand.layer.addChild(neighbor)
        view.hand.append({
          ...entry,
          slot: neighbor,
          card: { ...entry.card, instanceId: 'drawn-neighbor' },
          displaced: false
        })
        return view.hand.applyLayout({
          positionDuration: OPENING_TIMING.cardDeal,
          scaleDuration: OPENING_TIMING.cardDeal,
          preserveHover: true
        })
      }
      let layout: Promise<void> | undefined
      if (drawTiming === 'before') {
        const heldPose = { x: slot.x, y: slot.y, scale: slot.scale.x }
        await draw()
        expect({ x: slot.x, y: slot.y, scale: slot.scale.x }).toEqual(heldPose)
        expect(view.hand.drag.returning).toBe(false)
        view.hand.drag.flushPointer({ x: slot.x + 50, y: slot.y }, 1)
        view.hand.drag.update(16)
        expect(slot.x).not.toBe(heldPose.x)
      }
      view.session.dispatch({
        type: 'end-turn',
        participantId: view.session.remoteParticipantId
      })
      dispatch.mockClear()
      view.hand.drag.update(16)
      expect(view.hand.drag.returning).toBe(true)
      if (drawTiming === 'during') {
        gsap.getTweensOf(slot)[0]!.parent!.progress(0.5)
        layout = draw()
      }
      for (const tween of gsap.getTweensOf(slot)) tween.parent!.progress(1)
      await Promise.resolve()
      await Promise.resolve()
      await layout
      const rest = layoutHand(2)[0]!
      expect(slot.x).toBeCloseTo(rest.x)
      expect(slot.y).toBeCloseTo(rest.y)
      expect(slot.rotation).toBeCloseTo(rest.rotation)
      expect(slot.scale.x).toBeCloseTo(rest.scale)
      expect(slot.scale.y).toBeCloseTo(rest.scale)
      expect(slot.zIndex).toBe(rest.zIndex)
      expect(view.hand.drag.index).toBeNull()
      expect(view.hand.drag.returning).toBe(false)
      expect(slot.card.visible).toBe(true)
      expect(slot.children.some((child) => child instanceof PerspectiveMesh)).toBe(
        false
      )
      expect(slot.suppressPlayableOutline).toHaveBeenLastCalledWith(false)
      expect(dispatch).not.toHaveBeenCalled()
      expect(target).not.toHaveBeenCalled()
    }
  )

  it('keeps the held identity through insertion and cancels when that card leaves', async () => {
    const { view, slot, entry, point, pick, dispatch } = setup()
    pick()
    view.hand.drag.update(16)
    const neighbor = mulliganSlot('neighbor')
    view.hand.insert(0, {
      ...entry,
      slot: neighbor,
      card: { ...entry.card, instanceId: 'neighbor' }
    })
    expect(view.hand.drag.index).toBe(1)
    view.hand.drag.flushPointer({ x: point.x + 50, y: point.y }, 1)
    view.hand.drag.update(16)
    expect(neighbor.x).toBe(0)
    view.hand.drag.end()
    view.hand.removeAt(1)
    await Promise.resolve()
    expect(view.hand.drag.index).toBeNull()
    expect(view.hand.drag.cosmetic).toBe(false)
    expect(slot.suppressPlayableOutline).toHaveBeenLastCalledWith(false)
    expect(dispatch).not.toHaveBeenCalled()
    neighbor.destroy()
  })

  it('preserves on-turn rejection shakes and ordinary legal pickup', () => {
    const { view, pick, shake } = setup()
    view.session.dispatch({
      type: 'end-turn',
      participantId: view.session.remoteParticipantId
    })
    const local = view.session.localParticipantId
    view.session.dispatch({
      type: 'dev-set-mana',
      participantId: local,
      available: 0,
      maximum: 10
    })
    pick()
    expect(shake).toHaveBeenCalledOnce()
    expect(view.hand.drag.index).toBeNull()
    view.session.dispatch({
      type: 'dev-set-mana',
      participantId: local,
      available: 10,
      maximum: 10
    })
    pick()
    expect(view.hand.drag.index).toBe(0)
    expect(view.hand.drag.cosmetic).toBe(false)
    expect(shake).toHaveBeenCalledOnce()
  })

  it('releases a cosmetic held perspective when the scene closes', () => {
    const { value, view, slot, pick } = setup()
    pick()
    view.hand.drag.update(16)
    const meshes = slot.children.filter((child) => child instanceof PerspectiveMesh)
    expect(meshes).toHaveLength(2)
    value.dispose()
    expect(meshes.every((mesh) => mesh.destroyed)).toBe(true)
    expect(view.hand.drag.index).toBeNull()
  })
})

describe('turn taskbar attention', () => {
  function setup() {
    const setHighlighted = vi.fn().mockResolvedValue(undefined)
    const value = board({ windowAttention: { setHighlighted } })
    const internal = value as unknown as {
      session: GameBoardSession
      syncTurnHud(): void
      syncTurnControls(): void
      handleTurnStarted(): void
      findMinionView(
        ownerId: string,
        instanceId: string
      ):
        | { showDormantProgress(current: number, total: number, turn: number): void }
        | undefined
      startInitialTurn(): void
      presentMatchResult(): Promise<void>
      presentEvent(event: OpeningMatchEvent): Promise<void>
    }
    vi.spyOn(internal, 'syncTurnHud').mockImplementation(() => undefined)
    vi.spyOn(internal, 'syncTurnControls').mockImplementation(() => undefined)
    vi.spyOn(internal, 'handleTurnStarted').mockImplementation(() => undefined)
    return { value, internal, setHighlighted }
  }

  it.each(['turn-started', 'opening-turn-started'] as const)(
    'highlights only the local player for %s',
    async (type) => {
      const { internal, setHighlighted } = setup()
      for (const participantId of [
        internal.session.remoteParticipantId,
        internal.session.localParticipantId
      ]) {
        await internal.presentEvent({
          type,
          participantId,
          turnNumber: 2,
          playerNumber: 1,
          mana: internal.session.getState().players[0].mana
        })
      }
      expect(setHighlighted.mock.calls).toEqual([[false], [true]])
    }
  )

  it('presents simultaneous Dormant progress for both sides without waiting', async () => {
    const { internal } = setup()
    const showDormantProgress = vi.fn()
    const find = vi
      .spyOn(internal, 'findMinionView')
      .mockReturnValue({ showDormantProgress })
    for (const participantId of [
      internal.session.localParticipantId,
      internal.session.remoteParticipantId
    ]) {
      await internal.presentEvent({
        type: 'turn-started',
        participantId,
        turnNumber: 6,
        mana: internal.session.getState().players[0].mana,
        dormantProgress: [
          { instanceId: 'first', current: 1, total: 2 },
          { instanceId: 'second', current: 2, total: 2 }
        ]
      })
      expect(find).toHaveBeenCalledWith(participantId, 'first')
      expect(find).toHaveBeenCalledWith(participantId, 'second')
    }
    expect(showDormantProgress.mock.calls).toEqual([
      [1, 2, 6],
      [2, 2, 6],
      [1, 2, 6],
      [2, 2, 6]
    ])
  })

  it('presents a dormant transition before its card-play progress without a summon event', async () => {
    const { internal } = setup()
    const presenter = internal as unknown as {
      presentMinionPlayed(
        event: unknown,
        slot?: unknown,
        removedFromHand?: boolean
      ): Promise<unknown>
    }
    const present = vi.spyOn(presenter, 'presentMinionPlayed').mockResolvedValue(null)
    const minion = {
      instanceId: 'sherazin',
      cardId: CARD_CATALOG.require('journey_to_ungoro_sherazin_corpse_flower').id,
      attack: 6,
      health: 3,
      maxHealth: 3,
      keywords: [],
      summonedOnTurn: 1,
      lastAttackedOnTurn: null,
      dormant: true
    }
    await internal.presentEvent({
      type: 'minion-went-dormant',
      participantId: internal.session.localParticipantId,
      minion,
      position: 2
    })
    expect(present).toHaveBeenCalledWith(
      {
        type: 'dev-minion-summoned',
        participantId: internal.session.localParticipantId,
        minion,
        position: 2
      },
      undefined,
      false
    )
  })

  it('presents each Sherazin card-play counter through awakening for either side', async () => {
    const { internal } = setup()
    const showDormantProgress = vi.fn()
    const find = vi
      .spyOn(internal, 'findMinionView')
      .mockReturnValue({ showDormantProgress })
    for (const controllerId of [
      internal.session.localParticipantId,
      internal.session.remoteParticipantId
    ]) {
      for (let current = 1; current <= 4; current++) {
        await internal.presentEvent({
          type: 'effect-resolved',
          revision: current,
          sourceInstanceId: 'sherazin',
          sourceCardId: CARD_CATALOG.require('journey_to_ungoro_sherazin_corpse_flower')
            .id,
          controllerId,
          action: 'revive-dormant',
          actionPath: 'trigger.0',
          data: { current, total: 4, turnNumber: 6 }
        })
      }
      expect(find).toHaveBeenLastCalledWith(controllerId, 'sherazin')
    }
    expect(showDormantProgress.mock.calls).toEqual([
      [1, 4, 6],
      [2, 4, 6],
      [3, 4, 6],
      [4, 4, 6],
      [1, 4, 6],
      [2, 4, 6],
      [3, 4, 6],
      [4, 4, 6]
    ])
  })

  it('does not notify when synchronizing the existing initial turn', () => {
    const { internal, setHighlighted } = setup()
    internal.startInitialTurn()
    expect(setHighlighted).not.toHaveBeenCalled()
  })

  it('clears attention on match completion and disposal', async () => {
    const { value, internal, setHighlighted } = setup()
    vi.spyOn(internal, 'presentMatchResult').mockResolvedValue(undefined)
    await internal.presentEvent({ type: 'match-ended' } as OpeningMatchEvent)
    expect(setHighlighted).toHaveBeenLastCalledWith(false)
    setHighlighted.mockClear()
    value.dispose()
    expect(setHighlighted).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('keeps turn presentation working when the bridge rejects', async () => {
    const { internal, setHighlighted } = setup()
    setHighlighted.mockRejectedValue(new Error('Bridge unavailable'))
    await expect(
      internal.presentEvent({
        type: 'turn-started',
        participantId: internal.session.localParticipantId,
        turnNumber: 2,
        mana: internal.session.getState().players[0].mana
      })
    ).resolves.toBeUndefined()
    expect(internal.handleTurnStarted).toHaveBeenCalled()
  })
})

describe('deck addition animation', () => {
  it.each([true, false])(
    'flies visibly to the deck with the real flight helper (already in travel layer=%s)',
    async (alreadyInTravelLayer) => {
      const value = board()
      const internal = value as unknown as {
        travelLayer: Container
        deckViews: Map<PlayerId, { drawOrigin: Sprite }>
        deckMotionVisuals: Set<CardMotionVisual>
        timeline(): gsap.core.Timeline
        animateBodyToDeck(
          body: Container,
          deck: typeof GAME_BOARD_LAYOUT.decks.local,
          sequence: number
        ): Promise<void>
      }
      const sourceLayer = new Container()
      value.addChild(sourceLayer)
      const body = new Sprite(Texture.WHITE)
      body.position.set(500, 400)
      body.scale.set(DECK_ADDITION_LAYOUT.scale)
      ;(alreadyInTravelLayer ? internal.travelLayer : sourceLayer).addChild(body)
      const timeline = gsap.timeline({ paused: true })
      vi.spyOn(internal, 'timeline').mockReturnValue(timeline)
      const destination = GAME_BOARD_LAYOUT.decks.local
      const deck = new Sprite(Texture.WHITE)
      deck.position.copyFrom(destination.position)
      value.addChild(deck)
      vi.spyOn(internal.deckViews, 'get').mockReturnValue({ drawOrigin: deck })
      const flight = internal.animateBodyToDeck(body, destination, 0)
      expect(body.parent).toBe(internal.travelLayer)
      const start = body.position.clone()
      timeline.progress(0.5)
      const visual = [...internal.deckMotionVisuals][0]!
      const pose = visual.playback.sample(visual.playback.duration / 2)
      const x = pose.corners.reduce((sum, p) => sum + p.x, 0) / 4
      expect(x).toBeGreaterThan(start.x)
      expect(visual.mesh.visible).toBe(true)
      expect(body.alpha).toBeGreaterThan(0)
      expect(body.visible).toBe(false)
      expect(body.destroyed).toBe(false)
      timeline.progress(1)
      await flight
      expect(body.alpha).toBe(0)
      expect(body.position).toMatchObject({ x: start.x, y: start.y })
      expect(visual.mesh.destroyed).toBe(true)
      expect(internal.deckMotionVisuals.size).toBe(0)
    }
  )

  it('captures a dying source before its view is removed and routes its card to the destination', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      travelLayer: Container
      deckViews: Map<PlayerId, { drawOrigin: Sprite }>
      deckMotionVisuals: Set<CardMotionVisual>
      combat: GameCombatPresentation
      timeline(): gsap.core.Timeline
      findEffectTargetView(
        id: string
      ): { view: Container; participantId: PlayerId } | null
      syncSecrets(): void
      animateBodyToDeck(body: Container, deck: unknown, sequence: number): Promise<void>
      presentEvent(event: OpeningMatchEvent): Promise<void>
    }
    const source = new Container()
    source.position.set(340, 250)
    internal.travelLayer.addChild(source)
    const remote = internal.session.remoteParticipantId
    const deck = new Sprite(Texture.WHITE)
    deck.position.copyFrom(GAME_BOARD_LAYOUT.decks.remote.position)
    value.addChild(deck)
    vi.spyOn(internal.deckViews, 'get').mockReturnValue({ drawOrigin: deck })
    const lookup = vi
      .spyOn(internal, 'findEffectTargetView')
      .mockReturnValue({ view: source, participantId: remote })
    vi.spyOn(internal.combat, 'presentDeathBatchStarted').mockImplementation(
      async () => {
        lookup.mockReturnValue(null)
        source.destroy()
      }
    )
    vi.spyOn(internal, 'syncSecrets').mockImplementation(() => undefined)
    const timelines: gsap.core.Timeline[] = []
    vi.spyOn(internal, 'timeline').mockImplementation(() => {
      const timeline = gsap.timeline({ paused: true })
      timelines.push(timeline)
      return timeline
    })
    const fly = vi.spyOn(internal, 'animateBodyToDeck')
    await internal.presentEvent({
      type: 'death-batch-started',
      batchId: 'death',
      deaths: [
        {
          instanceId: 'dead-source',
          participantId: remote,
          kind: 'minion',
          cardId: asCardId('goblins_vs_gnomes_malorne'),
          hasDeathrattle: true
        }
      ]
    })
    const presenting = internal.presentEvent({
      type: 'effect-resolved',
      revision: 1,
      controllerId: remote,
      sourceInstanceId: 'dead-source',
      sourceCardId: asCardId('goblins_vs_gnomes_malorne'),
      action: 'shuffle-into-deck',
      actionPath: 'deathrattle',
      deckAddition: {
        id: 'death-addition',
        participantId: remote,
        sourceInstanceId: 'dead-source',
        cards: [
          {
            card: {
              instanceId: 'returning',
              cardId: asCardId('goblins_vs_gnomes_malorne')
            },
            visibleTo: []
          }
        ]
      }
    })
    await vi.waitFor(() => expect(timelines).toHaveLength(1))
    const body = internal.travelLayer.children.find((child) =>
      child.label.startsWith('game.deck-addition.')
    )!
    expect(body.position).toMatchObject({ x: 340, y: 250 })
    timelines[0].progress(1)
    expect(timelines).toHaveLength(2)
    timelines[1].progress(0.5)
    expect(internal.deckMotionVisuals.size).toBe(1)
    expect(body.visible).toBe(false)
    expect(body.alpha).toBeGreaterThan(0)
    await Promise.resolve()
    expect(body.destroyed).toBe(false)
    timelines[1].progress(1)
    await presenting
    expect(fly).toHaveBeenCalledWith(body, GAME_BOARD_LAYOUT.decks.remote, 0)
    expect(body.destroyed).toBe(true)
  })

  function fixture(count: number, visible = false) {
    const layer = new Container()
    const bodies = new Set<Container>()
    const slots = new Set<GameCardSlot>()
    const timelines: gsap.core.Timeline[] = []
    const pendingFlights: (() => void)[] = []
    const addition: DeckAddition = {
      id: 'batch',
      participantId: 'remote' as PlayerId,
      sourceInstanceId: 'source',
      cards: Array.from({ length: count }, (_, index) => ({
        card: {
          instanceId: `created-${index}`,
          cardId: asCardId('basic_chillwind_yeti'),
          baseCost: 4,
          currentCost: 4
        },
        visibleTo: visible ? 'all' : []
      }))
    }
    const createSlot = vi.fn(async () => {
      const slot = new Container() as GameCardSlot
      slot.setMulliganInteractionEnabled = vi.fn()
      slot.suppressPlayableOutline = vi.fn()
      return slot
    })
    const aura = vi.fn((slot: GameCardSlot) => slot.addChild(new Sprite(Texture.WHITE)))
    const fly = vi.fn((body: Container) => {
      expect(body.scale.x).toBeCloseTo(DECK_ADDITION_LAYOUT.scale)
      return new Promise<void>((resolve) => pendingFlights.push(resolve))
    })
    const host = {
      layer,
      back: Texture.WHITE,
      backAura: Texture.WHITE,
      viewerId: 'local' as PlayerId,
      bodies,
      slots,
      origin: { x: 440, y: 330 },
      destroyed: () => layer.destroyed,
      createSlot,
      aura,
      fly,
      timeline: () => {
        const value = gsap.timeline({ paused: true })
        timelines.push(value)
        return value
      }
    }
    return { host, addition, timelines, pendingFlights }
  }

  it('grows all twenty hidden cards at the source, staggers flights, and waits for their arrival', async () => {
    const f = fixture(20)
    let finished = false
    const presenting = presentDeckAddition(f.addition, f.host).then(() => {
      finished = true
    })
    await vi.waitFor(() => expect(f.timelines).toHaveLength(1))
    const timeline = f.timelines[0]
    expect(f.host.bodies.size).toBe(20)
    expect(f.host.createSlot).not.toHaveBeenCalled()
    for (const body of f.host.bodies) {
      expect(body.position).toMatchObject(f.host.origin)
      expect(body.scale.x).toBeCloseTo(
        DECK_ADDITION_LAYOUT.scale * DECK_ADDITION_LAYOUT.initialScale
      )
      expect(body.eventMode).toBe('none')
    }
    timeline.time(
      DECK_ADDITION_LAYOUT.growDuration + DECK_ADDITION_LAYOUT.holdDuration + 0.001
    )
    expect(f.host.fly).toHaveBeenCalledTimes(1)
    expect(f.host.fly).toHaveBeenCalledWith(expect.any(Container), 'remote', 0)
    timeline.progress(1)
    expect(f.host.fly).toHaveBeenCalledTimes(20)
    await Promise.resolve()
    expect(finished).toBe(false)
    f.pendingFlights.forEach((resolve) => resolve())
    await presenting
    expect(finished).toBe(true)
    expect(f.host.bodies.size).toBe(0)
    expect(f.host.layer.children).toHaveLength(0)
    f.host.layer.destroy({ children: true })
  })

  it('uses face-up slots and the existing glow for known generated cards', async () => {
    const f = fixture(1, true)
    const presenting = presentDeckAddition(f.addition, f.host)
    await vi.waitFor(() => expect(f.timelines).toHaveLength(1))
    expect(f.host.createSlot).toHaveBeenCalledWith(f.addition.cards[0].card)
    expect(f.host.aura).toHaveBeenCalledTimes(1)
    const slot = [...f.host.slots][0]
    expect(slot.position.y).toBe(450)
    f.timelines[0].progress(1)
    f.pendingFlights.forEach((resolve) => resolve())
    await presenting
    expect(slot.destroyed).toBe(true)
    expect(f.host.slots.size).toBe(0)
    f.host.layer.destroy({ children: true })
  })

  it('releases partial preparation when one face fails to load', async () => {
    const f = fixture(2, true)
    f.host.createSlot.mockRejectedValueOnce(new Error('missing artwork'))
    await expect(presentDeckAddition(f.addition, f.host)).rejects.toThrow(
      'missing artwork'
    )
    expect(f.host.bodies.size).toBe(0)
    expect(f.host.slots.size).toBe(0)
    expect(f.host.layer.children).toHaveLength(0)
    f.host.layer.destroy({ children: true })
  })

  it('cancels while assets are loading and destroys a late slot', async () => {
    const f = fixture(1, true)
    let finishLoading!: (slot: GameCardSlot) => void
    f.host.createSlot.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishLoading = resolve
        })
    )
    const presenting = presentDeckAddition(f.addition, f.host)
    f.host.layer.destroy({ children: true })
    await presenting
    const slot = new Container() as GameCardSlot
    finishLoading(slot)
    await vi.waitFor(() => expect(slot.destroyed).toBe(true))
    expect(f.host.bodies.size).toBe(0)
    expect(f.timelines).toHaveLength(0)
  })

  it('destroys a loaded face if configuring its glow fails', async () => {
    const f = fixture(1, true)
    f.host.aura.mockImplementationOnce(() => {
      throw new Error('glow failed')
    })
    await expect(presentDeckAddition(f.addition, f.host)).rejects.toThrow('glow failed')
    const slot = await f.host.createSlot.mock.results[0].value
    expect(slot.destroyed).toBe(true)
    expect(f.host.slots.size).toBe(0)
    expect(f.host.bodies.size).toBe(0)
    f.host.layer.destroy({ children: true })
  })

  it('cleans the batch up if starting a deck flight throws', async () => {
    const f = fixture(1)
    f.host.fly.mockImplementationOnce(() => {
      throw new Error('flight failed')
    })
    const presenting = presentDeckAddition(f.addition, f.host)
    const rejection = expect(presenting).rejects.toThrow('flight failed')
    await vi.waitFor(() => expect(f.timelines).toHaveLength(1))
    f.timelines[0].progress(1)
    await rejection
    expect(f.host.bodies.size).toBe(0)
    expect(f.host.layer.children).toHaveLength(0)
    f.host.layer.destroy({ children: true })
  })

  it('cancels a growing batch when the scene layer is destroyed', async () => {
    const f = fixture(3)
    const presenting = presentDeckAddition(f.addition, f.host)
    await vi.waitFor(() => expect(f.timelines).toHaveLength(1))
    const bodies = [...f.host.bodies]
    f.timelines[0].time(0.1)
    f.host.layer.destroy({ children: true })
    await presenting
    expect(bodies.every((body) => body.destroyed)).toBe(true)
    expect(f.host.fly).not.toHaveBeenCalled()
    expect(f.host.bodies.size).toBe(0)
  })
})

describe('VFX match integration', () => {
  it.each([
    ['journey_to_ungoro_glacial_shard', 'hero', 'missile'],
    ['journey_to_ungoro_glacial_shard', 'minion', 'missile'],
    ['journey_to_ungoro_glacial_shard', 'hero', 'missing'],
    ['basic_frost_nova', 'board', 'aoe'],
    ['basic_frostbolt', 'hero', 'missile'],
    ['classic_blizzard', 'board', 'aoe']
  ] as const)(
    'shows %s freeze on %s after %s playback',
    async (cardId, target, visual) => {
      const value = board()
      const scenario = createMatchScenario({ cardId })
      scenario.confirmBothMulligans()
      const caster = scenario.match.getState().activePlayerId!
      const enemy = scenario.participants.find((id) => id !== caster)!
      scenario.match.dispatch({
        type: 'dev-set-mana',
        participantId: caster,
        available: 10,
        maximum: 10
      })
      scenario.match.dispatch({
        type: 'dev-summon-minion',
        participantId: caster,
        cardId: 'basic_chillwind_yeti'
      })
      for (let index = 0; index < 2; index += 1)
        scenario.match.dispatch({
          type: 'dev-summon-minion',
          participantId: enemy,
          cardId: 'basic_chillwind_yeti'
        })
      const session = new GameBoardSession({
        ...scenario,
        checkpoint: scenario.match.getCheckpoint()
      })
      Object.assign(value, { session })
      const internal = value as unknown as {
        vfxPresenter: MatchVfxPresenter
        resolver: CardAssetResolver
        heroViews: Map<PlayerId, HeroView>
        combat: GameCombatPresentation
        createHeroes(state: OpeningMatchState): void
        createSummonedMinionView(event: {
          participantId: PlayerId
          minion: BoardMinion
        }): Promise<MinionView>
        insertLocalMinionView(position: number, view: MinionView): void
        insertRemoteMinionView(position: number, view: MinionView): void
        dispatchCommand(command: unknown): ReturnType<GameBoardSession['dispatch']>
        presentResolutionEvents(
          events: readonly OpeningMatchEvent[],
          alreadyPresented?: OpeningMatchEvent
        ): Promise<void>
        enqueuePresentation<T>(
          state: OpeningMatchState,
          present: () => Promise<T>
        ): Promise<T>
        syncHeroAttackability(state: OpeningMatchState, ownerId: PlayerId): void
        syncBoardMinionPresentation(state: OpeningMatchState): void
        reconcileEffectMovement(): Promise<void>
      }
      const before = session.getState()
      internal.createHeroes(before)
      vi.spyOn(internal.resolver, 'loadArtwork').mockResolvedValue(Texture.WHITE)
      vi.spyOn(internal, 'reconcileEffectMovement').mockResolvedValue()
      const damage = vi
        .spyOn(internal.combat, 'showDamageIndicator')
        .mockReturnValue(null)
      const minions = new Map<PlayerId, MinionView[]>()
      for (const player of before.players) {
        const views = await Promise.all(
          player.board.map(async (minion, position) => {
            const view = await internal.createSummonedMinionView({
              participantId: player.participantId,
              minion
            })
            view.instanceId = minion.instanceId
            view.ownerId = player.participantId
            view.cardId = minion.cardId
            if (view.ownerId === session.localParticipantId)
              internal.insertLocalMinionView(position, view)
            else internal.insertRemoteMinionView(position, view)
            return view
          })
        )
        minions.set(player.participantId, views)
      }
      const enemyMinions = minions.get(enemy)!
      const targets =
        target === 'hero'
          ? [internal.heroViews.get(enemy)!]
          : target === 'minion'
            ? enemyMinions.slice(0, 1)
            : enemyMinions
      const ice = (view: HeroView | MinionView) =>
        view.getChildByLabel(
          view instanceof HeroView ? 'hero.frozen' : 'minion.frozen'
        )!.visible
      let reachImpact!: () => void
      let finishVisual!: () => void
      const impact = new Promise<void>((resolve) => {
        reachImpact = resolve
      })
      const completion = new Promise<void>((resolve) => {
        finishVisual = resolve
      })
      const playback = vi
        .spyOn(internal.vfxPresenter, 'start')
        .mockReturnValue(visual === 'missing' ? null : { impact, completion })
      const command = (index: number) => ({
        type: 'play-card',
        participantId: caster,
        cardInstanceId: before.players.find(
          (player) => player.participantId === caster
        )!.hand[index]!.instanceId,
        ...(cardId === 'journey_to_ungoro_glacial_shard' ? { position: 0 } : {}),
        ...(target === 'board'
          ? {}
          : {
              targets: [
                {
                  kind: target,
                  participantId: enemy,
                  ...(target === 'minion'
                    ? { instanceId: enemyMinions[0]!.instanceId }
                    : {})
                }
              ]
            })
      })
      const result = internal.dispatchCommand(command(0))
      if (!result.accepted) throw new Error(result.message)
      // Queue a second freeze on the same target before the first one is visible.
      const repeat =
        cardId === 'journey_to_ungoro_glacial_shard' &&
        target === 'hero' &&
        visual !== 'missing'
          ? internal.dispatchCommand(command(1))
          : undefined
      if (repeat && !repeat.accepted) throw new Error(repeat.message)
      const refresh = () => {
        internal.syncHeroAttackability(session.getState(), enemy)
        internal.syncBoardMinionPresentation(session.getState())
      }
      refresh()
      expect(targets.map(ice)).toEqual(targets.map(() => false))
      const present = (accepted: typeof result) =>
        internal.enqueuePresentation(accepted.state, () =>
          internal.presentResolutionEvents(
            accepted.events,
            accepted.events.find((event) => event.type === 'minion-played')
          )
        )
      const job = present(result)
      await vi.waitFor(() => expect(playback).toHaveBeenCalledOnce())
      if (visual !== 'missing') {
        reachImpact()
        const damageCount =
          cardId === 'classic_blizzard' || cardId === 'basic_frostbolt'
            ? targets.length
            : 0
        await vi.waitFor(() => expect(damage).toHaveBeenCalledTimes(damageCount))
        refresh()
        expect(targets.map(ice)).toEqual(targets.map(() => false))
        finishVisual()
      }
      await job
      expect(targets.map(ice)).toEqual(targets.map(() => true))
      if (repeat?.accepted) {
        refresh()
        expect(ice(targets[0]!)).toBe(true)
        await present(repeat)
      }
      expect(ice(minions.get(caster)![0]!)).toBe(false)
      if (target === 'minion') expect(ice(enemyMinions[1]!)).toBe(false)
    }
  )

  it.each([
    [true, 'frost-missile-small'],
    [false, 'frost-missile-small'],
    [true, 'heal-target'],
    [false, 'heal-target']
  ] as const)(
    'retains dead minion missile origins through nested death batches, local=%s, template=%s',
    async (localCaster, vfxId) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        combat: GameCombatPresentation
        heroViews: Map<PlayerId, HeroView>
        createHeroes(state: OpeningMatchState): void
        insertLocalMinionView(position: number, view: MinionView): void
        insertRemoteMinionView(position: number, view: MinionView): void
        presentEffectVfx(
          event: Extract<OpeningMatchEvent, { type: 'effect-vfx-started' }>
        ): Promise<void>
        vfxPresenter: { layer: Container; play(...args: unknown[]): Promise<void> }
      }
      internal.createHeroes(internal.session.getState())
      value.position.set(170, 90)
      value.scale.set(0.8)
      const owner = localCaster
        ? internal.session.localParticipantId
        : internal.session.remoteParticipantId
      const enemy = localCaster
        ? internal.session.remoteParticipantId
        : internal.session.localParticipantId
      const combat = internal.combat as unknown as {
        animateMinionDeath(...args: unknown[]): Promise<void>
      }
      // Retain the real capture/removal lifecycle without running collapse shaders.
      vi.spyOn(combat, 'animateMinionDeath').mockResolvedValue()
      const play = vi.spyOn(internal.vfxPresenter, 'play').mockResolvedValue()
      const views: MinionView[] = []
      for (let index = 0; index < 3; index++) {
        const view = await MinionView.create(
          {
            label: `death-origin.${index}`,
            attack: 2,
            health: 0,
            maxHealth: 1,
            legendary: false,
            taunt: false,
            enraged: false,
            divineShield: false,
            frozen: false,
            stealth: false,
            deathrattle: true,
            poisonous: false,
            aura: false,
            trigger: false,
            inspire: false,
            windfury: false,
            spellDamage: false,
            lifesteal: false,
            elusive: false,
            immune: false
          },
          new Proxy({} as MinionViewTextures, { get: () => Texture.WHITE }),
          Texture.WHITE
        )
        view.instanceId = `dead-missile-source-${index}`
        view.ownerId = owner
        if (localCaster) internal.insertLocalMinionView(index, view)
        else internal.insertRemoteMinionView(index, view)
        views.push(view)
      }
      views.forEach((view, index) =>
        view.position.set(550 + index * 250, localCaster ? 610 : 410)
      )
      const origins = views.map((view) => view.getGlobalPosition())
      const die = (batchId: string, dying: MinionView[]) =>
        internal.combat.presentDeathBatchStarted({
          type: 'death-batch-started',
          batchId,
          deaths: dying.map((view) => ({
            instanceId: view.instanceId!,
            participantId: owner,
            kind: 'minion' as const,
            cardId: asCardId('classic_leper_gnome'),
            hasDeathrattle: true
          }))
        })
      const launch = (
        sourceInstanceId: string,
        origin: 'source' | 'hero-power' = 'source'
      ) =>
        internal.presentEffectVfx({
          type: 'effect-vfx-started',
          vfxId,
          sourceInstanceId,
          controllerId: owner,
          origin,
          actionPath: 'deathrattle.damage',
          targetInstanceIds: [`${enemy}:hero`]
        })
      const expectSource = (global: { x: number; y: number }) =>
        expect(play.mock.calls.at(-1)![2]).toEqual(
          internal.vfxPresenter.layer.toLocal(global)
        )

      // Living sources still use their visible centers.
      await launch(views[0].instanceId!)
      expectSource(origins[0])
      await die('outer', views.slice(0, 2))
      expect(views.slice(0, 2).every((view) => view.destroyed)).toBe(true)
      // Board movement must not change positions already captured for dead sources.
      views[2].position.set(1200, 500)
      const nestedOrigin = views[2].getGlobalPosition()
      await die('nested', [views[2]])
      for (let index = 0; index < 2; index++) {
        await launch(views[index].instanceId!)
        expectSource(origins[index])
      }
      await launch(views[2].instanceId!)
      expectSource(nestedOrigin)
      internal.combat.completeDeathBatch('nested')
      expect(internal.combat.deathSourcePosition(views[2].instanceId!)).toBeUndefined()
      await launch(views[0].instanceId!)
      expectSource(origins[0])
      if (localCaster) {
        internal.combat.completeDeathBatch('outer')
        for (const view of views)
          expect(internal.combat.deathSourcePosition(view.instanceId!)).toBeUndefined()
      }
      await launch('missing-spell')
      expectSource(internal.heroViews.get(owner)!.getGlobalPosition())
      // A missing target must not resolve from a retained death position.
      await internal.presentEffectVfx({
        type: 'effect-vfx-started',
        vfxId: 'frost-missile-small',
        sourceInstanceId: 'missing-spell',
        controllerId: owner,
        actionPath: 'cast.damage',
        targetInstanceIds: [views[0].instanceId!]
      })
      expect(play).toHaveBeenCalledTimes(6)
      if (!localCaster) {
        value.dispose()
        for (const view of views)
          expect(internal.combat.deathSourcePosition(view.instanceId!)).toBeUndefined()
      }
    }
  )

  it.each([true, false])(
    'launches all four Horsemen missiles concurrently from their board positions, local=%s',
    async (localCaster) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        heroViews: Map<PlayerId, HeroView>
        localMinionViews: MinionView[]
        remoteMinionViews: MinionView[]
        createHeroes(state: OpeningMatchState): void
        presentEffectVfx(
          event: Extract<OpeningMatchEvent, { type: 'effect-vfx-started' }>
        ): Promise<void>
        vfxPresenter: {
          layer: Container
          play(...args: unknown[]): Promise<void>
        }
      }
      internal.createHeroes(internal.session.getState())
      const owner = internal.session.localParticipantId
      const remote = internal.session.remoteParticipantId
      const caster = localCaster ? owner : remote
      const enemy = localCaster ? remote : owner
      const minions = Array.from({ length: 4 }, (_, index) => {
        const minion = Object.assign(new Container(), {
          instanceId: `horseman-${index}`,
          ownerId: caster
        }) as unknown as MinionView
        minion.position.set(550 + index * 250, localCaster ? 610 : 410)
        ;(localCaster ? internal.localMinionViews : internal.remoteMinionViews).push(
          minion
        )
        value.addChild(minion)
        return minion
      })
      value.position.set(170, 90)
      value.scale.set(0.8)
      const arrivals: (() => void)[] = []
      const play = vi
        .spyOn(internal.vfxPresenter, 'play')
        .mockImplementation(
          () => new Promise<void>((resolve) => arrivals.push(resolve))
        )
      let finished = false
      const presenting = internal
        .presentEffectVfx({
          type: 'effect-vfx-started',
          vfxId: 'frost-missile-small',
          sourceInstanceId: `${caster}:hero-power`,
          sourceInstanceIds: minions.map((minion) => minion.instanceId!),
          controllerId: caster,
          origin: 'hero-power',
          actionPath: 'hero-power.four-horsemen.destroy-enemy-hero',
          vfxGroupId: 'horsemen-finish',
          targetInstanceIds: [`${enemy}:hero`]
        })
        .then(() => {
          finished = true
        })
      // All four start before any impact promise resolves.
      expect(play).toHaveBeenCalledTimes(4)
      for (const [index, minion] of minions.entries()) {
        expect(play).toHaveBeenNthCalledWith(
          index + 1,
          expect.objectContaining({ id: 'frost-missile-small' }),
          localCaster,
          internal.vfxPresenter.layer.toLocal(minion.getGlobalPosition()),
          internal.vfxPresenter.layer.toLocal(
            internal.heroViews.get(enemy)!.getGlobalPosition()
          )
        )
      }
      for (const arrive of arrivals.slice(0, 3)) arrive()
      await Promise.resolve()
      expect(finished).toBe(false)
      arrivals[3]()
      await presenting
      expect(finished).toBe(true)
    }
  )

  it.each([
    [true, 'fire-blast-all-characters'],
    [false, 'fire-blast-all-characters'],
    [true, 'heal-mass-all-characters'],
    [false, 'heal-mass-all-characters']
  ] as const)(
    'passes typed targets in effect-layer coordinates, local caster=%s, template=%s',
    async (localCaster, vfxId) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        heroViews: Map<PlayerId, HeroView>
        localMinionViews: MinionView[]
        createHeroes(state: OpeningMatchState): void
        presentEffectVfx(
          event: Extract<OpeningMatchEvent, { type: 'effect-vfx-started' }>
        ): Promise<void>
        vfxPresenter: {
          layer: Container
          play(...args: unknown[]): Promise<void>
        }
      }
      internal.createHeroes(internal.session.getState())
      const owner = internal.session.localParticipantId
      const remote = internal.session.remoteParticipantId
      const hero = internal.heroViews.get(remote)!
      const minion = Object.assign(new Container(), {
        instanceId: 'fire-target-minion',
        ownerId: owner
      }) as unknown as MinionView
      minion.position.set(985, 610)
      internal.localMinionViews.push(minion)
      value.addChild(minion)
      value.position.set(170, 90)
      value.scale.set(0.8)
      const play = vi.spyOn(internal.vfxPresenter, 'play').mockResolvedValue()
      await internal.presentEffectVfx({
        type: 'effect-vfx-started',
        vfxId,
        sourceInstanceId: 'played-spell',
        controllerId: localCaster ? owner : remote,
        actionPath: 'cast.damage',
        targetInstanceIds: [
          minion.instanceId!,
          `${remote}:hero`,
          minion.instanceId!,
          'removed-target'
        ]
      })
      expect(play).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: vfxId }),
        localCaster,
        undefined,
        undefined,
        [
          {
            ...internal.vfxPresenter.layer.toLocal(minion.getGlobalPosition()),
            kind: 'minion'
          },
          {
            ...internal.vfxPresenter.layer.toLocal(hero.getGlobalPosition()),
            kind: 'hero'
          }
        ]
      )
    }
  )
})

describe('weapon play entrances', () => {
  function weaponSlot(): GameCardSlot {
    const slot = mulliganSlot('played-weapon')
    const card = Object.assign(new Container(), {
      plan: { width: 620, cardId: 'basic_fiery_war_axe' },
      renderedHeight: 900
    })
    card.position.set(-310, -900)
    const art = new Container()
    art.label = 'basic_fiery_war_axe:card.artwork'
    art.position.set(110, 100)
    const image = new Sprite(Texture.WHITE)
    image.scale.set(30)
    art.addChild(image)
    card.addChild(art)
    slot.addChild(card)
    return Object.assign(slot, {
      card,
      beginMinionPlayTransition: vi.fn()
    }) as unknown as GameCardSlot
  }

  function pausedTimelines(actor: unknown): gsap.core.Timeline[] {
    const scope = (actor as { animationScope: AnimationScope }).animationScope
    const timelines: gsap.core.Timeline[] = []
    const create = scope.timeline.bind(scope)
    vi.spyOn(scope, 'timeline').mockImplementation((vars) => {
      const timeline = create(vars).pause()
      timelines.push(timeline)
      return timeline
    })
    return timelines
  }

  function entrance() {
    const value = board()
    const internal = value as unknown as {
      cardPlayAnimation: CardPlayAnimation
      weaponLayer: Container
    }
    const play = internal.cardPlayAnimation
    const slot = weaponSlot()
    value.addChild(slot)
    slot.position.set(1100, 700)
    slot.scale.set(0.3)
    const view = new Container() as WeaponView
    view.position.set(800, 855)
    const artwork = new Sprite(Texture.WHITE)
    artwork.label = 'weapon.artwork-image'
    artwork.anchor.set(0.5)
    artwork.position.set(120, 88)
    artwork.scale.set(13)
    view.addChild(artwork)
    view.pivot.set(120, 105)
    const previous = new Container()
    internal.weaponLayer.addChild(previous)
    const equip = vi.fn(() => {
      previous.destroy()
      internal.weaponLayer.addChild(view)
    })
    const timelines = pausedTimelines(play)
    return {
      value,
      play,
      slot,
      view,
      previous,
      equip,
      timelines,
      layer: internal.weaponLayer
    }
  }

  it('keeps the old weapon through charging, aligns artwork at the swap, and settles once', async () => {
    const { play, slot, view, previous, equip, timelines, layer } = entrance()
    const job = play.presentWeaponEntrance(slot, view, layer, equip)
    expect(previous.destroyed).toBe(false)
    expect(equip).not.toHaveBeenCalled()
    const aura = slot.getChildByLabel('game.weapon-play-aura') as Sprite
    expect(aura).toBeDefined()
    timelines[0].progress(1)
    const cardArt = slot.card.getChildByLabel('basic_fiery_war_axe:card.artwork', true)!
      .children[0] as Sprite
    const center = cardArt.toGlobal({
      x: cardArt.texture.width / 2,
      y: cardArt.texture.height / 2
    })
    await Promise.resolve()
    expect(equip).toHaveBeenCalledOnce()
    expect(previous.destroyed).toBe(true)
    expect(slot.alpha).toBe(0)
    const boardCenter = view
      .getChildByLabel('weapon.artwork-image')!
      .toGlobal({ x: 0, y: 0 })
    expect(boardCenter.x).toBeCloseTo(center.x)
    expect(boardCenter.y).toBeCloseTo(center.y)
    timelines[1].progress(1)
    await job
    expect(view.position).toMatchObject({ x: 800, y: 855 })
    expect(view.scale).toMatchObject({ x: 1, y: 1 })
    expect(slot.destroyed).toBe(true)
    expect(aura.destroyed).toBe(true)
    expect(play.children).toHaveLength(0)
  })

  it('equips a weapon whose card already belongs to the animation layer', async () => {
    const { play, slot, view, equip, timelines, layer } = entrance()
    // Both local hand removal and the opponent flight attach the slot first.
    play.reparentChild(slot)
    let completed = false
    let failure: unknown
    const job = play.presentWeaponEntrance(slot, view, layer, equip).then(
      () => {
        completed = true
      },
      (error: unknown) => {
        failure = error
      }
    )
    for (let pass = 0; pass < 10; pass++) {
      for (const timeline of timelines) timeline.progress(1)
      await Promise.resolve()
    }
    expect(failure).toBeUndefined()
    expect(completed).toBe(true)
    await job
    expect(equip).toHaveBeenCalledOnce()
    expect(view.parent).toBe(layer)
    expect(view.position).toMatchObject({ x: 800, y: 855 })
    expect(slot.destroyed).toBe(true)
    expect(play.children).toHaveLength(0)
  })

  it.each(['charge', 'settle'] as const)(
    'cleans up when disposed during %s',
    async (stage) => {
      const { play, slot, view, equip, timelines, layer } = entrance()
      const job = play.presentWeaponEntrance(slot, view, layer, equip)
      if (stage === 'settle') {
        timelines[0].progress(1)
        await Promise.resolve()
      }
      play.dispose()
      await job
      expect(slot.destroyed).toBe(true)
      if (stage === 'charge') {
        expect(equip).not.toHaveBeenCalled()
        expect(view.destroyed).toBe(true)
      } else {
        expect(equip).toHaveBeenCalledOnce()
        expect(view.parent).toBe(layer)
      }
    }
  )

  it('reveals an opponent weapon from one hidden hand card before equipping', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      remoteBackCount: number
      remoteBacks: Sprite[]
      ensureRemoteBacks(count: number): void
      createSlot(card: OpeningCard): Promise<GameCardSlot>
      presentRemoteWeaponPlayed(
        event: OpeningMatchEvent,
        card: OpeningCard
      ): Promise<void>
      presentWeaponEquipped(
        event: OpeningMatchEvent,
        adjustHand: boolean,
        slot: GameCardSlot
      ): Promise<void>
    }
    const slot = weaponSlot()
    internal.remoteBackCount = 3
    internal.ensureRemoteBacks(3)
    const create = vi.spyOn(internal, 'createSlot').mockResolvedValue(slot)
    const equip = vi.spyOn(internal, 'presentWeaponEquipped').mockResolvedValue()
    const timelines = pausedTimelines(value)
    const source = {
      instanceId: slot.instanceId,
      cardId: asCardId('basic_fiery_war_axe'),
      ownerId: internal.session.remoteParticipantId
    } as OpeningCard
    const event = {
      type: 'weapon-equipped',
      participantId: internal.session.remoteParticipantId,
      weapon: { instanceId: source.instanceId }
    } as OpeningMatchEvent
    const job = internal.presentRemoteWeaponPlayed(event, source)
    await Promise.resolve()
    expect(create).toHaveBeenCalledWith(source)
    expect(internal.remoteBackCount).toBe(2)
    expect(slot.card.visible).toBe(false)
    expect(equip).not.toHaveBeenCalled()
    timelines[0].progress(1)
    await Promise.resolve()
    timelines[1].progress(1)
    await job
    expect(equip).toHaveBeenCalledExactlyOnceWith(event, false, slot)
    expect(internal.remoteBackCount).toBe(2)
    expect(slot.destroyed).toBe(true)
  })
})

describe('local draw profiles', () => {
  it.each(['normal', 'hidden'] as const)(
    'preserves %s draw timing after removing fast draw',
    async (kind) => {
      const value = board()
      const internal = value as unknown as {
        animationScope: AnimationScope
        travelLayer: Container
        drawOrigins: WeakMap<Container, Sprite>
        animateDeckDeparture(
          target: Sprite,
          delay: number,
          profile?: 'hidden-draw'
        ): Promise<void>
      }
      const deck = new Sprite(Texture.WHITE),
        back = new Sprite(Texture.WHITE)
      value.addChild(deck)
      internal.travelLayer.addChild(back)
      internal.drawOrigins.set(back, deck)
      const timelines: gsap.core.Timeline[] = []
      const make = internal.animationScope.timeline.bind(internal.animationScope)
      vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
        const timeline = make(vars).pause()
        timelines.push(timeline)
        return timeline
      })
      const pending = internal.animateDeckDeparture(
        back,
        0,
        kind === 'hidden' ? 'hidden-draw' : undefined
      )
      const timeline = timelines[0]
      const reveal = CARD_DRAW_LAYOUT.localReveal
      expect(timeline.duration()).toBeCloseTo(
        kind === 'hidden'
          ? CARD_MOTION_LAYOUT.remoteDraw.duration
          : reveal.normalAscentDuration + reveal.peakHold + reveal.normalDescentDuration
      )
      if (kind === 'normal') {
        const tweens = timeline.getChildren(false, true, false) as gsap.core.Tween[]
        const progress = tweens[0].targets()[0] as { value: number }
        timeline.time(reveal.normalAscentDuration)
        const peak = progress.value
        timeline.time(reveal.normalAscentDuration + reveal.peakHold / 2)
        expect(progress.value).toBe(peak)
        timeline.time(
          reveal.normalAscentDuration +
            reveal.peakHold +
            reveal.normalDescentDuration / 2
        )
        expect(progress.value).toBeGreaterThan(peak)
      }
      timeline.progress(1)
      await pending
    }
  )

  it('uses the normal reveal path and lands in the actual hand slot', () => {
    const start: DrawCorners = [
      { x: 1700, y: 650 },
      { x: 1740, y: 640 },
      { x: 1742, y: 810 },
      { x: 1700, y: 800 }
    ]
    const end: DrawCorners = [
      { x: 1000, y: 880 },
      { x: 1186, y: 880 },
      { x: 1186, y: 1150 },
      { x: 1000, y: 1150 }
    ]
    const sample = createDrawProfileFlight(start, end, 620, 900, 'local-reveal', true)
    const first = sample(0)
    // The deck exposes part of a full card; it must never receive the full texture
    // squeezed into its painted half-card outline.
    expect(first.exposure).toBe(0.5)
    expect(first.plane!.width / first.plane!.height).toBeCloseTo(620 / 900)
    expect(first.visibleCorners).not.toEqual(first.corners)
    expect(first.visibleCorners!.slice(0, 2)).toEqual(first.corners.slice(0, 2))
    expect(first.front).toBe(false)
    const frames = [0.2, 0.4, 0.6, 0.8].map((progress) => sample(progress))
    frames.forEach((pose, index) => {
      expect(
        pose.corners.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
      ).toBe(true)
      if (index > 0) expect(pose.corners).not.toEqual(frames[index - 1].corners)
    })
    expect(frames[2].front).toBe(true)
    const last = sample(1)
    last.corners.forEach((point, index) => {
      expect(point.x).toBeCloseTo(end[index].x)
      expect(point.y).toBeCloseTo(end[index].y)
    })
    expect(last).toMatchObject({ front: true, magnification: 1, exposure: 1 })
  })

  it.each(
    [0, 9].flatMap((count) => ['local', 'remote'].map((source) => ({ count, source })))
  )(
    'uses normal draw from the $source deck into a hand of $count cards without a departure delay',
    async ({ count, source }) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        hand: GameHandView
        drawOrigins: WeakMap<Container, Sprite>
        createSlot(card: OpeningCard): Promise<GameCardSlot>
        prepareSlotAtDeck(slot: GameCardSlot): void
        addLocalCard(card: OpeningCard, sourceDeck: PlayerId): Promise<void>
        animateDeckDeparture(
          slot: GameCardSlot,
          delay: number,
          profile: string
        ): Promise<void>
      }
      for (let i = 0; i < count; i++) {
        const slot = mulliganSlot(`existing-${i}`)
        internal.hand.layer.addChild(slot)
        internal.hand.append({
          card: { instanceId: `existing-${i}`, cardId: asCardId('classic_wisp') },
          slot,
          restTransform: undefined,
          displaced: false
        })
      }
      const card = { instanceId: 'normal-draw', cardId: asCardId('classic_wisp') }
      const incoming = mulliganSlot(card.instanceId)
      const deck = new Sprite(Texture.WHITE)
      vi.spyOn(internal, 'createSlot').mockResolvedValue(incoming)
      vi.spyOn(internal, 'prepareSlotAtDeck').mockImplementation((slot) => {
        internal.drawOrigins.set(slot, deck)
      })
      vi.spyOn(internal.hand, 'configureSlot').mockImplementation(() => {})
      const depart = vi.spyOn(internal, 'animateDeckDeparture').mockResolvedValue()
      const layout = vi.spyOn(internal.hand, 'applyLayout')
      await internal.addLocalCard(
        card,
        source === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId
      )
      expect(layout).toHaveBeenCalledWith(
        expect.objectContaining({
          positionDuration: OPENING_TIMING.cardDeal,
          scaleDuration: OPENING_TIMING.cardDeal
        })
      )
      expect(depart).toHaveBeenCalledWith(incoming, 0, 'local-reveal')
      expect(incoming.parent).toBe(internal.hand.layer)
      expect(internal.hand.entries).toHaveLength(count + 1)
      deck.destroy()
    }
  )

  it.each(['default', 'turn-start', 'opening', 'public'] as const)(
    'routes the %s draw through its reveal and pause',
    async (kind) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        presentEvent(event: OpeningMatchEvent): Promise<void>
        addLocalCard(
          card: OpeningCard,
          sourceDeck?: PlayerId,
          profile?: string
        ): Promise<void>
        syncTurnHud(): void
        wait(duration: number): Promise<void>
      }
      const participantId = internal.session.localParticipantId
      const card = { instanceId: 'draw-profile', cardId: asCardId('classic_wisp') }
      const add = vi.spyOn(internal, 'addLocalCard').mockResolvedValue()
      vi.spyOn(internal, 'syncTurnHud').mockImplementation(() => {})
      const wait = vi.spyOn(internal, 'wait').mockResolvedValue()
      await internal.presentEvent(
        kind === 'opening'
          ? { type: 'opening-card-drawn', participantId, card }
          : {
              type: 'card-drawn',
              participantId,
              card,
              origin: 'deck',
              ...(kind === 'public' ? { publicReveal: true } : {}),
              ...(kind === 'turn-start' ? { reason: 'turn-start' as const } : {})
            }
      )
      expect(add).toHaveBeenCalledWith(
        card,
        participantId,
        kind === 'public' ? 'public-reveal' : 'local-reveal'
      )
      expect(wait).toHaveBeenCalledExactlyOnceWith(OPENING_TIMING.replacementPause)
    }
  )
})

describe('deck motion dispatch and ownership', () => {
  it('starts mulligan without shuffling either deck', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      deckViews: Map<PlayerId, DeckStackView>
      mulligan: GameMulliganView
      animationScope: AnimationScope
      presentMulligan(): Promise<void>
      dealRemoteCards(): Promise<void>
    }
    for (const side of ['local', 'remote'] as const) {
      const deck = new DeckStackView(
        { deck: Texture.WHITE, deckSliced: Texture.WHITE, fatigueDeck: Texture.WHITE },
        GAME_BOARD_LAYOUT.decks[side],
        0
      )
      deck.syncCount(30)
      value.addChild(deck)
      internal.deckViews.set(
        side === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId,
        deck
      )
    }
    const timeline = vi.spyOn(internal.animationScope, 'timeline')
    const present = vi.spyOn(internal.mulligan, 'present').mockResolvedValue()
    vi.spyOn(internal.mulligan, 'dealInitialCards').mockResolvedValue()
    vi.spyOn(internal.mulligan, 'presentPlayerTwoAnnouncement').mockResolvedValue()
    vi.spyOn(internal.mulligan, 'enableSelection').mockImplementation(() => {})
    vi.spyOn(internal, 'dealRemoteCards').mockResolvedValue()
    const pending = internal.presentMulligan()
    expect(present).toHaveBeenCalledOnce()
    await pending
    expect(timeline).not.toHaveBeenCalled()
  })

  it.each(['deal', 'return', 'replacement'] as const)(
    'keeps the remote mulligan %s below the dark overlay throughout its flight',
    async (stage) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        gameplayLayer: Container
        travelLayer: Container
        remoteHandLayer: Container
        remoteBacks: Sprite[]
        deckViews: Map<PlayerId, { drawOrigin: Sprite }>
        mulligan: GameMulliganView
        animationScope: AnimationScope
        bindRemoteHand(cards: readonly OpeningCard[]): void
        dealRemoteCards(start: number, end: number): Promise<void>
        presentRemoteMulligan(event: OpeningMatchEvent): Promise<void>
      }
      internal.mulligan.createLayer()
      internal.remoteHandLayer.visible = true
      const card = { instanceId: 'opening-remote', cardId: asCardId('classic_wisp') }
      internal.bindRemoteHand([card])
      const deck = new Sprite(Texture.WHITE)
      value.addChild(deck)
      internal.deckViews.set(internal.session.remoteParticipantId, { drawOrigin: deck })
      const timelines: gsap.core.Timeline[] = []
      const create = internal.animationScope.timeline.bind(internal.animationScope)
      vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
        const timeline = create(vars).pause()
        timelines.push(timeline)
        return timeline
      })
      const pending =
        stage === 'deal'
          ? internal.dealRemoteCards(0, 1)
          : internal.presentRemoteMulligan({
              type: 'mulligan-resolved',
              participantId: internal.session.remoteParticipantId,
              returnedCards: stage === 'return' ? [card] : [],
              replacementCards:
                stage === 'replacement'
                  ? [{ ...card, instanceId: 'replacement-remote' }]
                  : []
            })
      for (let i = 0; i < 5; i++) await Promise.resolve()
      internal.gameplayLayer.sortChildren()
      expect(
        internal.gameplayLayer.getChildIndex(internal.remoteHandLayer)
      ).toBeLessThan(internal.gameplayLayer.getChildIndex(internal.mulligan.layer))
      expect(internal.travelLayer.zIndex).toBeGreaterThan(
        internal.mulligan.layer.zIndex
      )
      for (const progress of [0, 0.15, 0.5, 0.95, 1]) {
        for (const timeline of timelines) timeline.progress(progress)
        expect(
          internal.travelLayer.children.some(
            (child) => child instanceof PerspectiveMesh
          )
        ).toBe(false)
        expect(
          internal.remoteHandLayer.children.filter(
            (child) => child instanceof PerspectiveMesh
          )
        ).toHaveLength(1)
        expect(
          internal.remoteBacks.every((back) => back.parent === internal.remoteHandLayer)
        ).toBe(true)
      }
      await pending
      expect(
        internal.remoteHandLayer.children.some(
          (child) => child instanceof PerspectiveMesh
        )
      ).toBe(false)
    }
  )

  it.each(
    ['local', 'remote'].flatMap((side) =>
      ['draw', 'overdraw', 'fatigue'].map((mode) => ({ side, mode }))
    )
  )(
    'serializes actual $side engine $mode events before the next queued action',
    async ({ side, mode }) => {
      const value = board()
      const scenario = createMatchScenario({ cardId: 'basic_arcane_intellect' })
      scenario.confirmBothMulligans()
      const session = new GameBoardSession({
        ...scenario,
        checkpoint: scenario.match.getCheckpoint()
      })
      Object.assign(value, { session })
      const internal = value as unknown as {
        session: GameBoardSession
        activePresentationState: OpeningMatchState | null
        presentResolutionEvents(events: readonly OpeningMatchEvent[]): Promise<void>
        presentEvent(event: OpeningMatchEvent): Promise<void>
        enqueuePresentation<T>(
          state: OpeningMatchState,
          present: () => Promise<T>
        ): Promise<T>
        presentDraw(): Promise<void>
        presentDeckBurn(): Promise<void>
        fatigueView: { present(): Promise<void> }
        combat: { showDamageIndicatorForCharacter(): void }
        presentCharacterStateChange(): void
        presentEffectResolved(): Promise<void>
        reconcileEffectMovement(): Promise<void>
        syncLocalHandCards(): void
        wait(): Promise<void>
      }
      const state = structuredClone(session.getState())
      const id =
        side === 'local' ? session.localParticipantId : session.remoteParticipantId
      Object.assign(state, { activePlayerId: id })
      const own = state.players.find((p) => p.participantId === id)!
      Object.assign(own.mana, { available: 10, maximum: 10 })
      if (mode === 'overdraw')
        Object.assign(own, {
          hand: Array.from({ length: 10 }, (_, i) => ({
            ...own.hand[0],
            creationOrdinal: 100 + i,
            instanceId: 'full-' + i
          }))
        })
      if (mode === 'overdraw') Object.assign(state, { nextEntityOrdinal: 200 })
      if (mode === 'fatigue') Object.assign(own, { deck: [] })
      const result = resolveCardPlay({
        state,
        participantId: id,
        cardInstanceId: own.hand[0].instanceId
      })
      expect(result.accepted, result.accepted ? undefined : result.message).toBe(true)
      const expected =
        mode === 'draw'
          ? ['draw', 'draw']
          : mode === 'overdraw'
            ? ['draw', 'burn']
            : ['fatigue', 'damage', 'fatigue', 'damage']
      const steps: string[] = [],
        releases: (() => void)[] = []
      const block = (name: string) => {
        steps.push(name)
        return new Promise<void>((resolve) => releases.push(resolve))
      }
      vi.spyOn(internal, 'presentDraw').mockImplementation(() => block('draw'))
      vi.spyOn(internal, 'presentDeckBurn').mockImplementation(() => block('burn'))
      vi.spyOn(internal.fatigueView, 'present').mockImplementation(() =>
        block('fatigue')
      )
      vi.spyOn(internal.combat, 'showDamageIndicatorForCharacter').mockImplementation(
        () => {
          steps.push('damage')
        }
      )
      vi.spyOn(internal, 'presentCharacterStateChange').mockImplementation(() => {})
      vi.spyOn(internal, 'presentEffectResolved').mockResolvedValue()
      vi.spyOn(internal, 'reconcileEffectMovement').mockResolvedValue()
      vi.spyOn(internal, 'syncLocalHandCards').mockImplementation(() => {})
      vi.spyOn(internal, 'wait').mockResolvedValue()
      const flush = async () => {
        for (let i = 0; i < 60; i++) await Promise.resolve()
      }
      const job = internal.enqueuePresentation(result.state, () =>
        internal.presentResolutionEvents(result.events)
      )
      const next = vi.fn(async () => {})
      const following = internal.enqueuePresentation(state, next)
      await flush()
      expect(steps).toEqual([expected[0]])
      expect(next).not.toHaveBeenCalled()
      expect(internal.activePresentationState).toBe(result.state)
      releases[0]()
      await flush()
      expect(steps).toEqual(mode === 'fatigue' ? expected.slice(0, 3) : expected)
      expect(next).not.toHaveBeenCalled()
      releases[1]()
      await Promise.all([job, following])
      expect(steps).toEqual(expected)
      expect(next).toHaveBeenCalledOnce()
    }
  )

  it.each(['local', 'remote'] as const)(
    'keeps %s Secret badges behind their actual arrival count',
    async (side) => {
      const internal = board() as unknown as {
        session: GameBoardSession
        pendingDeckSecretCounts: Map<PlayerId, number>
        secretZoneView: SecretZoneView
        syncSecrets(
          state: OpeningMatchState,
          events?: readonly OpeningMatchEvent[]
        ): void
      }
      const state = structuredClone(internal.session.getState())
      const id =
        side === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId
      const player = state.players.find((p) => p.participantId === id)!
      Object.assign(player, {
        secrets: [0, 1].map((i) => ({
          instanceId: 'secret-' + i,
          cardId: asCardId('classic_ice_barrier')
        }))
      })
      const events: OpeningMatchEvent[] = player.secrets!.map((card, index) => ({
        type: 'effect-resolved',
        revision: 1,
        sourceInstanceId: 'challenger',
        sourceCardId: null,
        controllerId: id,
        action: 'put-into-play',
        actionPath: 'test',
        deckToSecret: {
          sourceParticipantId: id,
          participantId: id,
          card,
          countAfter: index + 1
        }
      }))
      const sync = vi.spyOn(internal.secretZoneView, 'sync')
      internal.syncSecrets(state, events)
      expect(sync).toHaveBeenCalledWith(side, 0)
      sync.mockClear()
      internal.pendingDeckSecretCounts.set(id, 1)
      internal.syncSecrets(state)
      expect(sync).toHaveBeenCalledWith(side, 1)
      sync.mockClear()
      internal.pendingDeckSecretCounts.clear()
      internal.syncSecrets(state)
      expect(sync).toHaveBeenCalledWith(side, 2)
    }
  )

  it.each(['local', 'remote'] as const)(
    'burns a transferred card at its %s source deck',
    async (side) => {
      const internal = board() as unknown as {
        session: GameBoardSession
        createSlot(): Promise<GameCardSlot>
        prepareSlotAtDeck(slot: GameCardSlot, deck: unknown): void
        animateDeckDeparture(): Promise<void>
        presentEvent(event: OpeningMatchEvent): Promise<void>
      }
      const slot = mulliganSlot('stolen-burn')
      vi.spyOn(internal, 'createSlot').mockResolvedValue(slot)
      const prepare = vi.spyOn(internal, 'prepareSlotAtDeck')
      const depart = vi.spyOn(internal, 'animateDeckDeparture').mockResolvedValue()
      await internal.presentEvent({
        type: 'card-burned',
        origin: 'deck',
        sourceParticipantId:
          side === 'local'
            ? internal.session.localParticipantId
            : internal.session.remoteParticipantId,
        participantId:
          side === 'local'
            ? internal.session.remoteParticipantId
            : internal.session.localParticipantId,
        card: { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') }
      })
      expect(prepare).toHaveBeenCalledWith(slot, GAME_BOARD_LAYOUT.decks[side])
      expect(depart).toHaveBeenCalledOnce()
      expect(slot.destroyed).toBe(true)
    }
  )

  it.each(['deck', 'generated'] as const)(
    'discards a late %s draw after leaving the scene',
    async (origin) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        hand: GameHandView
        createSlot(card: OpeningCard): Promise<GameCardSlot>
        presentDraw(id: PlayerId, card: OpeningCard, source?: PlayerId): Promise<void>
        syncTurnHud(): void
      }
      const slot = mulliganSlot('late-draw')
      let release!: (slot: GameCardSlot) => void
      vi.spyOn(internal, 'createSlot').mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve
          })
      )
      const sync = vi.spyOn(internal, 'syncTurnHud')
      const id = internal.session.localParticipantId
      const pending = internal.presentDraw(
        id,
        { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') },
        origin === 'deck' ? id : undefined
      )
      value.dispose()
      release(slot)
      await pending
      expect(slot.destroyed).toBe(true)
      expect(internal.hand.entries).toHaveLength(0)
      expect(sync).not.toHaveBeenCalled()
    }
  )

  it.each([0, 2, 3])(
    'starts a single mulligan replacement immediately, even for row slot %i',
    async (index) => {
      const internal = board() as unknown as {
        session: GameBoardSession
        hand: GameHandView
        mulligan: GameMulliganView
        wait(): Promise<void>
        animateBodyToDeck(): Promise<void>
        createSlot(): Promise<GameCardSlot>
        presentLocalMulligan(event: OpeningMatchEvent): Promise<void>
      }
      const cards = [0, 1, 2, 3].map((i) => ({
        instanceId: 'kept-' + i,
        cardId: asCardId('classic_wisp')
      }))
      for (const card of cards)
        internal.hand.append({
          card,
          slot: mulliganSlot(card.instanceId),
          restTransform: undefined,
          displaced: false
        })
      const replacement = mulliganSlot('replacement')
      vi.spyOn(internal, 'wait').mockResolvedValue()
      vi.spyOn(internal, 'animateBodyToDeck').mockResolvedValue()
      vi.spyOn(internal, 'createSlot').mockResolvedValue(replacement)
      const animate = vi.spyOn(internal.mulligan, 'animateSlot').mockResolvedValue()
      await internal.presentLocalMulligan({
        type: 'mulligan-resolved',
        participantId: internal.session.localParticipantId,
        returnedCards: [cards[index]],
        replacementCards: [
          { instanceId: replacement.instanceId, cardId: asCardId('classic_wisp') }
        ]
      })
      expect(animate.mock.calls.find(([slot]) => slot === replacement)?.[4]).toBe(0)
      animate.mockClear()
      await internal.presentLocalMulligan({
        type: 'mulligan-resolved',
        participantId: internal.session.localParticipantId,
        returnedCards: [],
        replacementCards: []
      })
      expect(animate).not.toHaveBeenCalled()
    }
  )

  it.each(['local', 'remote'] as const)(
    'awaits both halves of a %s board/deck swap before continuing',
    async (side) => {
      const internal = board() as unknown as {
        session: GameBoardSession
        presentEffectResolved(event: OpeningMatchEvent): Promise<void>
        presentMinionCardMovement(movement: MinionCardMovement): Promise<void>
        presentMinionSummoned(event: OpeningMatchEvent): Promise<void>
      }
      const participantId =
        side === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId
      let finishReturn!: () => void, finishRecruit!: () => void
      const outgoing = vi
        .spyOn(internal, 'presentMinionCardMovement')
        .mockImplementation(
          () =>
            new Promise((resolve) => {
              finishReturn = resolve
            })
        )
      const incoming = vi.spyOn(internal, 'presentMinionSummoned').mockImplementation(
        () =>
          new Promise((resolve) => {
            finishRecruit = resolve
          })
      )
      const minion = {
        instanceId: 'incoming',
        cardId: asCardId('basic_chillwind_yeti')
      } as BoardMinion
      const movement: MinionCardMovement = {
        sourceInstanceId: 'outgoing',
        participantId,
        destination: 'deck',
        copy: false,
        cards: [{ instanceId: 'outgoing', cardId: asCardId('classic_wisp') }],
        replacedDeckCard: {
          participantId,
          instanceId: minion.instanceId,
          boardParticipantId: participantId,
          minion,
          position: 2
        }
      }
      let done = false
      const job = internal
        .presentEffectResolved({
          type: 'effect-resolved',
          revision: 1,
          action: 'swap',
          actionPath: 'swap',
          sourceInstanceId: 'goya',
          sourceCardId: null,
          controllerId: participantId,
          cardMovement: movement
        })
        .then(() => {
          done = true
        })
      expect(outgoing).toHaveBeenCalledWith(movement)
      expect(incoming).not.toHaveBeenCalled()
      finishReturn()
      await Promise.resolve()
      expect(incoming).toHaveBeenCalledWith({
        type: 'minion-summoned',
        sourceZone: 'deck',
        sourceParticipantId: participantId,
        participantId,
        minion,
        position: 2
      })
      expect(done).toBe(false)
      finishRecruit()
      await job
    }
  )

  it.each(
    ['local', 'remote'].flatMap((side) =>
      [false, true].map((cancel) => ({ side, cancel }))
    )
  )(
    'renders and cleans up a $side deck-to-Secret flight (cancel: $cancel)',
    async ({ side, cancel }) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        animationScope: AnimationScope
        deckViews: Map<PlayerId, { drawOrigin: Sprite }>
        deckMotionVisuals: Set<CardMotionVisual>
        deckAdditionBodies: Set<Container>
        activeDepartureSlots: Set<GameCardSlot>
        secretZoneView: SecretZoneView
        createSlot(): Promise<GameCardSlot>
        presentEffectResolved(event: OpeningMatchEvent): Promise<void>
      }
      const participantId =
        side === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId
      const deck = new Sprite(Texture.WHITE)
      value.addChild(deck)
      vi.spyOn(internal.deckViews, 'get').mockReturnValue({ drawOrigin: deck })
      const slot = mulliganSlot('secret')
      const face = new Graphics().rect(0, 0, 620, 900).fill(0xffffff)
      face.position.set(-310, -900)
      slot.addChild(face)
      Object.assign(slot, { card: face })
      const createSlot = vi.spyOn(internal, 'createSlot').mockResolvedValue(slot)
      const timelines: gsap.core.Timeline[] = []
      const create = internal.animationScope.timeline.bind(internal.animationScope)
      vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
        const timeline = create(vars).pause()
        timelines.push(timeline)
        return timeline
      })
      const badge = vi.spyOn(internal.secretZoneView, 'sync')
      const job = internal.presentEffectResolved({
        type: 'effect-resolved',
        revision: 1,
        sourceInstanceId: 'scientist',
        sourceCardId: null,
        controllerId: participantId,
        action: 'put-into-play',
        actionPath: 'test',
        deckToSecret: {
          sourceParticipantId: participantId,
          participantId,
          card: { instanceId: 'secret', cardId: asCardId('classic_ice_barrier') },
          countAfter: 1
        }
      })
      await Promise.resolve()
      expect(timelines).toHaveLength(1)
      expect(badge).not.toHaveBeenCalled()
      const flight = [...internal.deckMotionVisuals][0]
      expect(flight.playback.sample(flight.playback.duration).front).toBe(
        side === 'local'
      )
      expect(createSlot).toHaveBeenCalledTimes(side === 'local' ? 1 : 0)
      if (cancel) value.dispose()
      else timelines[0].progress(1)
      await job
      if (cancel) expect(badge).not.toHaveBeenCalled()
      else expect(badge).toHaveBeenCalledWith(side, 1)
      expect(flight.mesh.destroyed).toBe(true)
      expect(
        internal.deckMotionVisuals.size +
          internal.deckAdditionBodies.size +
          internal.activeDepartureSlots.size
      ).toBe(0)
      if (!slot.destroyed) slot.destroy({ children: true })
    }
  )

  it('pauses and resumes fatigue with the board, including presentations started while paused', async () => {
    const value = board()
    const fatigue = (
      value as unknown as {
        fatigueView: {
          animations: AnimationScope
          present(n: number, side: 'local'): Promise<void>
        }
      }
    ).fatigueView
    const timelines: gsap.core.Timeline[] = []
    const create = fatigue.animations.timeline.bind(fatigue.animations)
    vi.spyOn(fatigue.animations, 'timeline').mockImplementation((vars) => {
      const timeline = create(vars)
      timelines.push(timeline)
      return timeline
    })
    value.pauseAnimations()
    const job = fatigue.present(2, 'local')
    expect(timelines[0].paused()).toBe(true)
    value.resumeAnimations()
    expect(timelines[0].paused()).toBe(false)
    value.pauseAnimations()
    expect(timelines[0].paused()).toBe(true)
    value.dispose()
    await job
  })

  it('discards a local mulligan replacement loaded after board disposal', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      hand: GameHandView
      mulligan: GameMulliganView
      wait(duration: number): Promise<void>
      createSlot(card: OpeningCard): Promise<GameCardSlot>
      presentLocalMulligan(event: OpeningMatchEvent): Promise<void>
    }
    const late = mulliganSlot('late-replacement')
    let release!: (slot: GameCardSlot) => void
    vi.spyOn(internal, 'wait').mockResolvedValue()
    const load = vi.spyOn(internal, 'createSlot').mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const animate = vi.spyOn(internal.mulligan, 'animateSlot')
    const pending = internal.presentLocalMulligan({
      type: 'mulligan-resolved',
      participantId: internal.session.localParticipantId,
      returnedCards: [],
      replacementCards: [
        { instanceId: late.instanceId, cardId: asCardId('classic_wisp') }
      ]
    })
    for (let i = 0; i < 4; i++) await Promise.resolve()
    expect(load).toHaveBeenCalledOnce()
    value.dispose()
    release(late)
    await expect(pending).resolves.toBeUndefined()
    expect(late.destroyed).toBe(true)
    expect(internal.hand.entries).toHaveLength(0)
    expect(animate).not.toHaveBeenCalled()
  })

  it('uses return timing for mulligan samplers and live replacements', async () => {
    const value = board()
    const internal = value as unknown as {
      animationScope: AnimationScope
      travelLayer: Container
      drawOrigins: WeakMap<Container, Sprite>
      animateDeckDeparture(back: Sprite, delay: number, profile: string): Promise<void>
    }
    const configured = CARD_MOTION_LAYOUT.mulligan.return
    const deck = new Sprite(Texture.WHITE),
      back = new Sprite(Texture.WHITE)
    value.addChild(deck)
    internal.travelLayer.addChild(back)
    internal.drawOrigins.set(back, deck)
    const timelines: gsap.core.Timeline[] = []
    const create = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const timeline = create(vars).pause()
      timelines.push(timeline)
      return timeline
    })
    try {
      // Distinct durations catch accidental use of deal timing; restore live tuning below.
      Object.assign(CARD_MOTION_LAYOUT.mulligan, { return: configured + 0.4 })
      const corners: DrawCorners = [
        { x: 0, y: 0 },
        { x: 620, y: 0 },
        { x: 620, y: 900 },
        { x: 0, y: 900 }
      ]
      for (const profile of ['mulligan-return', 'mulligan-replacement'] as const)
        expect(
          createCardMotion(profile, { start: corners, end: corners }).duration
        ).toBe(CARD_MOTION_LAYOUT.mulligan.return)
      const pending = internal.animateDeckDeparture(back, 0, 'mulligan-replacement')
      expect(timelines).toHaveLength(1)
      expect(timelines[0].duration()).toBeCloseTo(CARD_MOTION_LAYOUT.mulligan.return)
      timelines[0].progress(1)
      await pending
    } finally {
      Object.assign(CARD_MOTION_LAYOUT.mulligan, { return: configured })
    }
  })
  function remoteFixture() {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      remoteBacks: Sprite[]
      remoteBackCount: number
      remoteBackIds: WeakMap<Sprite, string>
      bindRemoteHand(cards: readonly OpeningCard[]): void
      presentEvent(event: OpeningMatchEvent): Promise<void>
      presentRemoteMulligan(
        event: Extract<OpeningMatchEvent, { type: 'mulligan-resolved' }>
      ): Promise<void>
      animateBodyToDeck(
        body: Container,
        deck: unknown,
        index: number,
        profile: string,
        hidden: boolean
      ): Promise<void>
      animateBackToHand(
        back: Sprite,
        index: number,
        count: number,
        duration: number,
        stagger: number
      ): Promise<void>
    }
    const cards = [0, 1, 2].map((index) => ({
      instanceId: 'remote-' + index,
      cardId: asCardId('classic_wisp')
    }))
    internal.bindRemoteHand(cards)
    return { value, internal, cards, remote: internal.session.remoteParticipantId }
  }
  it('keeps a traded remote back owned until its insertion finishes', async () => {
    const { internal, cards, remote } = remoteFixture()
    const back = internal.remoteBacks[1]
    let finish!: () => void
    const fly = vi.spyOn(internal, 'animateBodyToDeck').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const pending = internal.presentEvent({
      type: 'card-traded',
      participantId: remote,
      cardInstanceId: cards[1].instanceId
    })
    expect(fly).toHaveBeenCalledWith(
      back,
      GAME_BOARD_LAYOUT.decks.remote,
      0,
      'trade',
      true
    )
    expect(back.destroyed).toBe(false)
    expect(internal.remoteBackCount).toBe(3)
    finish()
    await pending
    expect(back.destroyed).toBe(true)
    expect(
      internal.remoteBacks.map((back) => internal.remoteBackIds.get(back))
    ).toEqual(['remote-0', 'remote-2'])
  })
  it('finishes every remote mulligan return before creating replacement flights', async () => {
    const { internal, cards, remote } = remoteFixture()
    const finishes: Array<() => void> = []
    vi.spyOn(internal, 'animateBodyToDeck').mockImplementation(
      () => new Promise((resolve) => finishes.push(resolve))
    )
    const draw = vi.spyOn(internal, 'animateBackToHand').mockResolvedValue()
    const replacements = [3, 4].map((index) => ({
      instanceId: 'remote-' + index,
      cardId: asCardId('classic_wisp')
    }))
    const pending = internal.presentRemoteMulligan({
      type: 'mulligan-resolved',
      participantId: remote,
      returnedCards: [cards[0], cards[2]],
      replacementCards: replacements
    })
    finishes[0]()
    await Promise.resolve()
    expect(draw).not.toHaveBeenCalled()
    finishes[1]()
    await pending
    expect(draw).toHaveBeenCalledTimes(2)
    expect(internal.remoteBackCount).toBe(3)
    expect(
      internal.remoteBacks.map((back) => internal.remoteBackIds.get(back))
    ).toEqual(['remote-1', 'remote-3', 'remote-4'])
  })
  it('routes an existing hand identity through hand-return instead of materializing a copy', async () => {
    const value = board(),
      internal = value as unknown as {
        session: GameBoardSession
        hand: GameHandView
        activeDepartureSlots: Set<GameCardSlot>
        presentEffectResolved(event: OpeningMatchEvent): Promise<void>
        animateBodyToDeck(
          body: Container,
          deck: unknown,
          index: number,
          profile: string,
          hidden: boolean
        ): Promise<void>
        syncSecrets(): void
      }
    const card = { instanceId: 'return-to-deck', cardId: asCardId('classic_wisp') },
      slot = mulliganSlot(card.instanceId)
    internal.hand.layer.addChild(slot)
    internal.hand.append({ card, slot, restTransform: undefined, displaced: false })
    const fly = vi.spyOn(internal, 'animateBodyToDeck').mockResolvedValue()
    vi.spyOn(internal, 'syncSecrets').mockImplementation(() => {})
    await internal.presentEffectResolved({
      type: 'effect-resolved',
      revision: 1,
      controllerId: internal.session.localParticipantId,
      sourceInstanceId: 'spell',
      sourceCardId: card.cardId,
      action: 'shuffle-into-deck',
      actionPath: 'test',
      deckAddition: {
        id: 'return',
        participantId: internal.session.localParticipantId,
        sourceInstanceId: card.instanceId,
        cards: [{ card, visibleTo: 'all' }]
      }
    })
    expect(fly).toHaveBeenCalledWith(
      slot,
      GAME_BOARD_LAYOUT.decks.local,
      0,
      'hand-return',
      false
    )
    expect(internal.hand.entries).toHaveLength(0)
    expect(slot.destroyed).toBe(true)
    expect(internal.activeDepartureSlots.size).toBe(0)
  })
  it.each(['local', 'remote'] as const)(
    'awaits each %s recruit in a mixed summon batch',
    async (side) => {
      const internal = board() as unknown as {
        session: GameBoardSession
        presentMinionSummoned(event: OpeningMatchEvent): Promise<void>
        presentMinionSummonBatch(events: readonly OpeningMatchEvent[]): Promise<void>
      }
      const events = [0, 1].map(
        (index) =>
          ({
            type: 'minion-summoned',
            participantId:
              side === 'local'
                ? internal.session.localParticipantId
                : internal.session.remoteParticipantId,
            ...(index === 1 ? { sourceZone: 'deck' } : {}),
            minion: { instanceId: 'recruit-' + index }
          }) as OpeningMatchEvent
      )
      const releases: (() => void)[] = []
      const summon = vi
        .spyOn(internal, 'presentMinionSummoned')
        .mockImplementation(() => new Promise((resolve) => releases.push(resolve)))
      const pending = internal.presentMinionSummonBatch(events)
      expect(summon).toHaveBeenCalledTimes(1)
      releases[0]()
      await Promise.resolve()
      expect(summon).toHaveBeenCalledTimes(2)
      releases[1]()
      await pending
      expect(summon.mock.calls.map(([event]) => event)).toEqual(events)
    }
  )
})

describe('Joust reveal choreography', () => {
  it('uses a temporary face for a remote public draw and restores its hand back', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      remoteBackCount: number
      remoteBacks: Sprite[]
      activeDepartureSlots: Set<GameCardSlot>
      deckViews: Map<PlayerId, { drawOrigin: Sprite }>
      drawOrigins: WeakMap<GameCardSlot | Sprite, Sprite>
      createSlot(card: OpeningCard): Promise<GameCardSlot>
      animateDeckDeparture(
        slot: GameCardSlot,
        delay: number,
        profile: string
      ): Promise<void>
      syncTurnHud(): void
      wait(duration: number): Promise<void>
      presentEvent(event: OpeningMatchEvent): Promise<void>
    }
    const remote = internal.session.remoteParticipantId
    const deck = new Sprite(Texture.WHITE)
    value.addChild(deck)
    vi.spyOn(internal.deckViews, 'get').mockReturnValue({ drawOrigin: deck })
    const slot = Object.assign(mulliganSlot('public-draw'), {
      card: { renderedHeight: 900 }
    })
    vi.spyOn(internal, 'createSlot').mockResolvedValue(slot)
    vi.spyOn(internal, 'syncTurnHud').mockImplementation(() => {})
    vi.spyOn(internal, 'wait').mockResolvedValue()
    let finish!: () => void
    const animate = vi.spyOn(internal, 'animateDeckDeparture').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const count = internal.remoteBackCount
    const pending = internal.presentEvent({
      type: 'card-drawn',
      participantId: remote,
      publicReveal: true,
      origin: 'deck',
      card: { instanceId: 'public-draw', cardId: asCardId('classic_wisp') }
    })
    for (let i = 0; i < 4; i++) await Promise.resolve()
    const back = internal.remoteBacks.at(-1)!
    expect(animate).toHaveBeenCalledWith(slot, 0, 'remote-public-reveal')
    expect(internal.drawOrigins.get(slot)).toBe(deck)
    expect(internal.remoteBackCount).toBe(count + 1)
    expect(back.visible).toBe(false)
    finish()
    await pending
    expect(back.visible).toBe(true)
    expect(slot.destroyed).toBe(true)
    expect(internal.activeDepartureSlots.size).toBe(0)
  })

  it.each(['dispose', 'asset failure'] as const)(
    'releases prepared cards after %s',
    async (mode) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        activeDepartureSlots: Set<GameCardSlot>
        createSlot(card: OpeningCard): Promise<GameCardSlot>
        presentEffectResolved(event: OpeningMatchEvent): Promise<void>
      }
      const first = mulliganSlot('prepared')
      const late = mulliganSlot('late')
      let resolveLate!: (slot: GameCardSlot) => void
      let rejectLate!: (error: Error) => void
      vi.spyOn(internal, 'createSlot')
        .mockResolvedValueOnce(first)
        .mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              resolveLate = resolve
              rejectLate = reject
            })
        )
      const local = internal.session.localParticipantId
      const remote = internal.session.remoteParticipantId
      const pending = internal.presentEffectResolved({
        type: 'effect-resolved',
        revision: 1,
        sourceInstanceId: 'jouster',
        sourceCardId: asCardId('the_grand_tournament_gadgetzan_jouster'),
        controllerId: local,
        action: 'joust',
        actionPath: 'test',
        cardReveal: {
          id: 'cancelled-reveal',
          comparison: { winnerId: null },
          cards: [local, remote].map((participantId, index) => ({
            participantId,
            origin: 'deck',
            card: { instanceId: `card-${index}`, cardId: asCardId('classic_wisp') }
          }))
        }
      })
      await Promise.resolve()
      if (mode === 'dispose') value.dispose()
      else rejectLate(new Error('Artwork unavailable'))
      await pending
      expect(first.destroyed).toBe(true)
      expect(internal.activeDepartureSlots.size).toBe(0)
      if (mode === 'dispose') {
        resolveLate(late)
        await Promise.resolve()
        expect(late.destroyed).toBe(true)
      } else late.destroy({ children: true })
    }
  )

  it('keeps the two peaks separated even at the pulse maximum', () => {
    const corners: DrawCorners = [
      { x: 0, y: 0 },
      { x: 620, y: 0 },
      { x: 620, y: 900 },
      { x: 0, y: 900 }
    ]
    const progress =
      CARD_DRAW_LAYOUT.localReveal.reveal.at(-1)!.at /
      CARD_DRAW_LAYOUT.localReveal.duration
    const poses = [CARD_REVEAL_LAYOUT.remote, CARD_REVEAL_LAYOUT.local].map(
      (placement) =>
        createDrawProfileFlight(
          corners,
          corners,
          620,
          900,
          'public-reveal',
          true,
          placement.position
        )(progress)
    )
    expect(poses.every((pose) => pose.front)).toBe(true)
    const center = (pose: (typeof poses)[number]) =>
      pose.corners.reduce((sum, p) => sum + p.y / 4, 0)
    const half =
      (900 * CARD_REVEAL_LAYOUT.local.scale!.y * CARD_REVEAL_LAYOUT.pulseScale) / 2
    expect(center(poses[0]) + half).toBeLessThan(center(poses[1]) - half)
  })

  it.each(['local', 'remote', 'interrupt', null] as const)(
    'waits for both faces, holds, and cleans up (winner=%s)',
    async (winner) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        animationScope: AnimationScope
        activeDepartureSlots: Set<GameCardSlot>
        deckMotionVisuals: Set<CardMotionVisual>
        deckViews: Map<PlayerId, { drawOrigin: Sprite }>
        createSlot(card: OpeningCard): Promise<GameCardSlot>
        presentEffectResolved(event: OpeningMatchEvent): Promise<void>
      }
      const local = internal.session.localParticipantId
      const remote = internal.session.remoteParticipantId
      const deck = new Sprite(Texture.WHITE)
      value.addChild(deck)
      vi.spyOn(internal.deckViews, 'get').mockReturnValue({ drawOrigin: deck })
      const cards = [local, remote].map((id, index) => ({
        participantId: id,
        origin: 'deck' as const,
        card: { instanceId: `reveal-${index}`, cardId: asCardId('classic_wisp') }
      }))
      const makeSlot = (id: string): GameCardSlot => {
        const slot = mulliganSlot(id)
        const face = new Sprite(Texture.WHITE)
        face.width = 620
        face.height = 900
        face.position.set(-310, -900)
        slot.addChild(face)
        Object.assign(face, {
          createAppearanceSnapshot: () =>
            RenderTexture.create({ width: 620, height: 900 })
        })
        return Object.assign(slot, { card: face }) as unknown as GameCardSlot
      }
      const slots = cards.map((entry) => makeSlot(entry.card.instanceId))
      let release!: (slot: GameCardSlot) => void
      vi.spyOn(internal, 'createSlot')
        .mockResolvedValueOnce(slots[0])
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = resolve
            })
        )
      const timeline = vi.spyOn(internal.animationScope, 'timeline')
      const update = vi.spyOn(CardMotionVisual.prototype, 'update')
      let finished = false
      const pending = internal
        .presentEffectResolved({
          type: 'effect-resolved',
          revision: 1,
          sourceInstanceId: 'jouster',
          sourceCardId: asCardId('the_grand_tournament_gadgetzan_jouster'),
          controllerId: remote,
          action: 'joust',
          actionPath: 'test',
          cardReveal: {
            id: 'joust-1',
            cards,
            comparison: {
              winnerId: winner === 'local' ? local : winner ? remote : null
            }
          }
        })
        .then(() => {
          finished = true
        })
      await Promise.resolve()
      expect(update).not.toHaveBeenCalled()
      release(slots[1])
      for (let i = 0; i < 8; i++) await Promise.resolve()
      const flight = timeline.mock.results.at(-1)!.value as gsap.core.Timeline
      flight.pause()
      expect(internal.deckMotionVisuals.size).toBe(2)
      const show =
        CARD_MOTION_LAYOUT.revealOnly.show + CARD_MOTION_LAYOUT.revealOnly.flip
      expect(flight.duration()).toBeCloseTo(
        show + (winner ? 0.24 : 0) + CARD_MOTION_LAYOUT.revealOnly.hold
      )
      flight.time(winner ? show + 0.12 : show)
      if (winner)
        expect(
          update.mock.calls.some((call) => Math.abs((call[1] ?? 1) - 1.1) < 0.001)
        ).toBe(true)
      expect(finished).toBe(false)
      if (winner === 'interrupt') value.dispose()
      else {
        flight.progress(1)
        for (let i = 0; i < 8; i++) await Promise.resolve()
        // The reveal now returns both real cards to their decks before finishing.
        expect(finished).toBe(false)
        for (const result of timeline.mock.results.slice(-2)) result.value.progress(1)
      }
      await pending
      expect(slots.every((slot) => slot.destroyed)).toBe(true)
      expect(internal.deckMotionVisuals.size).toBe(0)
      expect(internal.activeDepartureSlots.size).toBe(0)
    }
  )
})

describe('match interaction frame ordering', () => {
  it.each(['remove', 'reconcile'] as const)(
    'releases a dying selected attacker on %s and keeps pointer frames running',
    async (operation) => {
      const value = board()
      const internal = value as unknown as {
        options: { cursor?: unknown }
        session: GameBoardSession
        selectedCombatView: MinionView | null
        pendingBoardPointer: { globalX: number; globalY: number; target: null }
        insertLocalMinionView(position: number, view: MinionView): void
        removeMinionView(view: MinionView): void
        syncMinionRowAttackability(
          views: readonly MinionView[],
          state: OpeningMatchState,
          ownerId: PlayerId
        ): void
        selectAttacker(view: MinionView): void
        updateShadows(deltaMS: number): void
      }
      const cursor = {
        setTargeting: vi.fn(),
        setTargetingVisualScale: vi.fn(),
        setContextVariant: vi.fn(),
        setOverrideVariant: vi.fn()
      }
      internal.options.cursor = cursor
      const view = await MinionView.create(
        {
          label: 'selected-dying-highmane',
          attack: 6,
          health: 2,
          maxHealth: 5,
          legendary: false,
          taunt: false,
          enraged: false,
          divineShield: false,
          frozen: false,
          stealth: false,
          deathrattle: true,
          poisonous: false,
          aura: false,
          trigger: false,
          inspire: false,
          windfury: false,
          spellDamage: false,
          lifesteal: false,
          elusive: false,
          immune: false
        },
        new Proxy({} as MinionViewTextures, { get: () => Texture.WHITE }),
        Texture.WHITE
      )
      view.instanceId = 'dying-highmane'
      view.ownerId = internal.session.localParticipantId
      internal.insertLocalMinionView(0, view)
      view.setCanAttack(true)
      view.setTargetable(true)
      view.setSelected(true)
      internal.selectedCombatView = view
      cursor.setTargeting(true)

      // The engine has already removed Highmane, while its view is still visible.
      if (operation === 'remove') internal.removeMinionView(view)
      else {
        internal.syncMinionRowAttackability(
          [view],
          internal.session.match.getState(),
          internal.session.localParticipantId
        )
        expect(view.isCanAttack()).toBe(false)
        expect(view.isTargetable()).toBe(false)
        internal.selectAttacker(view)
      }
      expect(internal.selectedCombatView).toBeNull()
      expect(cursor.setTargeting).toHaveBeenLastCalledWith(false)
      if (operation === 'remove') expect(view.destroyed).toBe(true)

      vi.spyOn(internal, 'updateShadows').mockImplementation(() => undefined)
      for (const globalX of [100, 300]) {
        internal.pendingBoardPointer = { globalX, globalY: 100, target: null }
        expect(() => value.updateFrame(16)).not.toThrow()
      }
      expect(cursor.setTargetingVisualScale).toHaveBeenCalledTimes(2)
    }
  )

  it('prepares only a stationary hover and lets pickup and scene warmup bypass its dwell', () => {
    const value = board()
    const internal = value as unknown as {
      hand: GameHandView
      updateLocalBoardPreview(point: { x: number; y: number }): void
    }
    vi.spyOn(internal, 'updateLocalBoardPreview').mockImplementation(() => undefined)
    const transforms = layoutHand(3)
    const entries = transforms.map((rest, index) => {
      const card = Object.assign(new Container(), {
        plan: { width: 620, template: 'minion' },
        renderedHeight: 900,
        createAppearanceSnapshot: vi.fn(() =>
          RenderTexture.create({ width: 620, height: 900 })
        ),
        flushAppearanceSnapshot: vi.fn()
      })
      card.addChild(new Sprite(Texture.WHITE))
      const slot = Object.assign(mulliganSlot(`prepared-card-${index}`), {
        card,
        playableOutlineTexture: Texture.WHITE,
        suppressPlayableOutline: vi.fn(),
        isPlayableOutlineEnabled: () => true,
        getPlayableOutlinePalette: () => 'blue' as const,
        getPlayableOutlineTuning: () => undefined,
        getPlayableOutlinePreset: () => 'card' as const
      })
      slot.addChild(card)
      slot.position.set(rest.x, rest.y)
      internal.hand.layer.addChild(slot)
      const entry = {
        card: { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') },
        slot,
        restTransform: rest,
        displaced: false
      }
      internal.hand.append(entry)
      return entry
    })
    const drag = internal.hand.drag
    for (const index of [0, 1, 0, 2, 1]) {
      drag.prepare(entries[index]!.slot)
      drag.update(HAND_PREPARATION_DWELL_MS / 2)
    }
    for (const entry of entries)
      expect(entry.slot.card.createAppearanceSnapshot).not.toHaveBeenCalled()

    // A duplicate request for the same candidate must not restart its dwell.
    drag.prepare(entries[1]!.slot)
    drag.update(HAND_PREPARATION_DWELL_MS / 2 - 1)
    expect(entries[1]!.slot.card.createAppearanceSnapshot).not.toHaveBeenCalled()
    // A slow sweep can remain over one card longer than the dwell. Each move
    // postpones preparation even though that candidate has not changed.
    for (let move = 0; move < 3; move++) {
      drag.deferPreparation()
      drag.update(HAND_PREPARATION_DWELL_MS - 1)
      expect(entries[1]!.slot.card.createAppearanceSnapshot).not.toHaveBeenCalled()
    }
    drag.update(1)
    drag.update(HAND_PREPARATION_DWELL_MS)
    expect(entries[1]!.slot.card.createAppearanceSnapshot).toHaveBeenCalledOnce()

    drag.prepare(entries[0]!.slot)
    drag.update(HAND_PREPARATION_DWELL_MS - 1)
    drag.prepare(null)
    drag.update(HAND_PREPARATION_DWELL_MS)
    expect(entries[0]!.slot.card.createAppearanceSnapshot).not.toHaveBeenCalled()

    const picked = entries[2]!
    drag.prepare(picked.slot)
    drag.begin(2, picked.restTransform, 17)
    expect(picked.slot.card.createAppearanceSnapshot).not.toHaveBeenCalled()
    drag.update(1)
    expect(picked.slot.card.createAppearanceSnapshot).toHaveBeenCalledOnce()
    expect(picked.slot.card.visible).toBe(false)
    drag.releaseForTargeting(picked)

    drag.prepare(entries[0]!.slot, true)
    drag.update(1)
    expect(entries[0]!.slot.card.createAppearanceSnapshot).toHaveBeenCalledOnce()
  })

  it('rebuilds changed held-card bounds without losing tilt or shadow ownership', () => {
    const value = board()
    const { options } = value as unknown as { options: GameBoardViewOptions }
    const pool = new HandCardPerspectivePool(options.renderer)
    const slot = mulliganSlot('changed-appearance')
    const card = Object.assign(new Container(), {
      plan: { width: 620 },
      renderedHeight: 900,
      appearanceRevision: 0,
      createAppearanceSnapshot: (
        _renderer: unknown,
        frame: { width: number; height: number }
      ) => RenderTexture.create({ width: frame.width, height: frame.height }),
      flushAppearanceSnapshot: vi.fn()
    })
    const artwork = new Sprite(Texture.WHITE)
    artwork.width = 620
    artwork.height = 900
    card.addChild(artwork)
    slot.addChild(card)
    try {
      const held = pool.acquire(card as unknown as CardView)
      held.setTarget({ x: 0.4, y: -0.25 })
      held.update()
      const oldMesh = slot.children.find(
        (child) => child instanceof PerspectiveMesh
      ) as PerspectiveMesh
      const geometry = vi.spyOn(oldMesh.geometry, 'destroy')
      artwork.width = 700
      card.appearanceRevision += 1
      held.update()
      pool.flush()
      const mesh = slot.children.find(
        (child) => child instanceof PerspectiveMesh
      ) as PerspectiveMesh
      expect(mesh).not.toBe(oldMesh)
      expect(geometry).toHaveBeenCalledExactlyOnceWith(true)
      expect(card.visible).toBe(false)
      expect(getShadowCaster(slot)?.visual).toBe(mesh)
      expect(held.captureCorners().topLeft).not.toEqual({ x: 0, y: 0 })
      pool.release(held)
      expect(card.visible).toBe(true)
      expect(getShadowCaster(slot)?.visual).toBe(card)
    } finally {
      pool.dispose()
      slot.destroy({ children: true })
    }
  })

  it('bounds prepared drag resources and keeps the last held card ready', () => {
    const value = board()
    const { options } = value as unknown as { options: GameBoardViewOptions }
    const pool = new HandCardPerspectivePool(options.renderer)
    const parent = new Container()
    const textures: RenderTexture[] = []
    const cards = [0, 1, 2].map(() => {
      const card = Object.assign(new Container(), {
        plan: { width: 620 },
        renderedHeight: 900,
        createAppearanceSnapshot: () => {
          const texture = RenderTexture.create({ width: 620, height: 900 })
          textures.push(texture)
          return texture
        },
        flushAppearanceSnapshot: vi.fn()
      })
      card.addChild(new Sprite(Texture.WHITE))
      parent.addChild(card)
      return card as unknown as CardView
    })
    try {
      pool.prepare(cards[0]!)
      const held = pool.acquire(cards[0]!)
      pool.release(held)
      pool.prepare(cards[1]!)
      pool.prepare(cards[2]!)
      expect(textures.map((texture) => texture.destroyed)).toEqual([false, true, false])
      expect(pool.acquire(cards[0]!)).toBe(held)
      pool.release(held)
      cards[0]!.destroy({ children: true })
      expect(textures[0]!.destroyed).toBe(true)
    } finally {
      pool.dispose()
      parent.destroy({ children: true })
    }
    expect(textures.every((texture) => texture.destroyed)).toBe(true)
  })

  it('processes gesture evidence immediately and board visuals once before shadows', () => {
    const value = board()
    const internal = value as unknown as {
      hand: GameHandView
      updateTargetGesture(event: FederatedPointerEvent): void
      updateHeroPowerHover(point: { x: number; y: number } | null): void
      flushBoardPointerVisuals(): void
    }
    const order: string[] = []
    const gesture = vi
      .spyOn(internal, 'updateTargetGesture')
      .mockImplementation(() => undefined)
    const hover = vi
      .spyOn(internal, 'updateHeroPowerHover')
      .mockImplementation(() => order.push('pointer'))
    vi.spyOn(internal.hand.drag, 'update').mockImplementation(() => order.push('drag'))
    vi.spyOn(value, 'updateShadows').mockImplementation(() => order.push('shadow'))
    expect(value.listenerCount('pointermove')).toBe(0)
    expect(value.listenerCount('globalpointermove')).toBe(1)
    for (const x of [800, 900])
      value.emit('globalpointermove', {
        pointerId: 1,
        globalX: x,
        globalY: 600,
        target: value
      } as unknown as FederatedPointerEvent)
    expect(gesture).toHaveBeenCalledTimes(2)
    expect(hover).not.toHaveBeenCalled()
    value.updateFrame(16)
    expect(order).toEqual(['drag', 'pointer', 'shadow'])
    expect(hover).toHaveBeenCalledExactlyOnceWith({ x: 900, y: 600 })
    value.updateFrame(16)
    expect(hover).toHaveBeenCalledOnce()
  })

  it('caches CSS bounds and converts logical renderer points independently of DPI', () => {
    const value = board()
    const internal = value as unknown as {
      options: GameBoardViewOptions
      toRendererPoint(x: number, y: number): { x: number; y: number }
      toCursorTargetPoint(x: number, y: number): { x: number; y: number }
      invalidateCanvasBounds(): void
    }
    const rect = vi
      .spyOn(internal.options.renderer.canvas, 'getBoundingClientRect')
      .mockReturnValue({ left: 20, top: 10, width: 960, height: 540 } as DOMRect)
    Object.assign(internal.options.renderer, {
      width: 3840,
      height: 2160,
      resolution: 2
    })
    expect(internal.toRendererPoint(500, 280)).toEqual({ x: 960, y: 540 })
    expect(internal.toCursorTargetPoint(960, 540)).toEqual({ x: 500, y: 280 })
    expect(rect).toHaveBeenCalledOnce()
    internal.invalidateCanvasBounds()
    internal.toRendererPoint(500, 280)
    expect(rect).toHaveBeenCalledTimes(2)
  })

  it('flushes the actual outside-release coordinates before resolving a carried card', () => {
    const value = board()
    const internal = value as unknown as {
      hand: GameHandView
      handleWindowPointerUp(event: PointerEvent): void
      releaseTargetGesture(): boolean
      requiresSeparatePlacementClick(): boolean
      resolveCardDrop(point: { x: number; y: number }): void
      flushBoardPointerVisuals(): void
    }
    const slot = mulliganSlot('released-card')
    internal.hand.layer.addChild(slot)
    internal.hand.append({
      card: { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') },
      slot,
      restTransform: layoutHand(1)[0],
      displaced: false
    })
    internal.hand.layer.scale.set(2)
    let latest = { x: 400, y: 900 }
    vi.spyOn(internal.hand.drag, 'index', 'get').mockReturnValue(0)
    vi.spyOn(internal.hand.drag, 'returning', 'get').mockReturnValue(false)
    vi.spyOn(internal.hand.drag, 'ownsPointer').mockImplementation((id) => id === 7)
    vi.spyOn(internal.hand.drag, 'movedBeyondThreshold', 'get').mockReturnValue(true)
    vi.spyOn(internal.hand.drag, 'pointer', 'get').mockImplementation(() => latest)
    const flush = vi
      .spyOn(internal.hand.drag, 'flushPointer')
      .mockImplementation((point) => {
        latest = { ...point }
      })
    vi.spyOn(internal, 'releaseTargetGesture').mockReturnValue(false)
    vi.spyOn(internal, 'requiresSeparatePlacementClick').mockReturnValue(false)
    vi.spyOn(internal, 'flushBoardPointerVisuals').mockImplementation(() => undefined)
    const drop = vi
      .spyOn(internal, 'resolveCardDrop')
      .mockImplementation(() => undefined)
    internal.handleWindowPointerUp({
      button: 0,
      pointerId: 7,
      clientX: 1400,
      clientY: 650
    } as PointerEvent)
    expect(flush).toHaveBeenCalledWith(expect.objectContaining({ x: 700, y: 325 }), 7)
    expect(drop).toHaveBeenCalledWith({ x: 700, y: 325 })
  })

  it.each(['down', 'up', 'board-up'] as const)(
    'ignores another pointer %s while carrying a card',
    (kind) => {
      const value = board()
      const internal = value as unknown as {
        hand: GameHandView
        handleWindowPointerDown(event: PointerEvent): void
        handleWindowPointerUp(event: PointerEvent): void
        handleBoardPointerUp(event: FederatedPointerEvent): void
        resolveCardDrop(point: { x: number; y: number }): void
        requiresSeparatePlacementClick(): boolean
        updateLocalBoardPreview(point: { x: number; y: number }): void
        flushBoardPointerVisuals(): void
      }
      const slot = Object.assign(mulliganSlot('owned-drag'), {
        suppressPlayableOutline: vi.fn()
      })
      const rest = layoutHand(1)[0]!
      slot.position.set(rest.x, rest.y)
      internal.hand.layer.addChild(slot)
      internal.hand.append({
        card: { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') },
        slot,
        restTransform: rest,
        displaced: false
      })
      vi.spyOn(internal, 'updateLocalBoardPreview').mockImplementation(() => undefined)
      vi.spyOn(internal, 'flushBoardPointerVisuals').mockImplementation(() => undefined)
      vi.spyOn(internal, 'requiresSeparatePlacementClick').mockReturnValue(false)
      const drop = vi
        .spyOn(internal, 'resolveCardDrop')
        .mockImplementation(() => undefined)
      internal.hand.drag.begin(0, { x: rest.x, y: rest.y }, 7)
      const carriedPoint = { x: rest.x, y: 600 }
      internal.hand.drag.flushPointer(carriedPoint, 7)
      const flush = vi.spyOn(internal.hand.drag, 'flushPointer')
      const event = {
        button: 0,
        pointerId: 8,
        clientX: 1100,
        clientY: 700,
        globalX: 1100,
        globalY: 700,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn()
      }
      const handle = (pointerId: number) => {
        const sample = { ...event, pointerId }
        if (kind === 'down')
          internal.handleWindowPointerDown(sample as unknown as PointerEvent)
        else if (kind === 'up')
          internal.handleWindowPointerUp(sample as unknown as PointerEvent)
        else internal.handleBoardPointerUp(sample as unknown as FederatedPointerEvent)
      }
      expect(internal.hand.drag.ownsPointer(7)).toBe(true)
      expect(internal.hand.drag.movedBeyondThreshold).toBe(true)
      handle(8)
      expect(flush).not.toHaveBeenCalled()
      expect(drop).not.toHaveBeenCalled()
      expect(internal.hand.drag.pointer).toEqual(carriedPoint)
      expect(internal.hand.drag.index).toBe(0)
      handle(7)
      expect(flush).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ x: 1100, y: 700 }),
        7
      )
      if (kind === 'board-up') expect(drop).not.toHaveBeenCalled()
      else expect(drop).toHaveBeenCalledExactlyOnceWith({ x: 1100, y: 700 })
    }
  )

  it('resolves insertion once without cloning match state for an unchanged pointer sample', () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      hand: GameHandView
      updateLocalBoardPreview(point: { x: number; y: number }): void
      resolveLocalBoardPreview(point: { x: number; y: number }): number | null
    }
    const owner = internal.session.localParticipantId
    const slot = mulliganSlot('preview-card')
    internal.hand.append({
      card: { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') },
      slot,
      restTransform: layoutHand(1)[0],
      displaced: false
    })
    const input: PlayCardInput = {
      participantId: owner,
      cardInstanceId: slot.instanceId,
      cardId: asCardId('classic_wisp'),
      currentCost: 0,
      requiresPosition: true,
      legalPositions: [0],
      targetSelectors: [],
      legalTargetOptions: [],
      choiceCount: 0,
      legalChoices: [],
      choiceOptions: [],
      choiceTiming: 'before-play',
      skipTargetedBattlecry: false,
      effectPreview: null
    }
    const legality = internal.session.match.getLegality!(owner)
    vi.spyOn(internal.session.match, 'getPlayInput').mockReturnValue(input)
    vi.spyOn(internal.session.match, 'getLegality').mockReturnValue({
      ...legality,
      playableCardInstanceIds: [slot.instanceId]
    })
    vi.spyOn(internal.hand.drag, 'index', 'get').mockReturnValue(0)
    const state = vi.spyOn(internal.session.match, 'getState')
    const resolve = vi.spyOn(internal, 'resolveLocalBoardPreview')
    const outline = vi
      .spyOn(internal.hand.drag, 'setDropAllowed')
      .mockImplementation(() => undefined)
    internal.updateLocalBoardPreview({ x: 985, y: 610 })
    expect(resolve).toHaveBeenCalledOnce()
    expect(state).not.toHaveBeenCalled()
    expect(outline).toHaveBeenCalledWith(true)
  })
})

describe('Golden Monkey hand presentation', () => {
  it('flips every existing slot in parallel and keeps transformed hand order', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      hand: GameHandView
      activePresentationState: OpeningMatchState | null
      createCardPresentation(
        card: OpeningCard
      ): Promise<{ card: unknown; outlineTexture: Texture }>
      presentGoldenMonkeyHandReplacement(replacement: {
        sourceInstanceId: string
        targetInstanceIds: ReadonlySet<string>
      }): Promise<void>
    }
    const initialState = internal.session.getState()
    const localId = internal.session.localParticipantId
    const localPlayer = initialState.players.find(
      (player) => player.participantId === localId
    )!
    const transformedIds = localPlayer.hand.map((card) => card.instanceId)
    const transformedState = {
      ...initialState,
      players: initialState.players.map((player) =>
        player.participantId === localId
          ? {
              ...player,
              hand: player.hand.map((card) => ({
                ...card,
                cardId: asCardId('classic_alakir_the_windlord')
              }))
            }
          : player
      )
    } as unknown as OpeningMatchState
    internal.activePresentationState = transformedState

    const entries = localPlayer.hand.map((card) => {
      const slot = mulliganSlot(card.instanceId)
      internal.hand.append({
        card: { ...card },
        slot,
        restTransform: undefined,
        displaced: false
      })
      internal.hand.layer.addChild(slot)
      return { card, slot }
    })
    const createCardPresentation = vi
      .spyOn(internal, 'createCardPresentation')
      .mockImplementation(async () => ({
        card: Object.assign(new Container(), { enableTextureCache: vi.fn() }),
        outlineTexture: Texture.WHITE
      }))
    vi.spyOn(internal.hand, 'configureSlot').mockImplementation(() => undefined)

    await internal.presentGoldenMonkeyHandReplacement({
      sourceInstanceId: 'golden-monkey',
      targetInstanceIds: new Set(transformedIds)
    })

    expect(createCardPresentation).toHaveBeenCalledTimes(entries.length)
    expect(internal.hand.entries.map((entry) => entry.card.cardId)).toEqual(
      entries.map(() => asCardId('classic_alakir_the_windlord'))
    )
    expect(internal.hand.entries.map((entry) => entry.slot)).toEqual(
      entries.map(({ slot }) => slot)
    )
    for (const { slot } of entries) {
      expect(slot.prepareCardReplacement).toHaveBeenCalledTimes(1)
      expect(slot.flipToCardReplacement).toHaveBeenCalledWith(
        RESOLUTION_TIMING.handReplacementFlip
      )
    }
  })
})

describe('remote card choices', () => {
  function remoteChoices() {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      cardSelectionOverlay: CardSelectionOverlay
      remoteBackCount: number
      remoteBacks: Sprite[]
      createSlot(card: OpeningCard): Promise<GameCardSlot>
      presentEvent(event: OpeningMatchEvent): Promise<void>
      presentRemoteDiscoverSelection(
        instanceId: string,
        keep: boolean
      ): Promise<boolean>
      scheduleAiTurn(): Promise<void>
    }
    vi.spyOn(internal, 'scheduleAiTurn').mockResolvedValue()
    const createSlot = vi.spyOn(internal, 'createSlot')
    const overlay = internal.cardSelectionOverlay
    const cards = overlay.getChildByLabel('game.card-selection.cards')!
    return { internal, overlay, cards, createSlot }
  }

  it.each([
    ['Kazakus', 'mean_streets_of_gadgetzan_kazakus', 6],
    ['Build-a-Beast', 'knights_of_the_frozen_throne_build_a_beast', 2],
    ['repeated Adapt', 'journey_to_ungoro_galvadon', 5],
    ['Finley', 'league_of_explorers_sir_finley_mrrgglton', 1]
  ] as const)(
    'shows and clears every enemy %s stage without creating hand cards',
    async (_, sourceId, stages) => {
      const { internal, overlay, cards, createSlot } = remoteChoices()
      const handCount = internal.remoteBackCount
      for (let stage = 0; stage < stages; stage++) {
        await internal.presentEvent({
          type: 'card-choice-started',
          participantId: internal.session.remoteParticipantId,
          sourceCardInstanceId: 'remote-source',
          sourceCardId: asCardId(sourceId),
          options: [0, 1, 2].map((choice) => ({ choice, label: 'Private option' }))
        })
        expect(overlay.visible).toBe(true)
        expect(cards.children).toHaveLength(3)
        expect(
          cards.children.every(
            (child) => child instanceof Sprite && child.eventMode === 'none'
          )
        ).toBe(true)
        expect(overlay.getChildByLabel('game.card-selection.dark-overlay')?.alpha).toBe(
          0
        )
        expect(overlay.getChildByLabel('game.card-selection.toggle')?.visible).toBe(
          false
        )
        const outgoing = [...cards.children]
        expect(await overlay.resolveRemoteChoice('remote-source:choice:1')).toBeNull()
        expect(overlay.visible).toBe(false)
        expect(cards.children).toHaveLength(0)
        expect(outgoing.every((child) => child.destroyed)).toBe(true)
      }
      expect(createSlot).not.toHaveBeenCalled()
      expect(internal.remoteBackCount).toBe(handCount)
    }
  )

  it('uses actual option IDs and centers a two-option enemy choice', async () => {
    const { internal, cards, overlay } = remoteChoices()
    await internal.presentEvent({
      type: 'card-choice-started',
      participantId: internal.session.remoteParticipantId,
      sourceCardInstanceId: 'two-options',
      sourceCardId: asCardId('mean_streets_of_gadgetzan_kazakus'),
      options: [2, 7].map((choice) => ({ choice, label: 'Private option' }))
    })
    const { centerX, gap } = GAME_BOARD_LAYOUT.cardSelection.remoteDiscover
    expect(cards.children.map((child) => child.x)).toEqual([
      centerX - gap / 2,
      centerX + gap / 2
    ])
    await overlay.resolveRemoteChoice('two-options:choice:7')
    expect(cards.children).toHaveLength(0)
  })

  it.each([true, false])(
    'preserves ordinary Discover hand transfer (kept: %s)',
    async (keep) => {
      const { internal, overlay } = remoteChoices()
      const handCount = internal.remoteBackCount
      await internal.presentEvent({
        type: 'discover-started',
        participantId: internal.session.remoteParticipantId,
        sourceCardInstanceId: 'discover-source',
        candidates: [0, 1, 2].map((index) => ({
          instanceId: `discovered-${index}`,
          cardId: asCardId('basic_fireball'),
          zone: 'revealed',
          revealed: false
        }))
      })
      expect(await internal.presentRemoteDiscoverSelection('discovered-1', keep)).toBe(
        keep
      )
      expect(internal.remoteBackCount).toBe(handCount + Number(keep))
      expect(overlay.visible).toBe(false)
      if (keep) expect(internal.remoteBacks[handCount].destroyed).toBe(false)
    }
  )

  it.each(['replace', 'dispose'] as const)(
    'safely interrupts a remote selection on %s',
    async (mode) => {
      const { overlay, cards } = remoteChoices()
      await overlay.showRemoteChoices(['old-0', 'old-1', 'old-2'])
      const resolving = overlay.resolveRemoteChoice('old-1')
      if (mode === 'dispose') overlay.dispose()
      else await overlay.showRemoteChoices(['new-0', 'new-1'])
      expect(await resolving).toBeNull()
      if (mode === 'replace') {
        expect(overlay.visible).toBe(true)
        expect(cards.children.map((child) => child.label)).toEqual([
          'game.card-selection.remote-choice:new-0',
          'game.card-selection.remote-choice:new-1'
        ])
      } else expect(overlay.destroyed).toBe(true)
    }
  )

  it.each(['next-stage', 'generated', 'burned', 'rejected'] as const)(
    'resolves accepted AI option choices before their %s result',
    async (outcome) => {
      const { overlay } = remoteChoices()
      await overlay.showRemoteChoices(['source:choice:0', 'source:choice:1'])
      const resolve = vi.spyOn(overlay, 'resolveRemoteChoice')
      const decision = {
        command: {
          type: 'choose-card-option',
          participantId: 'ai',
          sourceCardInstanceId: 'source',
          choice: 1
        }
      }
      let state = { phase: 'turns', activePlayerId: 'ai', revision: 0 }
      const resultEvents = [
        { type: outcome === 'next-stage' ? 'card-choice-started' : `card-${outcome}` }
      ]
      const present = vi.fn(async () => {
        expect(overlay.visible).toBe(false)
      })
      const harness = {
        destroyed: false,
        aiTurnRunning: false,
        aiController: {
          chooseTurnAction: vi.fn().mockResolvedValue(decision),
          recordExecution: vi.fn(),
          recordTiming: vi.fn(),
          recordPresentation: vi.fn(),
          isCurrent: () => true,
          isAbandoned: false,
          hasLegalActions: () => false
        },
        aiAttention: { clear: () => undefined },
        bindRemoteHand: () => undefined,
        remoteParticipantId: 'ai',
        turnLayer: { visible: true },
        match: { getState: () => state },
        logger: { warn: vi.fn() },
        wait: async () => undefined,
        waitForResolutionIdle: async () => undefined,
        findPlayer: () => ({ hand: [] }),
        dispatchCommand: () => {
          state = { ...state, activePlayerId: 'human', revision: 1 }
          return { accepted: outcome !== 'rejected', state, events: resultEvents }
        },
        syncTurnHud: () => undefined,
        syncTurnControls: () => undefined,
        syncSecrets: () => undefined,
        cardSelectionOverlay: overlay,
        presentResolutionEvents: present,
        enqueuePresentation: async (_state: unknown, action: () => Promise<void>) =>
          action()
      }
      await (
        GameBoardView.prototype as unknown as { scheduleAiTurn(): Promise<void> }
      ).scheduleAiTurn.call(harness)
      if (outcome === 'rejected') {
        expect(resolve).not.toHaveBeenCalled()
        expect(present).not.toHaveBeenCalled()
        expect(overlay.visible).toBe(true)
      } else {
        expect(resolve).toHaveBeenCalledExactlyOnceWith('source:choice:1')
        expect(present).toHaveBeenCalledExactlyOnceWith(resultEvents, undefined)
      }
    }
  )

  it('shows both Build-a-Beast stages when the choice source is a hero power', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      cardSelectionOverlay: CardSelectionOverlay
      createSlot(card: OpeningCard): Promise<GameCardSlot>
      chooseVisibleCardOption(choice: number, animated?: boolean): void
    }
    const choose = vi
      .spyOn(internal, 'chooseVisibleCardOption')
      .mockImplementation(() => {})
    const createSlot = vi
      .spyOn(internal, 'createSlot')
      .mockImplementation(async (card) => mulliganSlot(card.instanceId))
    const overlay = internal.cardSelectionOverlay
    for (const [stage, cardIds] of [
      [
        'first',
        ['basic_timber_wolf', 'classic_dire_wolf_alpha', 'classic_scavenging_hyena']
      ],
      [
        'second',
        ['basic_stonetusk_boar', 'basic_river_crocolisk', 'basic_ironfur_grizzly']
      ]
    ] as const) {
      await overlay.showChoices(
        internal.session.localParticipantId,
        `${internal.session.localParticipantId}:hero`,
        asCardId('knights_of_the_frozen_throne_build_a_beast'),
        cardIds.map((id, choice) => ({
          choice,
          label: id,
          presentationCardId: asCardId(id)
        })),
        true,
        `Choose the ${stage} Beast`
      )
      expect(overlay.visible).toBe(true)
      const slots = createSlot.mock.results.slice(-3)
      expect(slots).toHaveLength(3)
      for (const result of slots) {
        const slot = await result.value
        expect(slot.alpha).toBe(1)
        expect(slot.destroyed).toBe(false)
      }
      overlay.selectChoice(1)
      expect(choose).toHaveBeenLastCalledWith(1, undefined)
    }
    expect(createSlot).toHaveBeenCalledTimes(6)
    expect(choose).toHaveBeenCalledTimes(2)
  })

  it('hides the board inspection toggle while the remote Discover is active', async () => {
    const value = board()
    const internal = value as unknown as {
      cardSelectionOverlay: CardSelectionOverlay
    }
    const overlay = internal.cardSelectionOverlay
    await overlay.showRemoteChoices([0, 1, 2].map((index) => `remote-choice-${index}`))

    expect(overlay.getChildByLabel('game.card-selection.toggle')?.visible).toBe(false)
    expect(overlay.getChildByLabel('game.card-selection.toggle-outline')).toBeNull()

    overlay.clear()
    expect(overlay.visible).toBe(false)
    expect(overlay.getChildByLabel('game.card-selection.toggle')?.visible).toBe(false)
  })

  it('shows remote Discover backs non-modally near the top edge without dimming', async () => {
    const value = board()
    const internal = value as unknown as {
      cardSelectionOverlay: CardSelectionOverlay
    }
    const overlay = internal.cardSelectionOverlay
    await overlay.showRemoteChoices([0, 1, 2].map((index) => `remote-choice-${index}`))

    const { remoteDiscover } = GAME_BOARD_LAYOUT.cardSelection
    const darkOverlay = overlay.getChildByLabel(
      'game.card-selection.dark-overlay'
    ) as Graphics
    expect(darkOverlay.alpha).toBe(0)
    expect(darkOverlay.eventMode).toBe('none')

    const cardsLayer = overlay.getChildByLabel('game.card-selection.cards')!
    const backs = ['remote-choice-0', 'remote-choice-1', 'remote-choice-2'].map(
      (instanceId) =>
        cardsLayer.getChildByLabel(
          `game.card-selection.remote-choice:${instanceId}`
        ) as Sprite
    )
    for (const [index, back] of backs.entries()) {
      expect(back.x).toBe(remoteDiscover.centerX + (index - 1) * remoteDiscover.gap)
      expect(back.y).toBe(remoteDiscover.baselineY)
      expect(back.scale.x).toBe(remoteDiscover.scale)
      expect(back.scale.y).toBe(remoteDiscover.scale)
      expect(back.alpha).toBe(1)
      expect(back.eventMode).toBe('none')
      expect(getShadowCaster(back)?.restingHeight).toBe(remoteDiscover.shadowHeight)
    }

    overlay.clear()
    expect(darkOverlay.alpha).toBe(1)
    expect(darkOverlay.eventMode).toBe('static')
  })
})

describe('skipped match opening', () => {
  it('settles the board and both opening hands without an intro animation', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      openingLayer: Container
      remoteHandLayer: Container
      remoteBacks: Sprite[]
      heroViews: Map<PlayerId, HeroView>
      hand: GameHandView
      prepareStartedMatch(): Promise<void>
      wait(duration: number): Promise<void>
      syncTurnHud(state: OpeningMatchState): void
      handleTurnStarted(participantId: PlayerId): void
    }
    const scenario = createMatchScenario()
    internal.session = new GameBoardSession({
      setup: { ...scenario.setup, skipMulligan: true },
      decks: scenario.decks
    })
    const state = internal.session.getState()
    expect(state.phase).toBe('turns')

    for (const player of state.players) {
      const hero = Object.assign(new Container(), {
        setBaseScale: vi.fn(),
        setHealthVisible: vi.fn()
      }) as unknown as HeroView
      internal.heroViews.set(player.participantId, hero)
    }
    const remote = state.players.find(
      (player) => player.participantId === internal.session.remoteParticipantId
    )!
    internal.remoteHandLayer.visible = false
    for (let index = 0; index < remote.hand.length; index++) {
      const back = new Sprite(Texture.WHITE)
      back.alpha = 0
      internal.remoteBacks.push(back)
      internal.remoteHandLayer.addChild(back)
    }
    const slot = mulliganSlot('opening-local')
    slot.alpha = 0
    internal.hand.append({
      card: {
        instanceId: slot.instanceId,
        cardId: asCardId('basic_acidic_swamp_ooze')
      },
      slot,
      restTransform: undefined,
      displaced: false
    })
    vi.spyOn(internal.hand, 'configureSlot').mockImplementation(() => undefined)

    await internal.prepareStartedMatch()
    expect(internal.openingLayer.visible).toBe(false)
    expect(internal.remoteHandLayer.visible).toBe(true)
    expect(internal.remoteBacks).toHaveLength(remote.hand.length)
    expect(internal.remoteBacks.every((back) => back.alpha === 1)).toBe(true)
    expect(slot.parent).toBe(internal.hand.layer)
    expect(slot.alpha).toBe(1)
    expect(internal.hand.entries[0].restTransform).toBeDefined()
    expect(internal.hand.active).toBe(true)
    for (const [participantId, hero] of internal.heroViews) {
      const placement =
        participantId === internal.session.localParticipantId
          ? GAME_BOARD_LAYOUT.heroes.local
          : GAME_BOARD_LAYOUT.heroes.remote
      expect(hero.position).toMatchObject(placement.position)
      expect(hero.scale.x).toBe(placement.scale?.x ?? 1)
      expect(hero.setBaseScale).toHaveBeenCalledWith(placement.scale?.x ?? 1)
      expect(hero.setHealthVisible).toHaveBeenCalledWith(true)
    }

    const wait = vi.spyOn(internal, 'wait')
    const syncTurnHud = vi
      .spyOn(internal, 'syncTurnHud')
      .mockImplementation(() => undefined)
    const handleTurnStarted = vi
      .spyOn(internal, 'handleTurnStarted')
      .mockImplementation(() => undefined)
    await value.playOpeningReveal()
    expect(wait).not.toHaveBeenCalled()
    expect(syncTurnHud).toHaveBeenCalledWith(state)
    expect(handleTurnStarted).toHaveBeenCalledWith(state.activePlayerId)
  })
})

describe('character indicator tracking', () => {
  function setup() {
    const value = board()
    const internal = value as unknown as {
      combat: GameCombatPresentation
      boardPositions: BoardPositionController
      heroViews: Map<PlayerId, HeroView>
      session: GameBoardSession
      createHeroes(state: OpeningMatchState): void
    }
    internal.createHeroes(internal.session.getState())
    const render = (): void => {
      internal.combat.indicatorLayer.onRender?.(undefined as never)
    }
    const minion = (id: string): MinionView =>
      Object.assign(new Container(), {
        instanceId: id,
        pulseHealth: vi.fn(),
        setBaseScale: vi.fn(),
        isSelected: () => false
      }) as unknown as MinionView
    return { value, ...internal, render, minion }
  }

  it.each(['local', 'remote'] as const)(
    'follows simultaneous damage and healing throughout a %s summon row shift',
    async (side) => {
      const { combat, boardPositions, render, minion } = setup()
      const first = minion('first')
      const second = minion('second')
      boardPositions.insert(side, 0, first)
      boardPositions.insert(side, 1, second)
      const initial = boardPositions.layout(side)
      for (const view of [first, second])
        for (const tween of gsap.getTweensOf(view)) tween.progress(1)
      await initial
      const heal = combat.showHealIndicator(first, 2)!
      const damage = combat.showDamageIndicator(second, 3)!
      const startingX = heal.x
      boardPositions.reserve(side, 'summon', 2)
      const shifting = boardPositions.layout(side)
      const shifts = [first, second].flatMap((view) => gsap.getTweensOf(view))
      for (const progress of [0.25, 0.5, 1]) {
        for (const tween of shifts) tween.progress(progress)
        render()
        expect(heal.x).toBeCloseTo(first.x)
        expect(heal.y).toBeCloseTo(first.y - 15)
        expect(damage.x).toBeCloseTo(second.x)
        expect(damage.y).toBeCloseTo(second.y - 15)
      }
      await shifting
      expect(heal.x).not.toBe(startingX)
      const summoned = minion('summon')
      const landing = boardPositions.entrancePosition(side, 'summon')
      summoned.position.set(landing.x, landing.y)
      boardPositions.insert(side, 2, summoned)
      boardPositions.finishEntrance(side, 'summon')
      render()
      expect(heal.x).toBeCloseTo(first.x)
      expect(damage.x).toBeCloseTo(second.x)
    }
  )

  it('follows heroes through transformed combat parents and reparenting', () => {
    const { combat, heroViews, render } = setup()
    const [attacker, defender] = [...heroViews.values()]
    const originalParent = attacker.parent!
    const damage = combat.showDamageIndicator(attacker, 2)!
    const heal = combat.showHealIndicator(defender, 2)!
    combat.layer.position.set(100, -40)
    combat.layer.scale.set(0.8)
    combat.layer.rotation = 0.1
    combat.indicatorLayer.position.set(-50, 25)
    combat.indicatorLayer.scale.set(1.2)
    combat.layer.reparentChild(attacker)
    for (const returning of [false, true]) {
      if (returning) originalParent.reparentChild(attacker)
      attacker.x += 80
      defender.y += 30
      render()
      for (const [view, indicator] of [
        [attacker, damage],
        [defender, heal]
      ] as const) {
        const expected = combat.indicatorLayer.toLocal(view.getGlobalPosition())
        expect(indicator.x).toBeCloseTo(expected.x)
        expect(indicator.y).toBeCloseTo(expected.y - 5)
      }
    }
  })

  it.each(['detach', 'destroy', 'ancestor-detach'] as const)(
    'finishes at the last position after source %s without following replacements',
    (removal) => {
      const { combat, minion, render } = setup()
      const parent = new Container()
      combat.indicatorLayer.parent!.addChild(parent)
      const source = minion('source')
      parent.addChild(source)
      source.position.set(500, 600)
      const indicator = combat.showHealIndicator(source, 2)!
      const timeline = gsap.getTweensOf(indicator)[0]!.parent!
      timeline.progress(0.3)
      source.x += 50
      render()
      const last = indicator.position.clone()
      if (removal === 'destroy') source.destroy()
      else if (removal === 'detach') source.removeFromParent()
      else parent.removeFromParent()
      render()
      expect(combat.indicatorLayer.onRender).toBeTypeOf('function')
      const replacement = minion('source')
      combat.indicatorLayer.parent!.addChild(replacement)
      replacement.position.set(1000, 200)
      if (!source.destroyed) source.position.set(900, 100)
      render()
      expect(indicator.position).toMatchObject({ x: last.x, y: last.y })
      expect(indicator.destroyed).toBe(false)
      timeline.progress(1)
      expect(indicator.destroyed).toBe(true)
      if (!source.destroyed) source.destroy()
      parent.destroy({ children: true })
    }
  )

  it.each(['complete', 'interrupt', 'destroy', 'dispose'] as const)(
    'releases tracking and animations on %s, preserving pause/resume',
    (ending) => {
      const { value, combat, heroViews, render } = setup()
      const source = [...heroViews.values()][0]!
      const indicator = combat.showDamageIndicator(source, 2)!
      const scale = indicator.scale
      const timeline = gsap.getTweensOf(indicator)[0]!.parent!
      timeline.progress(0.3)
      value.pauseAnimations()
      expect(timeline.paused()).toBe(true)
      render()
      expect(indicator.destroyed).toBe(false)
      value.resumeAnimations()
      expect(timeline.paused()).toBe(false)
      if (ending === 'complete') timeline.progress(1)
      else if (ending === 'interrupt') timeline.kill()
      else if (ending === 'destroy') indicator.destroy({ children: true })
      else value.dispose()
      expect(indicator.destroyed).toBe(true)
      if (ending === 'dispose') expect(combat.indicatorLayer.onRender).toBeNull()
      else expect(combat.indicatorLayer.onRender).toBeTypeOf('function')
      expect(gsap.getTweensOf([indicator, scale])).toHaveLength(0)
      if (ending !== 'dispose') {
        const pause = vi.spyOn(timeline, 'pause')
        value.pauseAnimations()
        expect(pause).not.toHaveBeenCalled()
      }
    }
  )

  it('does not skip another render callback when the last source disappears', () => {
    const { combat, heroViews } = setup()
    const root = combat.indicatorLayer.parent!
    root.enableRenderGroup()
    const source = [...heroViews.values()][0]!
    combat.showHealIndicator(source, 2)
    const other = new Container()
    root.addChild(other)
    const rendered = vi.fn()
    other.onRender = rendered
    source.removeFromParent()
    root.renderGroup!.runOnRender(undefined as never)
    expect(rendered).toHaveBeenCalledOnce()
  })
})

describe('AI decision overlap', () => {
  it.each(['fast', 'slow', 'stale', 'exit', 'choice', 'failure', 'baseline'])(
    'preserves execution barriers for a %s response',
    async (mode) => {
      vi.stubEnv('VITE_AI_OVERLAP', mode === 'baseline' ? '0' : '1')
      let release!: () => void
      const animation = new Promise<void>((resolve) => {
        release = resolve
      })
      let reply!: (value: typeof decision | null) => void
      const response = new Promise<typeof decision | null>((resolve) => {
        reply = resolve
      })
      const decision = { command: { type: 'end-turn' }, expectedRevision: 0 }
      let state = {
        phase: 'turns',
        activePlayerId: 'ai',
        revision: 0,
        pendingDiscover: undefined as object | undefined
      }
      const order: string[] = []
      const controller = {
        chooseTurnAction: vi
          .fn()
          .mockImplementationOnce(async () => decision)
          .mockImplementation(() => {
            order.push('request')
            expect(state.revision).toBe(1)
            expect(order).toContain('record')
            return response
          }),
        recordExecution: vi.fn(() => {
          order.push('record')
        }),
        recordTiming: vi.fn(),
        recordPresentation: vi.fn(),
        isCurrent: vi.fn(() => {
          if (mode === 'stale' && state.revision === 1) {
            harness.turnLayer.visible = false
            return false
          }
          return true
        }),
        isAbandoned: false,
        hasLegalActions: () => false
      }
      const harness = {
        destroyed: false,
        aiTurnRunning: false,
        aiController: controller,
        aiAttention: { clear: () => undefined },
        bindRemoteHand: () => undefined,
        remoteParticipantId: 'ai',
        turnLayer: { visible: true },
        match: { getState: () => state },
        logger: {
          info: () => undefined,
          warn: () => undefined,
          error: () => undefined
        },
        showOpponentLeft: () => undefined,
        wait: async () => undefined,
        waitForResolutionIdle: async () => undefined,
        findPlayer: () => ({ hand: [] }),
        dispatchCommand: vi.fn(() => {
          state = {
            ...state,
            revision: state.revision + 1,
            phase: state.revision ? 'ended' : 'turns',
            pendingDiscover: mode === 'choice' ? { participantId: 'ai' } : undefined
          }
          return { accepted: true, state, events: [] }
        }),
        syncTurnHud: () => undefined,
        syncTurnControls: () => undefined,
        syncSecrets: () => undefined,
        presentResolutionEvents: () => undefined,
        enqueuePresentation: vi.fn(async () => {
          order.push('animation')
          if (state.revision === 1) await animation
        })
      }
      const run = (
        GameBoardView.prototype as unknown as { scheduleAiTurn(): Promise<void> }
      ).scheduleAiTurn.call(harness)
      await vi.waitFor(() =>
        expect(harness.enqueuePresentation).toHaveBeenCalledTimes(1)
      )
      expect(controller.chooseTurnAction).toHaveBeenCalledTimes(
        mode === 'choice' || mode === 'baseline' ? 1 : 2
      )
      if (mode === 'fast') reply(decision)
      if (mode === 'exit') harness.destroyed = true
      if (mode === 'failure') {
        controller.isAbandoned = true
        reply(null)
      }
      await Promise.resolve()
      expect(harness.dispatchCommand).toHaveBeenCalledTimes(1)
      release()
      if (mode === 'slow' || mode === 'choice' || mode === 'baseline') {
        await vi.waitFor(() =>
          expect(controller.chooseTurnAction).toHaveBeenCalledTimes(2)
        )
        expect(harness.dispatchCommand).toHaveBeenCalledTimes(1)
      }
      reply(decision)
      await run
      expect(harness.dispatchCommand).toHaveBeenCalledTimes(
        ['fast', 'slow', 'choice', 'baseline'].includes(mode) ? 2 : 1
      )
      expect(controller.chooseTurnAction).toHaveBeenCalledTimes(2)
      vi.unstubAllEnvs()
    }
  )

  it('starts the first AI request before turn-start presentation finishes', async () => {
    vi.stubEnv('VITE_AI_OVERLAP', '1')
    let releaseIdle!: () => void
    const idle = new Promise<void>((resolve) => {
      releaseIdle = resolve
    })
    const decision = { command: { type: 'end-turn' }, expectedRevision: 0 }
    let state = {
      phase: 'turns',
      activePlayerId: 'ai',
      revision: 0
    }
    const controller = {
      chooseTurnAction: vi.fn().mockResolvedValue(decision),
      recordExecution: vi.fn(),
      recordTiming: vi.fn(),
      recordPresentation: vi.fn(),
      isCurrent: () => true,
      isAbandoned: false,
      hasLegalActions: () => false
    }
    const harness = {
      destroyed: false,
      aiTurnRunning: false,
      aiController: controller,
      aiAttention: { clear: () => undefined },
      bindRemoteHand: () => undefined,
      remoteParticipantId: 'ai',
      turnLayer: { visible: true },
      match: {
        getState: () => state
      },
      wait: async () => undefined,
      waitForResolutionIdle: () => idle,
      findPlayer: () => ({ hand: [] }),
      dispatchCommand: vi.fn(() => {
        state = {
          phase: 'turns',
          activePlayerId: 'human-player',
          revision: 1
        }
        return { accepted: true, state, events: [] }
      }),
      syncTurnHud: () => undefined,
      syncTurnControls: () => undefined,
      syncSecrets: () => undefined,
      presentResolutionEvents: () => undefined,
      enqueuePresentation: vi.fn(async () => undefined)
    }
    const run = (
      GameBoardView.prototype as unknown as { scheduleAiTurn(): Promise<void> }
    ).scheduleAiTurn.call(harness)
    await vi.waitFor(() => expect(controller.chooseTurnAction).toHaveBeenCalledTimes(1))
    expect(harness.dispatchCommand).not.toHaveBeenCalled()
    releaseIdle()
    await run
    expect(harness.dispatchCommand).toHaveBeenCalledTimes(1)
    vi.unstubAllEnvs()
  })
})

describe('post-combat choices', () => {
  it.each(['choice', 'match ended', 'disposed'])(
    'waits for combat return and reconciliation before showing Adapt (%s)',
    async (ending) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        presentResolutionEvents(events: readonly OpeningMatchEvent[]): Promise<void>
        presentEvent(event: OpeningMatchEvent): Promise<void>
        reconcileWeaponViews(): Promise<void>
        reconcileEffectMovement(): Promise<void>
        syncLocalHandCards(): void
        syncBoardMinionPresentation(): void
        syncBoardHeroPresentation(): void
        syncBoardAttackability(): void
        matchResultShown: boolean
      }
      let returnHome!: () => void
      const returning = new Promise<void>((resolve) => {
        returnHome = resolve
      })
      const order: string[] = []
      const present = vi
        .spyOn(internal, 'presentEvent')
        .mockImplementation(async (event) => {
          if (event.type === 'character-combat-resolved') {
            await returning
            order.push('returned')
          }
          if (event.type === 'card-choice-started') order.push('choice')
        })
      vi.spyOn(internal, 'reconcileWeaponViews').mockResolvedValue()
      vi.spyOn(internal, 'reconcileEffectMovement').mockImplementation(async () => {
        order.push('reconciled')
      })
      for (const method of [
        'syncLocalHandCards',
        'syncBoardMinionPresentation',
        'syncBoardHeroPresentation',
        'syncBoardAttackability'
      ] as const)
        vi.spyOn(internal, method).mockImplementation(() => {})
      if (ending === 'match ended') {
        const state = internal.session.getState()
        vi.spyOn(internal.session.match, 'getState').mockReturnValue({
          ...state,
          phase: 'ended'
        })
      }
      const events = [
        { type: 'combat-started', combatId: 'adapt-combat' },
        {
          type: 'card-choice-started',
          participantId: internal.session.localParticipantId,
          sourceCardInstanceId: 'fledgling',
          sourceCardId: asCardId('journey_to_ungoro_vicious_fledgling'),
          options: []
        },
        { type: 'character-combat-resolved', combatId: 'adapt-combat' }
      ] as OpeningMatchEvent[]
      const playing = internal.presentResolutionEvents(events)
      await Promise.resolve()
      expect(
        present.mock.calls.some(([event]) => event.type === 'card-choice-started')
      ).toBe(false)
      if (ending === 'disposed') value.dispose()
      returnHome()
      await playing
      if (ending === 'choice')
        expect(order).toEqual(['returned', 'reconciled', 'choice'])
      else expect(order).not.toContain('choice')
    }
  )
})

describe('random spell playback', () => {
  function playback() {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      hand: GameHandView
      presentAcceptedMinionPlay(
        entry: HandEntry,
        result: Extract<ReturnType<GameBoardSession['dispatch']>, { accepted: true }>
      ): Promise<void>
      randomSpellRevision: number | null
      randomSpellState: OpeningMatchState | null
      presentationState(): OpeningMatchState
      dispatchCommand(command: unknown): ReturnType<GameBoardSession['dispatch']>
      enqueuePresentation(
        state: OpeningMatchState,
        job: () => Promise<void>
      ): Promise<void>
      presentResolutionEvents(events: readonly OpeningMatchEvent[]): Promise<void>
      presentEffectResolved(event: OpeningMatchEvent): Promise<void>
      reconcileRandomSpellState(state: OpeningMatchState): Promise<void>
      reconcileWeaponViews(state: OpeningMatchState): Promise<void>
      reconcileEffectMovement(state: OpeningMatchState): Promise<void>
      syncBoardMinionPresentation(state: OpeningMatchState): void
      syncBoardHeroPresentation(state: OpeningMatchState): void
      syncBoardAttackability(state: OpeningMatchState): void
      syncTurnHud(state: OpeningMatchState): void
      syncTurnControls(state: OpeningMatchState): void
      waitForResolutionIdle(): Promise<void>
      remoteCardPlayPreview: RemoteCardPlayPreview
      secretRevealView: SecretRevealView
      secretZoneView: SecretZoneView
      syncSecrets(state: OpeningMatchState): void
    }
    const state = internal.session.getState()
    const owner = internal.session.localParticipantId
    const before = { ...state, revision: state.revision + 1 }
    const middle = { ...before, turnNumber: 10 }
    const after = { ...before, turnNumber: 20 }
    const boundary = (
      type: 'random-spell-started' | 'random-spell-completed',
      castId: string,
      snapshot: OpeningMatchState
    ): OpeningMatchEvent => ({
      type,
      castId,
      state: snapshot,
      participantId: owner,
      cardId: asCardId('basic_hellfire')
    })
    const effect: OpeningMatchEvent = {
      type: 'effect-resolved',
      revision: before.revision,
      sourceInstanceId: 'first',
      sourceCardId: asCardId('basic_hellfire'),
      controllerId: owner,
      action: 'damage',
      actionPath: 'cast.damage',
      data: {}
    }
    const events: OpeningMatchEvent[] = [
      boundary('random-spell-started', 'first', before),
      effect,
      boundary('random-spell-completed', 'first', middle),
      boundary('random-spell-started', 'second', middle),
      { ...effect, sourceInstanceId: 'second' },
      boundary('random-spell-completed', 'second', after)
    ]
    for (const method of [
      'reconcileWeaponViews',
      'reconcileEffectMovement',
      'reconcileRandomSpellState'
    ] as const)
      vi.spyOn(internal, method).mockResolvedValue()
    for (const method of [
      'syncBoardMinionPresentation',
      'syncBoardHeroPresentation',
      'syncBoardAttackability',
      'syncTurnHud',
      'syncTurnControls'
    ] as const)
      vi.spyOn(internal, method).mockImplementation(() => undefined)
    return { value, internal, state, before, middle, after, events, owner }
  }

  async function flush() {
    for (let tick = 0; tick < 30; tick++) await Promise.resolve()
  }

  it.each(['local', 'remote'] as const)(
    'gates two %s Secrets and changes each badge only after its banner',
    async (side) => {
      const { internal, state, before, middle, after, events, owner } = playback()
      const participantId =
        side === 'local'
          ? owner
          : state.players.find((player) => player.participantId !== owner)!
              .participantId
      const cardId = asCardId('classic_counterspell')
      const withSecrets = (
        snapshot: OpeningMatchState,
        ids: string[]
      ): OpeningMatchState => {
        const update = (
          player: OpeningMatchState['players'][number]
        ): OpeningMatchState['players'][number] =>
          player.participantId === participantId
            ? {
                ...player,
                secrets: ids.map((instanceId) => ({
                  instanceId,
                  cardId,
                  controllerId: participantId,
                  ownerId: participantId,
                  revealed: false,
                  creationOrdinal: 1,
                  playOrder: 1
                }))
              }
            : player
        return {
          ...snapshot,
          players: [update(snapshot.players[0]), update(snapshot.players[1])]
        }
      }
      const initial = withSecrets(before, ['first', 'second'])
      const oneLeft = withSecrets(middle, ['second'])
      const noneLeft = withSecrets(after, [])
      const boundary = (
        type: 'secret-resolution-started' | 'secret-resolution-completed',
        secretId: string,
        snapshot: OpeningMatchState
      ): OpeningMatchEvent => ({
        type,
        secretId,
        cardId,
        participantId,
        state: snapshot
      })
      const secretEvents = [
        boundary('secret-resolution-started', 'first', initial),
        events[1],
        boundary('secret-resolution-completed', 'first', oneLeft),
        boundary('secret-resolution-started', 'second', oneLeft),
        events[4],
        boundary('secret-resolution-completed', 'second', noneLeft)
      ]
      vi.spyOn(internal.session, 'dispatch').mockReturnValue({
        accepted: true,
        state: noneLeft,
        events: secretEvents
      })
      const sync = vi.spyOn(internal, 'syncSecrets').mockImplementation(() => undefined)
      vi.spyOn(internal.secretZoneView, 'revealOrigin').mockReturnValue({
        x: 1027,
        y: 100
      })
      const reveals: Array<{ consume: () => void; finish: () => void }> = []
      const reveal = vi
        .spyOn(internal.secretRevealView, 'present')
        .mockImplementation(
          (_id, _origin, consume) =>
            new Promise((finish) => reveals.push({ consume, finish }))
        )
      const effects = vi.spyOn(internal, 'presentEffectResolved').mockResolvedValue()
      internal.dispatchCommand({ type: 'play-card' })
      expect(internal.dispatchCommand({ type: 'end-turn' }).accepted).toBe(false)
      const job = internal.enqueuePresentation(noneLeft, () =>
        internal.presentResolutionEvents(secretEvents)
      )
      await flush()
      expect(reveals).toHaveLength(1)
      expect(effects).not.toHaveBeenCalled()
      expect(
        internal
          .presentationState()
          .players.find((player) => player.participantId === participantId)!.secrets
      ).toHaveLength(2)
      expect(reveal.mock.calls[0][1]).toEqual({ x: 1027, y: 100 })
      reveals[0].consume()
      expect(
        sync.mock.lastCall![0].players.find(
          (player) => player.participantId === participantId
        )!.secrets
      ).toHaveLength(1)
      expect(effects).not.toHaveBeenCalled()
      reveals[0].finish()
      await flush()
      expect(effects).toHaveBeenCalledTimes(1)
      expect(reveals).toHaveLength(2)
      reveals[1].consume()
      expect(
        sync.mock.lastCall![0].players.find(
          (player) => player.participantId === participantId
        )!.secrets
      ).toHaveLength(0)
      reveals[1].finish()
      await job
      expect(effects).toHaveBeenCalledTimes(2)
      expect(internal.randomSpellRevision).toBeNull()
    }
  )

  it('continues Secret effects when artwork preparation fails', async () => {
    const { internal, before, after, events, owner } = playback()
    const boundary = {
      secretId: 'secret',
      participantId: owner,
      cardId: asCardId('classic_counterspell')
    }
    const secretEvents: OpeningMatchEvent[] = [
      { ...boundary, type: 'secret-resolution-started', state: before },
      events[1],
      { ...boundary, type: 'secret-resolution-completed', state: after }
    ]
    vi.spyOn(internal.session, 'dispatch').mockReturnValue({
      accepted: true,
      state: after,
      events: secretEvents
    })
    vi.spyOn(internal.secretRevealView, 'present').mockRejectedValue(
      new Error('artwork unavailable')
    )
    vi.spyOn(internal, 'syncSecrets').mockImplementation(() => undefined)
    const effect = vi.spyOn(internal, 'presentEffectResolved').mockResolvedValue()
    internal.dispatchCommand({ type: 'play-card' })
    await internal.enqueuePresentation(after, () =>
      internal.presentResolutionEvents(secretEvents)
    )
    expect(effect).toHaveBeenCalledOnce()
    expect(internal.randomSpellRevision).toBeNull()
  })

  it('waits for each reveal and effect, uses intermediate states, and locks actions immediately', async () => {
    const { internal, state, middle, after, events } = playback()
    const dispatch = vi
      .spyOn(internal.session, 'dispatch')
      .mockReturnValue({ accepted: true, state: after, events })
    internal.dispatchCommand({ type: 'play-card' })
    expect(internal.randomSpellRevision).toBe(after.revision)
    expect(internal.presentationState()).toEqual(state)
    expect(internal.dispatchCommand({ type: 'end-turn' }).accepted).toBe(false)
    expect(dispatch).toHaveBeenCalledTimes(1)
    const reveals: Array<() => void> = []
    const effects: Array<() => void> = []
    const preview = vi
      .spyOn(internal.remoteCardPlayPreview, 'present')
      .mockImplementation(() => new Promise((resolve) => reveals.push(resolve)))
    const seen: OpeningMatchState[] = []
    vi.spyOn(internal, 'presentEffectResolved').mockImplementation(() => {
      seen.push(internal.presentationState())
      return new Promise((resolve) => effects.push(resolve))
    })
    let idle = false
    const waiting = internal.waitForResolutionIdle().then(() => {
      idle = true
    })
    const job = internal.enqueuePresentation(after, () =>
      internal.presentResolutionEvents(events)
    )
    await flush()
    expect(reveals).toHaveLength(1)
    expect(effects).toHaveLength(0)
    expect(idle).toBe(false)
    expect(preview.mock.calls[0][2]).toEqual({
      side: 'local',
      concealSecret: false,
      onOrigin: expect.any(Function)
    })
    reveals[0]()
    await flush()
    expect(seen).toEqual([middle])
    expect(reveals).toHaveLength(1)
    effects[0]()
    await flush()
    expect(reveals).toHaveLength(2)
    expect(seen).toHaveLength(1)
    reveals[1]()
    await flush()
    expect(seen).toEqual([middle, after])
    effects[1]()
    await job
    await waiting
    expect(internal.randomSpellRevision).toBeNull()
    expect(internal.randomSpellState).toBeNull()
    expect(idle).toBe(true)
  })

  it('continues after preview failure and releases the barrier after a failed presentation', async () => {
    const { internal, after, events } = playback()
    vi.spyOn(internal.session, 'dispatch').mockReturnValue({
      accepted: true,
      state: after,
      events
    })
    internal.dispatchCommand({ type: 'play-card' })
    vi.spyOn(internal.remoteCardPlayPreview, 'present').mockRejectedValue(
      new Error('artwork')
    )
    const effect = vi.spyOn(internal, 'presentEffectResolved').mockResolvedValue()
    await internal.enqueuePresentation(after, () =>
      internal.presentResolutionEvents(events)
    )
    expect(effect).toHaveBeenCalledTimes(2)
    expect(internal.randomSpellRevision).toBeNull()
    internal.dispatchCommand({ type: 'play-card' })
    await expect(
      internal.enqueuePresentation(after, async () => {
        throw new Error('entrance')
      })
    ).rejects.toThrow('entrance')
    expect(internal.randomSpellRevision).toBeNull()
  })

  it('stops a local minion sequence on scene exit and releases AI waiters', async () => {
    const { value, internal, after, events } = playback()
    const result = { accepted: true as const, state: after, events }
    vi.spyOn(internal.session, 'dispatch').mockReturnValue(result)
    internal.dispatchCommand({ type: 'play-card' })
    const card = new Container()
    vi.spyOn(
      internal.remoteCardPlayPreview as unknown as {
        createCard(): Promise<Container>
      },
      'createCard'
    ).mockResolvedValue(card)
    vi.spyOn(internal.hand, 'applyLayout').mockResolvedValue()
    const effect = vi.spyOn(internal, 'presentEffectResolved').mockResolvedValue()
    const entry: HandEntry = {
      card: {
        instanceId: 'yogg',
        cardId: asCardId('whispers_of_the_old_gods_yogg_saron_hopes_end')
      },
      slot: mulliganSlot('yogg'),
      displaced: false,
      restTransform: undefined
    }
    const idle = internal.waitForResolutionIdle()
    const job = internal.enqueuePresentation(after, () =>
      internal.presentAcceptedMinionPlay(entry, result)
    )
    await flush()
    expect(internal.remoteCardPlayPreview.children).toHaveLength(1)
    value.dispose()
    await job
    await idle
    expect(effect).not.toHaveBeenCalled()
    expect(card.destroyed).toBe(true)
    expect(internal.randomSpellState).toBeNull()
  })

  it('bounds nested effects by the next boundary, not the outer spell final state', () => {
    const { before, middle, after, events } = playback()
    const nested = [
      events[0],
      events[1],
      events[3],
      events[4],
      events[5],
      events[1],
      events[2]
    ]
    expect(randomSpellPresentationStates(nested, after)).toEqual([
      before,
      middle,
      middle,
      after,
      after,
      middle,
      middle
    ])
    expect(randomSpellPresentationStates([events[1]], after)).toBeNull()
  })

  it('keeps Secrets nested inside random spells bounded by their own snapshots', () => {
    const { before, middle, after, events, owner } = playback()
    const secret = {
      secretId: 'nested-secret',
      participantId: owner,
      cardId: asCardId('classic_counterspell')
    }
    const nested: OpeningMatchEvent[] = [
      events[0],
      events[1],
      { ...secret, type: 'secret-resolution-started', state: before },
      events[1],
      { ...secret, type: 'secret-resolution-completed', state: middle },
      events[4],
      events[5]
    ]
    expect(randomSpellPresentationStates(nested, after)).toEqual([
      before,
      before,
      before,
      middle,
      middle,
      after,
      after
    ])
  })
})

describe('Legendary minion entrance shake', () => {
  it.each([
    {
      remote: false,
      legendary: false,
      slot: false,
      preview: false,
      cancel: false,
      handPull: true
    },
    {
      remote: true,
      legendary: false,
      slot: false,
      preview: false,
      cancel: false,
      handPull: true
    },
    ...[false, true].flatMap((remote) =>
      [false, true].map((legendary) => ({
        remote,
        legendary,
        slot: false,
        preview: false,
        cancel: false,
        deckPull: true,
        handPull: false,
        summoned: false
      }))
    ),
    { remote: false, legendary: true, slot: true, preview: false, cancel: false },
    { remote: true, legendary: true, slot: true, preview: false, cancel: false },
    { remote: false, legendary: false, slot: true, preview: false, cancel: false },
    { remote: false, legendary: true, slot: false, preview: false, cancel: false },
    { remote: true, legendary: true, slot: false, preview: false, cancel: false },
    { remote: false, legendary: true, slot: true, preview: true, cancel: false },
    { remote: false, legendary: true, slot: true, preview: true, cancel: true },
    {
      remote: false,
      legendary: true,
      slot: true,
      preview: false,
      cancel: false,
      summoned: true
    }
  ])('shakes only on eligible landings: %j', async (scenario) => {
    const deckPull = 'deckPull' in scenario && scenario.deckPull
    const value = board()
    value.position.set(17, 23)
    const internal = value as unknown as {
      session: GameBoardSession
      animationScope: AnimationScope
      createSlot(): Promise<GameCardSlot>
      deckViews: Map<PlayerId, { drawOrigin: Sprite }>
      resolver: { loadArtwork(): Promise<Texture> }
      landingCracks: MinionLandingCracks
      landingDust: MinionLandingDust
      cardPlayAnimation: CardPlayAnimation
      presentMinionPlayed(
        event: OpeningMatchEvent,
        slot?: GameCardSlot,
        removedFromHand?: boolean,
        retainForTargeting?: boolean,
        preview?: PendingMinionTargetPreview
      ): Promise<MinionPreviewPresentation | null>
    }
    if (deckPull) {
      const deck = new Sprite(Texture.WHITE)
      value.addChild(deck)
      vi.spyOn(internal.deckViews, 'get').mockReturnValue({ drawOrigin: deck })
      const incoming = mulliganSlot('deck-recruit')
      const card = new Sprite(Texture.WHITE)
      card.scale.set(620, 900)
      incoming.addChild(card)
      Object.assign(incoming, { card, setMulliganInteractionEnabled: vi.fn() })
      vi.spyOn(internal, 'createSlot').mockResolvedValue(incoming)
    }
    vi.spyOn(internal.resolver, 'loadArtwork').mockResolvedValue(Texture.WHITE)
    vi.spyOn(internal.cardPlayAnimation, 'createMinionAura').mockImplementation(
      () => new Sprite(Texture.WHITE)
    )
    vi.spyOn(internal.cardPlayAnimation, 'createCardBurst').mockImplementation(
      () => new Sprite(Texture.WHITE)
    )
    vi.spyOn(internal.cardPlayAnimation, 'detachMinionAura').mockImplementation(
      () => {}
    )
    vi.spyOn(internal.cardPlayAnimation, 'alignMinionArtwork').mockReturnValue(false)
    vi.spyOn(internal.cardPlayAnimation, 'emitMinionParticles').mockImplementation(
      (timeline, _layer, _source, stage) => {
        // Keep particles alive past landing to distinguish impact from completion.
        if (stage === 'settle') timeline.to({}, { duration: 0.9 }, 0)
        return new Container()
      }
    )
    const timelines: gsap.core.Timeline[] = []
    const makeTimeline = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const timeline = makeTimeline(vars)
      timeline.pause()
      timelines.push(timeline)
      return timeline
    })
    const cracks = vi.spyOn(internal.landingCracks, 'play')
    expect(internal.landingCracks.zIndex).toBeGreaterThan(MATCH_LAYERS.board)
    expect(internal.landingCracks.zIndex).toBeLessThan(MATCH_LAYERS.shadows)
    const dust = vi.spyOn(internal.landingDust, 'play')
    const shake = vi.spyOn(ScreenShake, 'runScreenShake')
    for (const player of internal.session.getState().players)
      internal.session.dispatch({
        type: 'confirm-mulligan',
        participantId: player.participantId,
        replaceInstanceIds: []
      })
    const result = internal.session.dispatch({
      type: 'dev-summon-minion',
      participantId: scenario.remote
        ? internal.session.remoteParticipantId
        : internal.session.localParticipantId,
      cardId: asCardId(scenario.legendary ? 'classic_gruul' : 'basic_bloodfen_raptor')
    })
    if (!result.accepted) throw new Error(result.message)
    const summoned = result.events.find(
      (event) => event.type === 'dev-minion-summoned'
    )!
    const event = {
      ...summoned,
      type:
        scenario.handPull || deckPull
          ? 'minion-summoned'
          : scenario.summoned
            ? 'dev-minion-summoned'
            : 'minion-played',
      ...(deckPull
        ? { sourceZone: 'deck' }
        : scenario.handPull
          ? { sourceZone: 'hand' }
          : {})
    } as OpeningMatchEvent
    const slot = scenario.slot
      ? Object.assign(mulliganSlot('legendary-entrance'), {
          card: new Container(),
          beginMinionPlayTransition: vi.fn()
        })
      : undefined
    const preview = scenario.preview
      ? ({
          cancelled: false,
          playEffects: new Set(),
          activeTimelines: new Set()
        } as unknown as PendingMinionTargetPreview)
      : undefined
    let done = false
    const job = internal.presentMinionPlayed(
      event,
      slot,
      false,
      scenario.preview,
      preview
    )
    if (slot) {
      expect(slot.parent?.zIndex).toBe(
        scenario.preview ? MATCH_LAYERS.selectedCard : MATCH_LAYERS.summons
      )
    }
    void job.then(() => {
      done = true
    })
    // Finish the charge, then stop immediately before the landing callback.
    for (let pass = 0; pass < 30 && timelines.length < 2; pass++) {
      if (scenario.slot || deckPull) timelines[0]?.progress(1)
      await Promise.resolve()
      if (!scenario.slot && !deckPull && timelines.length) break
    }
    const landing = timelines[scenario.slot || deckPull ? 1 : 0]
    expect(landing).toBeDefined()
    const landingTime =
      scenario.slot || deckPull
        ? CARD_PLAY_LAYOUT.minion.settleDuration
        : landing.duration()
    landing.time(landingTime - 0.001, false)
    expect(shake).not.toHaveBeenCalled()
    expect(dust).not.toHaveBeenCalled()
    expect(cracks).not.toHaveBeenCalled()
    if (scenario.cancel && preview) preview.cancelled = true
    landing.time(landingTime, false)
    await Promise.resolve()
    const eligible = scenario.legendary && !scenario.cancel && !scenario.summoned
    expect(shake).toHaveBeenCalledTimes(eligible ? 1 : 0)
    expect(cracks).toHaveBeenCalledTimes(
      !scenario.cancel && hasMinionLandingCracks(event) ? 1 : 0
    )
    expect(dust).toHaveBeenCalledTimes(!scenario.cancel && !scenario.summoned ? 1 : 0)
    if (eligible) {
      expect(shake).toHaveBeenCalledWith(
        value,
        internal.animationScope,
        CARD_PLAY_LAYOUT.minion.legendaryShake
      )
      expect(done).toBe(false)
      const shaking = timelines.at(-1)!
      shaking.time(shaking.duration() / 8, false)
      expect(value.x).not.toBe(17)
      if (scenario.preview) {
        preview!.cancelled = true
        shaking.kill()
      } else shaking.progress(1, false)
    }
    landing.progress(1, false)
    await job
    expect(value.position.x).toBe(17)
    expect(value.position.y).toBe(23)
    if (eligible && !scenario.preview) {
      await internal.presentMinionPlayed(event)
      expect(shake).toHaveBeenCalledTimes(1)
      expect(dust).toHaveBeenCalledTimes(1)
    }
  })
})

describe('board lifecycle preservation', () => {
  it('opens a fresh gap for a queued hand entrance and waits for a token summon gap', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      boardPositions: BoardPositionController
      animationScope: AnimationScope
      resolver: { loadArtwork(): Promise<Texture> }
      cardPlayAnimation: {
        createMinionAura(): Container
        createCardBurst(): Sprite
        detachMinionAura(): void
        emitMinionParticles(): Container
        alignMinionArtwork(): void
      }
      localMinionViews: readonly MinionView[]
      selectedCombatView: MinionView | null
      combatInProgress: boolean
      deselectAttacker(animate: boolean): void
      presentMinionPlayed(
        event: Extract<OpeningMatchEvent, { type: 'dev-minion-summoned' }>,
        slot?: GameCardSlot,
        removedFromHand?: boolean
      ): Promise<MinionPreviewPresentation | null>
    }
    vi.spyOn(internal.resolver, 'loadArtwork').mockResolvedValue(Texture.WHITE)
    vi.spyOn(internal.cardPlayAnimation, 'createMinionAura').mockImplementation(
      () => new Container()
    )
    vi.spyOn(internal.cardPlayAnimation, 'createCardBurst').mockImplementation(
      () => new Sprite(Texture.WHITE)
    )
    vi.spyOn(internal.cardPlayAnimation, 'detachMinionAura').mockImplementation(
      () => undefined
    )
    vi.spyOn(internal.cardPlayAnimation, 'emitMinionParticles').mockImplementation(
      () => new Container()
    )
    vi.spyOn(internal.cardPlayAnimation, 'alignMinionArtwork').mockImplementation(
      () => undefined
    )
    const animations: gsap.core.Animation[] = []
    const makeTimeline = internal.animationScope.timeline.bind(internal.animationScope)
    const makeTween = internal.animationScope.to.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const result = makeTimeline(vars)
      animations.push(result)
      return result
    })
    vi.spyOn(internal.animationScope, 'to').mockImplementation((target, vars) => {
      const result = makeTween(target, vars)
      animations.push(result)
      return result
    })
    const finish = async (job: Promise<unknown>): Promise<void> => {
      let done = false
      void job.then(() => {
        done = true
      })
      for (let pass = 0; pass < 60 && !done; pass++) {
        for (const animation of animations)
          if (animation.progress() < 1) animation.progress(1)
        await Promise.resolve()
      }
      expect(done).toBe(true)
      await job
    }
    const event = (cardId: string, position: number) => {
      const result = internal.session.dispatch({
        type: 'dev-summon-minion',
        participantId: internal.session.localParticipantId,
        cardId: asCardId(cardId)
      })
      expect(result.accepted).toBe(true)
      if (!result.accepted) throw new Error(result.message)
      const events: readonly OpeningMatchEvent[] = result.events
      const summoned = events.find(
        (
          candidate
        ): candidate is Extract<OpeningMatchEvent, { type: 'dev-minion-summoned' }> =>
          candidate.type === 'dev-minion-summoned'
      )!
      expect(summoned).toBeDefined()
      return { ...summoned, position }
    }
    for (const player of internal.session.getState().players)
      expect(
        internal.session.dispatch({
          type: 'confirm-mulligan',
          participantId: player.participantId,
          replaceInstanceIds: []
        }).accepted
      ).toBe(true)
    await finish(
      internal.presentMinionPlayed(event('naxxramas_undertaker', 0), undefined, false)
    )
    await finish(
      internal.presentMinionPlayed(event('classic_leper_gnome', 0), undefined, false)
    )
    const alleycat = event('mean_streets_of_gadgetzan_alleycat', 1)
    const slot = Object.assign(mulliganSlot(alleycat.minion.instanceId), {
      card: new Container(),
      beginMinionPlayTransition: vi.fn()
    })
    // Simulate the preceding action closing the earlier hover gap before the
    // accepted card's entrance gets its turn in the presentation queue.
    internal.boardPositions.preview('local', 'drag', 1)
    internal.boardPositions.preview('local', 'drag', null)
    const arriving = internal.presentMinionPlayed(alleycat, slot, false)
    // Committing Undertaker's queued attack must leave its row slide running
    // while Alleycat is using that slide to make room for its entrance.
    internal.selectedCombatView = internal.localMinionViews[1]
    internal.combatInProgress = true
    internal.deselectAttacker(false)
    await finish(arriving)
    const [leper, cat, undertaker] = internal.localMinionViews
    const step = GAME_BOARD_LAYOUT.boardMinions.local.maxStep
    expect(cat.x - leper.x).toBeCloseTo(step)
    expect(undertaker.x - cat.x).toBeCloseTo(step)
    const summon = internal.presentMinionPlayed(
      event('mean_streets_of_gadgetzan_tabbycat', 2),
      undefined,
      false
    )
    await Promise.resolve()
    expect(internal.localMinionViews).toHaveLength(3)
    await finish(summon)
    const row = internal.localMinionViews
    for (let index = 1; index < row.length; index++)
      expect(row[index].x - row[index - 1].x).toBeCloseTo(step)
  })

  it.each(['leper-gnome', 'haunted-creeper', 'fiery-bat'])(
    'preserves Alleycat space after %s cleanup and opens space for Tabbycat',
    async (deathrattle) => {
      const value = board()
      const internal = value as unknown as {
        boardPositions: BoardPositionController
        animationScope: AnimationScope
      }
      const positions = internal.boardPositions
      const tweens: gsap.core.Tween[] = []
      const makeTween = internal.animationScope.to.bind(internal.animationScope)
      vi.spyOn(internal.animationScope, 'to').mockImplementation((target, vars) => {
        const tween = makeTween(target, vars)
        tweens.push(tween)
        return tween
      })
      const minion = (instanceId: string): MinionView =>
        Object.assign(new Container(), {
          instanceId,
          setBaseScale: vi.fn(),
          isSelected: () => false
        }) as unknown as MinionView
      const advance = (): void => {
        for (const tween of tweens) if (tween.progress() < 1) tween.progress(1)
      }
      const undertaker = minion('undertaker')
      const first = minion(deathrattle)
      positions.insert('local', 0, first)
      positions.insert('local', 1, undertaker)
      const initial = positions.layout('local')
      advance()
      await initial

      // The next gesture happens while the preceding play still owns queued effects.
      positions.preview('local', 'alleycat', 1)
      positions.preview('local', deathrattle, null)
      positions.finishEntrance('local', deathrattle)
      advance()
      const config = GAME_BOARD_LAYOUT.boardMinions.local
      const expected = layoutBoardRow(3, config)
      expect(first.x).toBe(expected[0].x)
      expect(undertaker.x).toBe(expected[2].x)

      positions.reserve('local', 'alleycat', 1)
      const ready = positions.layout('local')
      // Older cleanup cannot cancel an active entrance with the same numeric index.
      positions.finishEntrance('local', deathrattle)
      await ready
      const alleycat = minion('alleycat')
      const landing = positions.entrancePosition('local', 'alleycat')
      alleycat.position.set(landing.x, landing.y)
      positions.insert('local', 1, alleycat)
      positions.finishEntrance('local', 'alleycat')
      expect(alleycat.x - first.x).toBe(config.maxStep)
      expect(undertaker.x - alleycat.x).toBe(config.maxStep)

      positions.reserve('local', 'tabbycat', 2)
      let spaceReady = false
      const space = positions.layout('local').then(() => {
        spaceReady = true
      })
      await Promise.resolve()
      expect(spaceReady).toBe(false)
      // Repeated cleanup/layout requests must await the existing movement, not
      // interrupt it and report an early completion to the incoming summon.
      const repeated = positions.layout('local')
      advance()
      await Promise.all([space, repeated])
      const tabbycat = minion('tabbycat')
      const tabbyLanding = positions.entrancePosition('local', 'tabbycat')
      tabbycat.position.set(tabbyLanding.x, tabbyLanding.y)
      positions.insert('local', 2, tabbycat)
      positions.finishEntrance('local', 'tabbycat')
      expect(tabbycat.x - alleycat.x).toBe(config.maxStep)
      expect(undertaker.x - tabbycat.x).toBe(config.maxStep)
    }
  )

  it('defers placement previews during travel and releases cancelled entrances', async () => {
    const value = board()
    const internal = value as unknown as {
      boardPositions: BoardPositionController
      animationScope: AnimationScope
    }
    const positions = internal.boardPositions
    const attacker = Object.assign(new Container(), {
      instanceId: 'attacker',
      setBaseScale: vi.fn(),
      isSelected: () => false
    }) as unknown as MinionView
    positions.insert('local', 0, attacker)
    const center = GAME_BOARD_LAYOUT.boardMinions.local.centerX
    attacker.position.set(center, GAME_BOARD_LAYOUT.boardMinions.local.baselineY)
    positions.beginMotion(attacker)
    positions.preview('local', 'next-card', 0)
    expect(positions.restingPosition(attacker)?.x).toBe(center)
    positions.endMotion(attacker)
    expect(positions.restingPosition(attacker)?.x).toBeGreaterThan(center)
    positions.reserve('local', 'next-card', 0)
    positions.finishEntrance('local', 'next-card')
    expect(positions.restingPosition(attacker)?.x).toBe(center)
    positions.reserve('local', 'replacement', 0)
    const waiting = positions.layout('local')
    // Disposal resolves movement waiters without leaving a reservation or tween.
    value.dispose()
    await waiting
    expect(positions.views('local')).toHaveLength(0)
  })

  function trackingBoard() {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      cardSelectionOverlay: CardSelectionOverlay
      createSlot(card: OpeningCard): Promise<GameCardSlot>
      handleWindowBlur(): void
      handleWindowPointerDown(event: PointerEvent): void
      toRendererPoint(x: number, y: number): { x: number; y: number }
      restorePendingChoice(): Promise<void>
      presentResolutionEvents(events: readonly OpeningMatchEvent[]): Promise<void>
      syncTurnHud(): void
      syncTurnControls(): void
      createHeroes(state: OpeningMatchState): void
    }
    const session = internal.session
    const owner = session.localParticipantId
    for (const player of session.getState().players)
      session.dispatch({
        type: 'confirm-mulligan',
        participantId: player.participantId,
        replaceInstanceIds: []
      })
    if (session.getState().activePlayerId !== owner)
      session.dispatch({ type: 'end-turn', participantId: session.remoteParticipantId })
    session.dispatch({
      type: 'dev-set-mana',
      participantId: owner,
      available: 10,
      maximum: 10
    })
    session.dispatch({
      type: 'dev-add-card',
      participantId: owner,
      cardId: asCardId('basic_tracking')
    })
    const card = session
      .getState()
      .players.find((player) => player.participantId === owner)!
      .hand.find((card) => card.cardId === 'basic_tracking')!
    expect(
      session.dispatch({
        type: 'play-card',
        participantId: owner,
        cardInstanceId: card.instanceId
      }).accepted
    ).toBe(true)
    expect(session.getState().pendingDiscover?.candidates).toHaveLength(3)
    vi.spyOn(internal, 'createSlot').mockImplementation(async (card) =>
      mulliganSlot(card.instanceId)
    )
    vi.spyOn(internal, 'syncTurnHud').mockImplementation(() => undefined)
    vi.spyOn(internal, 'syncTurnControls').mockImplementation(() => undefined)
    // Exercise command dispatch without rendering the hand animation.
    vi.spyOn(internal, 'presentResolutionEvents').mockImplementation(async () => {
      const pending = session.getState().pendingDiscover
      if (pending) await internal.cardSelectionOverlay.show(pending.candidates)
      else internal.cardSelectionOverlay.clear()
    })
    return { value, internal, session, owner }
  }

  it.each(['blur', 'right-click'] as const)(
    'keeps Tracking selectable after %s, including artwork loading',
    async (action) => {
      const { internal, session, owner } = trackingBoard()
      const overlay = internal.cardSelectionOverlay
      const pending = session.getState().pendingDiscover!
      const releases: Array<() => void> = []
      vi.mocked(internal.createSlot).mockImplementation(
        (card) =>
          new Promise((resolve) =>
            releases.push(() => resolve(mulliganSlot(card.instanceId)))
          )
      )
      const interrupt = () => {
        if (action === 'blur') internal.handleWindowBlur()
        else {
          vi.spyOn(internal, 'toRendererPoint').mockReturnValue({ x: 0, y: 0 })
          internal.handleWindowPointerDown({
            button: 2,
            clientX: 0,
            clientY: 0
          } as PointerEvent)
        }
      }
      const showing = overlay.show(pending.candidates)
      interrupt()
      releases.forEach((release) => release())
      await showing
      interrupt()
      expect(overlay.visible).toBe(true)
      expect(session.getState().pendingDiscover).toEqual(pending)
      expect(
        session.dispatch({ type: 'end-turn', participantId: owner }).accepted
      ).toBe(false)
      const cards = overlay.getChildByLabel('game.card-selection.cards')!
      expect(cards.children).toHaveLength(3)
      cards.children[0].emit('pointertap', { button: 0 } as FederatedPointerEvent)
      expect(session.getState().pendingDiscover).toBeUndefined()
      expect(
        session
          .getState()
          .players.find((player) => player.participantId === owner)!
          .hand.some((card) => card.instanceId === pending.candidates[0].instanceId)
      ).toBe(true)
      expect(
        session.dispatch({ type: 'end-turn', participantId: owner }).accepted
      ).toBe(true)
      await Promise.resolve()
    }
  )

  it('restores Tracking after a rejected selection and allows retry', async () => {
    const { internal, session } = trackingBoard()
    const overlay = internal.cardSelectionOverlay
    await internal.restorePendingChoice()
    const restore = vi.spyOn(internal, 'restorePendingChoice')
    vi.spyOn(session, 'dispatch').mockReturnValueOnce({
      accepted: false,
      state: session.getState(),
      events: [],
      code: 'invalid-command',
      message: 'Rejected for regression test'
    })
    overlay
      .getChildByLabel('game.card-selection.cards')!
      .children[0].emit('pointertap', { button: 0 } as FederatedPointerEvent)
    await restore.mock.results[0].value
    expect(overlay.visible).toBe(true)
    overlay
      .getChildByLabel('game.card-selection.cards')!
      .children[1].emit('pointertap', { button: 0 } as FederatedPointerEvent)
    expect(session.getState().pendingDiscover).toBeUndefined()
    await Promise.resolve()
  })

  it('preserves mandatory card options on blur and restores them after rejection', async () => {
    const { internal, session, owner } = trackingBoard()
    const state = {
      ...session.getState(),
      pendingDiscover: undefined,
      pendingCardChoice: {
        participantId: owner,
        sourceCardInstanceId: 'mandatory-choice',
        sourceCardId: asCardId('basic_fireball'),
        options: [0, 1].map((choice) => ({
          choice,
          label: `Option ${choice}`,
          presentationCardId: asCardId('basic_fireball')
        }))
      }
    }
    vi.spyOn(session.match, 'getState').mockReturnValue(state)
    await internal.restorePendingChoice()
    internal.handleWindowBlur()
    const overlay = internal.cardSelectionOverlay
    expect(overlay.visible).toBe(true)
    const restore = vi.spyOn(internal, 'restorePendingChoice')
    const dispatch = vi.spyOn(session, 'dispatch').mockReturnValue({
      accepted: false,
      state,
      events: [],
      code: 'invalid-command',
      message: 'Rejected for regression test'
    })
    overlay
      .getChildByLabel('game.card-selection.cards')!
      .children[0].emit('pointertap', { button: 0 } as FederatedPointerEvent)
    await restore.mock.results[0].value
    overlay
      .getChildByLabel('game.card-selection.cards')!
      .children[1].emit('pointertap', { button: 0 } as FederatedPointerEvent)
    await restore.mock.results[1].value
    expect(dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'choose-card-option', choice: 1 })
    )
    vi.mocked(session.match.getState).mockReturnValue({
      ...state,
      pendingCardChoice: undefined
    })
    await internal.restorePendingChoice()
    expect(overlay.visible).toBe(false)
  })

  it('cancels a temporary card choice on blur and returns its card', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      cardPlay: GameCardTargeting
      hand: GameHandView
      cardSelectionOverlay: CardSelectionOverlay
      createSlot(card: OpeningCard): Promise<GameCardSlot>
      handleWindowBlur(): void
    }
    const slot = Object.assign(mulliganSlot('temporary-choice'), {
      suppressPlayableOutline: vi.fn()
    })
    const card = { instanceId: slot.instanceId, cardId: asCardId('basic_fireball') }
    internal.hand.append({ card, slot, displaced: false, restTransform: undefined })
    internal.hand.layer.addChild(slot)
    vi.spyOn(internal, 'createSlot').mockImplementation(async (card) =>
      mulliganSlot(card.instanceId)
    )
    internal.cardPlay.beginCardTargeting(
      { card, slot, displaced: false, restTransform: undefined },
      {
        participantId: internal.session.localParticipantId,
        cardInstanceId: card.instanceId,
        cardId: card.cardId,
        currentCost: 4,
        requiresPosition: false,
        legalPositions: [],
        targetSelectors: [],
        legalTargetOptions: [],
        choiceCount: 1,
        legalChoices: [0],
        choiceOptions: [
          { choice: 0, label: 'Temporary option', presentationCardId: card.cardId }
        ],
        choiceTiming: 'before-play',
        skipTargetedBattlecry: false,
        effectPreview: null
      }
    )
    expect(internal.cardSelectionOverlay.visible).toBe(true)
    expect(slot.visible).toBe(false)
    internal.handleWindowBlur()
    await Promise.resolve()
    expect(internal.cardSelectionOverlay.visible).toBe(false)
    expect(internal.cardPlay.current).toBeNull()
    expect(slot.visible).toBe(true)
  })

  it.each(['concede', 'dispose'] as const)(
    'clears mandatory choices on %s while artwork loads',
    async (action) => {
      const { value, internal } = trackingBoard()
      internal.createHeroes(internal.session.getState())
      const releases: Array<() => void> = []
      const slots: GameCardSlot[] = []
      vi.mocked(internal.createSlot).mockImplementation(
        (card) =>
          new Promise((resolve) =>
            releases.push(() => {
              const slot = mulliganSlot(card.instanceId)
              slots.push(slot)
              resolve(slot)
            })
          )
      )
      const showing = internal.restorePendingChoice()
      if (action === 'concede') value.concede()
      else value.dispose()
      releases.forEach((release) => release())
      await showing
      expect(internal.cardSelectionOverlay.visible).toBe(false)
      expect(slots.every((slot) => slot.destroyed)).toBe(true)
    }
  )

  it.each(['local', 'remote'] as const)(
    'returns a %s attacker to its slot after an interrupted row shift',
    async (side) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        combat: GameCombatPresentation
        animationScope: AnimationScope
        localMinionViews: MinionView[]
        remoteMinionViews: MinionView[]
        insertLocalMinionView(position: number, view: MinionView): void
        insertRemoteMinionView(position: number, view: MinionView): void
        removeMinionView(view: MinionView): void
        applyLocalBoardLayout(): void
        applyRemoteBoardLayout(): void
      }
      const owner =
        side === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId
      const opponent =
        side === 'local'
          ? internal.session.remoteParticipantId
          : internal.session.localParticipantId
      const insert =
        side === 'local'
          ? internal.insertLocalMinionView.bind(internal)
          : internal.insertRemoteMinionView.bind(internal)
      const layout =
        side === 'local'
          ? internal.applyLocalBoardLayout.bind(internal)
          : internal.applyRemoteBoardLayout.bind(internal)
      const config = GAME_BOARD_LAYOUT.boardMinions[side]
      const views: MinionView[] = []
      for (let index = 0; index < 6; index++) {
        const view = await MinionView.create(
          {
            label: `regression-${index}`,
            attack: 2,
            health: 3,
            maxHealth: 3,
            legendary: false,
            taunt: false,
            enraged: false,
            divineShield: false,
            frozen: false,
            stealth: false,
            deathrattle: false,
            poisonous: false,
            aura: false,
            trigger: false,
            inspire: false,
            windfury: false,
            spellDamage: false,
            lifesteal: false,
            elusive: false,
            immune: false
          },
          new Proxy({} as MinionViewTextures, { get: () => Texture.WHITE }),
          Texture.WHITE
        )
        view.instanceId = `regression-${index}`
        view.ownerId = index === 4 ? opponent : owner
        views.push(view)
        if (index < 4) {
          insert(index, view)
          const position = layoutBoardRow(4, config)[index]
          view.position.set(position.x, position.y)
        } else if (index === 4) {
          if (side === 'local') internal.insertRemoteMinionView(0, view)
          else internal.insertLocalMinionView(0, view)
        }
      }
      const attacker = views[1]
      const parent = attacker.parent!
      const timelines: gsap.core.Timeline[] = []
      const tweens: gsap.core.Tween[] = []
      const makeTimeline = internal.animationScope.timeline.bind(
        internal.animationScope
      )
      const makeTween = internal.animationScope.to.bind(internal.animationScope)
      vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
        const animation = makeTimeline(vars)
        timelines.push(animation)
        return animation
      })
      vi.spyOn(internal.animationScope, 'to').mockImplementation((target, vars) => {
        const animation = makeTween(target, vars)
        tweens.push(animation)
        return animation
      })
      const finish = async (job: Promise<void>): Promise<void> => {
        let done = false
        void job.then(() => {
          done = true
        })
        for (let pass = 0; pass < 40 && !done; pass++) {
          for (const animation of timelines) animation.progress(1)
          await Promise.resolve()
        }
        expect(done).toBe(true)
        await job
      }
      // Boar dies; commit Crocolisk's attack only 25 ms into the resulting slide.
      internal.removeMinionView(views[3])
      layout()
      for (const tween of tweens) tween.time(0.025)
      const interruptedX = attacker.x
      const attackerRef = {
        participantId: owner,
        character: { kind: 'minion' as const, instanceId: attacker.instanceId! },
        attack: 2,
        healthBefore: 3,
        armorBefore: 0
      }
      const defenderRef = {
        participantId: opponent,
        character: { kind: 'minion' as const, instanceId: views[4].instanceId! },
        attack: 1,
        healthBefore: 3,
        armorBefore: 0
      }
      await finish(
        internal.combat.presentCombatStarted({
          type: 'combat-started',
          combatId: 'row-shift',
          attacker: attackerRef,
          defender: defenderRef
        })
      )
      const contact = { x: attacker.x, y: attacker.y }
      layout()
      for (const tween of tweens) if (tween.progress() < 1) tween.progress(1)
      expect({ x: attacker.x, y: attacker.y }).toEqual(contact)
      await finish(internal.combat.returnLatestAttacker()!)
      const resting = layoutBoardRow(3, config)[1]
      expect(attacker.parent).toBe(parent)
      expect(attacker.x).toBeCloseTo(resting.x)
      expect(attacker.x).not.toBeCloseTo(interruptedX)
      expect(attacker.x - views[0].x).toBeCloseTo(config.maxStep)

      // A later summon changes the slot again; cleanup must not replay the return.
      insert(3, views[5])
      layout()
      for (const tween of tweens) if (tween.progress() < 1) tween.progress(1)
      const afterSummon = attacker.x
      await finish(
        internal.combat.presentCombatResolved({
          type: 'character-combat-resolved',
          combatId: 'row-shift',
          weapon: null,
          attacker: {
            ...attackerRef,
            damageDealt: 2,
            attemptedDamage: 1,
            healthAfter: 2,
            armorAfter: 0,
            destroyed: false
          },
          defender: {
            ...defenderRef,
            damageDealt: 1,
            attemptedDamage: 2,
            healthAfter: 1,
            armorAfter: 0,
            destroyed: false
          }
        })
      )
      expect(attacker.x).toBeCloseTo(afterSummon)
    }
  )

  it('removes a lethal combat attacker before presenting its Deathrattle', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      combat: GameCombatPresentation
      animationScope: AnimationScope
      findMinionView(ownerId: PlayerId, instanceId: string): MinionView | undefined
      insertLocalMinionView(position: number, view: MinionView): void
      insertRemoteMinionView(position: number, view: MinionView): void
    }
    const owner = internal.session.localParticipantId
    const opponent = internal.session.remoteParticipantId
    const createView = async (instanceId: string, ownerId: PlayerId) => {
      const view = await MinionView.create(
        {
          label: `deathrattle-regression.${instanceId}`,
          attack: 2,
          health: 1,
          maxHealth: 1,
          legendary: false,
          taunt: false,
          enraged: false,
          divineShield: false,
          frozen: false,
          stealth: false,
          deathrattle: false,
          poisonous: false,
          aura: false,
          trigger: false,
          inspire: false,
          windfury: false,
          spellDamage: false,
          lifesteal: false,
          elusive: false,
          immune: false
        },
        new Proxy({} as MinionViewTextures, { get: () => Texture.WHITE }),
        Texture.WHITE
      )
      view.instanceId = instanceId
      view.ownerId = ownerId
      if (ownerId === owner) internal.insertLocalMinionView(0, view)
      else internal.insertRemoteMinionView(0, view)
      return view
    }
    const attacker = await createView('deathrattle-attacker', owner)
    const defender = await createView('deathrattle-defender', opponent)
    const animations: gsap.core.Timeline[] = []
    const makeTimeline = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const animation = makeTimeline(vars)
      animations.push(animation)
      return animation
    })
    const finish = async (job: Promise<void>): Promise<void> => {
      let done = false
      void job.then(() => {
        done = true
      })
      for (let pass = 0; pass < 60 && !done; pass++) {
        for (const animation of animations) animation.progress(1)
        await Promise.resolve()
      }
      expect(done).toBe(true)
      await job
    }
    const attackerRef = {
      participantId: owner,
      character: { kind: 'minion' as const, instanceId: attacker.instanceId! },
      attack: 2,
      healthBefore: 1,
      armorBefore: 0
    }
    const defenderRef = {
      participantId: opponent,
      character: { kind: 'minion' as const, instanceId: defender.instanceId! },
      attack: 1,
      healthBefore: 3,
      armorBefore: 0
    }

    await finish(
      internal.combat.presentCombatStarted({
        type: 'combat-started',
        combatId: 'deathrattle-order',
        attacker: attackerRef,
        defender: defenderRef
      })
    )
    await finish(
      internal.combat.presentDeathBatchStarted({
        type: 'death-batch-started',
        batchId: 'deathrattle-order-batch',
        deaths: [
          {
            instanceId: attacker.instanceId!,
            participantId: owner,
            kind: 'minion',
            cardId: asCardId('one_night_in_karazhan_kindly_grandmother'),
            position: 0,
            hasDeathrattle: true
          }
        ]
      })
    )

    expect(attacker.destroyed).toBe(true)
    expect(internal.findMinionView(owner, attacker.instanceId!)).toBeUndefined()

    const ghostJob = internal.combat.presentDeathrattleGhost(attacker.instanceId!)
    expect(
      internal.combat.layer.getChildByLabel(`game.deathrattle.${attacker.instanceId}`)
    ).toBeDefined()
    expect(attacker.destroyed).toBe(true)
    await finish(ghostJob)

    await finish(
      internal.combat.presentCombatResolved({
        type: 'character-combat-resolved',
        combatId: 'deathrattle-order',
        weapon: null,
        attacker: {
          ...attackerRef,
          damageDealt: 1,
          attemptedDamage: 1,
          healthAfter: 0,
          armorAfter: 0,
          destroyed: true
        },
        defender: {
          ...defenderRef,
          damageDealt: 2,
          attemptedDamage: 2,
          healthAfter: 1,
          armorAfter: 0,
          destroyed: false
        }
      })
    )
    expect(defender.destroyed).toBe(false)
  })

  it('wiggles a dying minion after its lethal combat return', async () => {
    const effect = { setProgress: vi.fn(), dispose: vi.fn() }
    const shatter = vi.spyOn(ShatterEffect, 'createShatter').mockReturnValue(effect)
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      combat: GameCombatPresentation
      animationScope: AnimationScope
      boardPositions: BoardPositionController
      insertLocalMinionView(position: number, view: MinionView): void
      insertRemoteMinionView(position: number, view: MinionView): void
    }
    const owner = internal.session.localParticipantId
    const opponent = internal.session.remoteParticipantId
    const createView = async (instanceId: string, ownerId: PlayerId) => {
      const view = await MinionView.create(
        {
          label: `death-wiggle.${instanceId}`,
          attack: 2,
          health: 1,
          maxHealth: 1,
          legendary: false,
          taunt: false,
          enraged: false,
          divineShield: false,
          frozen: false,
          stealth: false,
          deathrattle: false,
          poisonous: false,
          aura: false,
          trigger: false,
          inspire: false,
          windfury: false,
          spellDamage: false,
          lifesteal: false,
          elusive: false,
          immune: false
        },
        new Proxy({} as MinionViewTextures, { get: () => Texture.WHITE }),
        Texture.WHITE
      )
      view.instanceId = instanceId
      view.ownerId = ownerId
      if (ownerId === owner) internal.insertLocalMinionView(0, view)
      else internal.insertRemoteMinionView(0, view)
      return view
    }
    const attacker = await createView('wiggle-attacker', owner)
    const defender = await createView('wiggle-defender', opponent)
    const resting = internal.boardPositions.restingPosition(attacker)!
    attacker.position.set(resting.x, resting.y)
    const home = { x: resting.x, y: resting.y, parent: attacker.parent }
    const animations: gsap.core.Timeline[] = []
    const makeTimeline = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const animation = makeTimeline(vars)
      animations.push(animation)
      return animation
    })
    const finish = async (job: Promise<void>): Promise<void> => {
      let done = false
      void job.then(() => {
        done = true
      })
      for (let pass = 0; pass < 60 && !done; pass++) {
        for (const animation of animations)
          if (animation.progress() < 1) animation.progress(1)
        await Promise.resolve()
      }
      expect(done).toBe(true)
      await job
    }
    const attackerRef = {
      participantId: owner,
      character: { kind: 'minion' as const, instanceId: attacker.instanceId! },
      attack: 2,
      healthBefore: 1,
      armorBefore: 0
    }
    const defenderRef = {
      participantId: opponent,
      character: { kind: 'minion' as const, instanceId: defender.instanceId! },
      attack: 1,
      healthBefore: 1,
      armorBefore: 0
    }

    await finish(
      internal.combat.presentCombatStarted({
        type: 'combat-started',
        combatId: 'death-wiggle',
        attacker: attackerRef,
        defender: defenderRef
      })
    )
    internal.combat.beginLatestImpact()
    const damage = internal.combat.showDamageIndicator(attacker, 1)!
    const damageTimeline = animations.at(-1)!
    animations.splice(animations.indexOf(damageTimeline), 1)
    await finish(internal.combat.returnLatestAttacker()!)
    expect(attacker.parent).toBe(home.parent)
    expect(attacker.x).toBeCloseTo(home.x)
    expect(attacker.y).toBeCloseTo(home.y)
    expect(damage.destroyed).toBe(false)

    const resolution = internal.combat.presentCombatResolved({
      type: 'minion-combat-resolved',
      combatId: 'death-wiggle',
      attacker: {
        participantId: owner,
        instanceId: attacker.instanceId!,
        attack: 2,
        damageDealt: 1,
        attemptedDamage: 1,
        healthBefore: 1,
        healthAfter: 0,
        destroyed: true
      },
      defender: {
        participantId: opponent,
        instanceId: defender.instanceId!,
        attack: 1,
        damageDealt: 1,
        attemptedDamage: 1,
        healthBefore: 1,
        healthAfter: 0,
        destroyed: true
      }
    })

    const deathTimeline = animations.find((animation) =>
      animation
        .getChildren(false, true, false)
        .some((child) => (child as gsap.core.Tween).vars.rotation !== undefined)
    )!
    const deathTweens = deathTimeline.getChildren(
      false,
      true,
      false
    ) as gsap.core.Tween[]
    const wiggles = deathTweens.filter((tween) => tween.vars.rotation !== undefined)
    const collapse = deathTweens.find((tween) => tween.vars.alpha === 0)!
    deathTimeline.time(BOARD_TIMING.minionDeathWiggle * 0.25)
    expect(shatter).not.toHaveBeenCalled()
    const shardTween = deathTweens.find((tween) => tween.vars.progress === 1)!
    expect(shardTween.startTime()).toBeCloseTo(BOARD_TIMING.minionDeathWiggle)
    expect(wiggles).toHaveLength(4)
    expect(collapse.startTime()).toBeGreaterThan(
      wiggles.at(-1)!.startTime() + wiggles.at(-1)!.duration() - 0.001
    )
    expect(attacker.x).toBeCloseTo(home.x)
    expect(attacker.y).toBeCloseTo(home.y)
    expect(attacker.alpha).toBe(1)
    expect(Math.abs(attacker.rotation)).toBeGreaterThan(0.01)
    await finish(resolution)
    expect(shatter).toHaveBeenCalled()
    expect(effect.dispose).toHaveBeenCalled()
    expect(attacker.destroyed).toBe(true)
  })

  it('wiggles a minion before a regular death-batch collapse', async () => {
    const effect = { setProgress: vi.fn(), dispose: vi.fn() }
    const shatter = vi.spyOn(ShatterEffect, 'createShatter').mockReturnValue(effect)
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      combat: GameCombatPresentation
      animationScope: AnimationScope
      insertLocalMinionView(position: number, view: MinionView): void
    }
    const owner = internal.session.localParticipantId
    const view = await MinionView.create(
      {
        label: 'death-wiggle.regular',
        attack: 2,
        health: 0,
        maxHealth: 1,
        legendary: false,
        taunt: false,
        enraged: false,
        divineShield: false,
        frozen: false,
        stealth: false,
        deathrattle: false,
        poisonous: false,
        aura: false,
        trigger: false,
        inspire: false,
        windfury: false,
        spellDamage: false,
        lifesteal: false,
        elusive: false,
        immune: false
      },
      new Proxy({} as MinionViewTextures, { get: () => Texture.WHITE }),
      Texture.WHITE
    )
    view.instanceId = 'wiggle-regular'
    view.ownerId = owner
    internal.insertLocalMinionView(0, view)
    const animations: gsap.core.Timeline[] = []
    const makeTimeline = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const animation = makeTimeline(vars)
      animations.push(animation)
      return animation
    })

    const job = internal.combat.presentDeathBatchStarted({
      type: 'death-batch-started',
      batchId: 'death-wiggle-regular',
      deaths: [
        {
          instanceId: view.instanceId!,
          participantId: owner,
          kind: 'minion',
          cardId: asCardId('basic_bloodfen_raptor'),
          position: 0,
          hasDeathrattle: false
        }
      ]
    })
    const deathTimeline = animations[0]!
    const deathTweens = deathTimeline.getChildren(
      false,
      true,
      false
    ) as gsap.core.Tween[]
    const wiggles = deathTweens.filter((tween) => tween.vars.rotation !== undefined)
    const collapse = deathTweens.find((tween) => tween.vars.alpha === 0)!
    expect(wiggles).toHaveLength(4)
    expect(collapse.startTime()).toBeGreaterThan(
      wiggles.at(-1)!.startTime() + wiggles.at(-1)!.duration() - 0.001
    )
    deathTimeline.time(BOARD_TIMING.minionDeathWiggle * 0.25)
    expect(shatter).not.toHaveBeenCalled()
    const shardTween = deathTweens.find((tween) => tween.vars.progress === 1)!
    expect(shardTween.startTime()).toBeCloseTo(BOARD_TIMING.minionDeathWiggle)
    expect(Math.abs(view.rotation)).toBeGreaterThan(0.01)
    expect(view.alpha).toBe(1)
    deathTimeline.time(BOARD_TIMING.minionDeathWiggle + 0.01)
    expect(shatter).toHaveBeenCalledOnce()
    expect(view.rotation).toBeCloseTo(0)
    deathTimeline.progress(1)
    await job
    expect(effect.dispose).toHaveBeenCalledOnce()
    expect(view.destroyed).toBe(true)
  })

  it.each([
    [0, false],
    [0, true],
    [1, false],
    [1, true]
  ] as const)(
    'plays Keeper choice %s with one target click (before preview ready: %s)',
    async (choice, clickBeforeReady) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        hand: GameHandView
        cardPlay: GameCardTargeting
        cardSelectionOverlay: CardSelectionOverlay
        presentMinionPlayed(): Promise<MinionPreviewPresentation | null>
        presentAcceptedMinionPlay(): Promise<void>
      }
      const session = internal.session
      const owner = session.localParticipantId
      const opponent = session.remoteParticipantId
      for (const player of session.getState().players)
        expect(
          session.dispatch({
            type: 'confirm-mulligan',
            participantId: player.participantId,
            replaceInstanceIds: []
          }).accepted
        ).toBe(true)
      if (session.getState().activePlayerId !== owner)
        expect(
          session.dispatch({ type: 'end-turn', participantId: opponent }).accepted
        ).toBe(true)
      expect(
        session.dispatch({
          type: 'dev-set-mana',
          participantId: owner,
          available: 10,
          maximum: 10
        }).accepted
      ).toBe(true)
      expect(
        session.dispatch({
          type: 'dev-add-card',
          participantId: owner,
          cardId: asCardId('classic_keeper_of_the_grove')
        }).accepted
      ).toBe(true)
      expect(
        session.dispatch({
          type: 'dev-summon-minion',
          participantId: opponent,
          cardId: asCardId('basic_chillwind_yeti')
        }).accepted
      ).toBe(true)
      const state = session.getState()
      const card = state.players
        .find((player) => player.participantId === owner)!
        .hand.find((candidate) => candidate.cardId === 'classic_keeper_of_the_grove')!
      const enemy = state.players.find((player) => player.participantId === opponent)!
        .board[0]!
      const slot = Object.assign(mulliganSlot(card.instanceId), {
        suppressPlayableOutline: vi.fn()
      })
      const entry: HandEntry = {
        card,
        slot,
        restTransform: layoutHand(1)[0]!,
        displaced: false
      }
      internal.hand.append(entry)
      internal.hand.layer.addChild(slot)
      vi.spyOn(internal.cardSelectionOverlay, 'showChoices').mockResolvedValue()
      vi.spyOn(internal, 'presentAcceptedMinionPlay').mockResolvedValue()
      let finish!: (presentation: MinionPreviewPresentation) => void
      const present = vi.spyOn(internal, 'presentMinionPlayed').mockReturnValue(
        new Promise((resolve) => {
          finish = resolve
        })
      )
      const input = session.match.getPlayInput!(owner, card.instanceId)!
      internal.cardPlay.beginCardTargeting(entry, input, 0)
      expect(present).not.toHaveBeenCalled()
      internal.cardPlay.chooseCardPlayOption(choice)
      await Promise.resolve() // Targeted entrances use the same presentation queue.
      expect(present).toHaveBeenCalledTimes(1)
      expect(slot.visible).toBe(true)
      const preview = internal.cardPlay.minionTargetPreview()!
      const target = Object.assign(new Container(), {
        ownerId: opponent,
        instanceId: enemy.instanceId
      }) as unknown as MinionView
      const view = Object.assign(new Container(), {
        setTargetable: vi.fn(),
        setTargetingOutline: vi.fn()
      }) as unknown as MinionView
      try {
        if (clickBeforeReady) {
          internal.cardPlay.commitCardTarget(target)
          expect(session.getState().revision).toBe(state.revision)
        }
        finish({ view, slot, resting: { x: 960, y: 600, scale: 1 } })
        await preview.presentationPromise
        await Promise.resolve()
        if (!clickBeforeReady) internal.cardPlay.commitCardTarget(target)
        const after = session.getState()
        const local = after.players.find((player) => player.participantId === owner)!
        const affected = after.players.find(
          (player) => player.participantId === opponent
        )!.board[0]!
        expect(
          local.hand.some((candidate) => candidate.instanceId === card.instanceId)
        ).toBe(false)
        expect(local.board.some((minion) => minion.cardId === card.cardId)).toBe(true)
        expect(affected.health).toBe(enemy.health - (choice === 0 ? 2 : 0))
        if (choice === 1) expect(affected.silenced).toBe(true)
        expect(internal.cardPlay.current).toBeNull()
      } finally {
        target.destroy()
        view.destroy()
      }
    }
  )

  it('accepts two legal attacks immediately while presenting their impacts in order', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      combat: GameCombatPresentation
      animationScope: AnimationScope
      localMinionViews: MinionView[]
      localMinionLayer: Container
      heroViews: Map<PlayerId, HeroView>
      createHeroes(state: OpeningMatchState): void
      selectAttacker(view: MinionView): void
      attackCharacter(view: HeroView): Promise<void>
    }
    const session = internal.session
    for (const player of session.getState().players)
      expect(
        session.dispatch({
          type: 'confirm-mulligan',
          participantId: player.participantId,
          replaceInstanceIds: []
        }).accepted
      ).toBe(true)
    if (session.getState().activePlayerId !== session.localParticipantId) {
      expect(
        session.dispatch({
          type: 'end-turn',
          participantId: session.remoteParticipantId
        }).accepted
      ).toBe(true)
    }
    for (let index = 0; index < 2; index++)
      expect(
        session.dispatch({
          type: 'dev-summon-minion',
          participantId: session.localParticipantId,
          cardId: asCardId('basic_wolfrider')
        }).accepted
      ).toBe(true)
    for (const player of session.getState().players)
      expect(
        session.dispatch({
          type: 'dev-clear-zone',
          participantId: player.participantId,
          zone: 'hand'
        }).accepted
      ).toBe(true)
    const state = session.getState()
    internal.createHeroes(state)
    const local = state.players.find(
      (player) => player.participantId === session.localParticipantId
    )!
    for (const minion of local.board) {
      const view = await MinionView.create(
        {
          label: `queued-attacker.${minion.instanceId}`,
          attack: minion.attack,
          health: minion.health,
          maxHealth: minion.maxHealth,
          legendary: false,
          taunt: false,
          enraged: false,
          divineShield: false,
          frozen: false,
          stealth: false,
          deathrattle: false,
          poisonous: false,
          aura: false,
          trigger: false,
          inspire: false,
          windfury: false,
          spellDamage: false,
          lifesteal: false,
          elusive: false,
          immune: false
        },
        new Proxy({} as MinionViewTextures, { get: () => Texture.WHITE }),
        Texture.WHITE
      )
      view.ownerId = session.localParticipantId
      view.instanceId = minion.instanceId
      view.cardId = minion.cardId
      view.setCanAttack(true)
      internal.localMinionViews.push(view)
      internal.localMinionLayer.addChild(view)
    }
    const target = internal.heroViews.get(session.remoteParticipantId)!
    const start = vi.spyOn(internal.combat, 'presentCombatStarted')
    const timelines: gsap.core.Timeline[] = []
    const timeline = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const result = timeline(vars)
      timelines.push(result)
      return result
    })
    const dispatch = vi.spyOn(session, 'dispatch')
    internal.selectAttacker(internal.localMinionViews[0]!)
    const first = internal.attackCharacter(target)
    internal.selectAttacker(internal.localMinionViews[1]!)
    const second = internal.attackCharacter(target)
    expect(
      dispatch.mock.results.filter(
        (result) => result.type === 'return' && result.value.accepted
      )
    ).toHaveLength(2)
    const remote = session
      .getState()
      .players.find((player) => player.participantId === session.remoteParticipantId)!
    expect(remote.hero.health).toBe(
      state.players.find(
        (player) => player.participantId === session.remoteParticipantId
      )!.hero.health - local.board.reduce((total, minion) => total + minion.attack, 0)
    )
    let complete = false
    const both = Promise.all([first, second]).then(() => {
      complete = true
    })
    for (let pass = 0; pass < 150 && !complete; pass++) {
      await Promise.resolve()
      for (const animation of timelines) animation.progress(1)
    }
    expect(complete).toBe(true)
    await both
    expect(start.mock.calls.map(([event]) => event.attacker.character)).toEqual(
      local.board.map((minion) => ({ kind: 'minion', instanceId: minion.instanceId }))
    )
    for (const view of internal.localMinionViews)
      expect(view.parent).toBe(internal.localMinionLayer)
  })

  it('defers the weapon HUD sync for a local hero attack', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      heroViews: Map<PlayerId, HeroView>
      createHeroes(state: OpeningMatchState): void
      attackCharacter(target: HeroView): Promise<void>
      dispatchCommand(command: unknown): ReturnType<GameBoardSession['dispatch']>
      syncTurnHud(
        state: OpeningMatchState,
        options?: { readonly skipWeaponSync?: boolean }
      ): void
      syncTurnControls(state: OpeningMatchState): void
      updateCombatPreview(target: HeroView): void
      enqueuePresentation(
        state: OpeningMatchState,
        present: () => Promise<void>
      ): Promise<void>
    }
    for (const player of internal.session.getState().players) {
      const result = internal.session.dispatch({
        type: 'confirm-mulligan',
        participantId: player.participantId,
        replaceInstanceIds: []
      })
      expect(result.accepted).toBe(true)
    }
    const state = internal.session.getState()
    internal.createHeroes(state)
    const attacker = internal.heroViews.get(internal.session.localParticipantId)!
    const target = internal.heroViews.get(internal.session.remoteParticipantId)!
    const resting = GAME_BOARD_LAYOUT.heroes.local.position
    // Commit while the selection lift is only partially complete.
    attacker.position.set(resting.x, resting.y - 7)
    Object.assign(value, { selectedCombatView: attacker })

    const result = { accepted: true as const, state, events: [] as OpeningMatchEvent[] }
    vi.spyOn(internal, 'dispatchCommand').mockReturnValue(result)
    vi.spyOn(internal, 'updateCombatPreview').mockImplementation(() => undefined)
    const syncTurnHud = vi
      .spyOn(internal, 'syncTurnHud')
      .mockImplementation(() => undefined)
    vi.spyOn(internal, 'syncTurnControls').mockImplementation(() => undefined)
    vi.spyOn(internal, 'enqueuePresentation').mockImplementation(async () => {
      // Combat must capture the declared home, not the interrupted lift + 12.
      expect(attacker.x).toBe(resting.x)
      expect(attacker.y).toBe(resting.y)
    })

    await internal.attackCharacter(target)

    expect(syncTurnHud).toHaveBeenNthCalledWith(1, state, {
      skipWeaponSync: true
    })
  })

  it.each(['clear', 'dispose'])(
    'discards choice artwork arriving after overlay %s',
    async (action) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        cardSelectionOverlay: CardSelectionOverlay
        createSlot(card: OpeningCard): Promise<GameCardSlot>
      }
      const releases: Array<(slot: GameCardSlot) => void> = []
      vi.spyOn(internal, 'createSlot').mockImplementation(
        () => new Promise((resolve) => releases.push(resolve))
      )
      const source = asCardId('basic_fireball')
      const showing = internal.cardSelectionOverlay.showChoices(
        internal.session.localParticipantId,
        'pending-choice',
        source,
        [
          { choice: 0, label: 'First', presentationCardId: source },
          { choice: 1, label: 'Second', presentationCardId: source }
        ]
      )
      if (action === 'clear') internal.cardSelectionOverlay.clear()
      else internal.cardSelectionOverlay.dispose()
      const slots = releases.map((resolve, index) => {
        const slot = mulliganSlot(`choice-${index}`)
        resolve(slot)
        return slot
      })
      await showing
      for (const slot of slots) expect(slot.destroyed).toBe(true)
      expect(internal.cardSelectionOverlay.visible).toBe(false)
    }
  )

  it.each(['cancel', 'dispose'])(
    'discards a minion preview that finishes after %s',
    async (action) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        hand: GameHandView
        cardPlay: GameCardTargeting
        presentMinionPlayed(): Promise<MinionPreviewPresentation | null>
        commitPendingCardPlay(): void
      }
      const slot = Object.assign(mulliganSlot('pending-minion'), {
        suppressPlayableOutline: vi.fn()
      })
      const entry: HandEntry = {
        card: { instanceId: slot.instanceId, cardId: asCardId('basic_elven_archer') },
        slot,
        restTransform: layoutHand(1)[0]!,
        displaced: false
      }
      internal.hand.append(entry)
      internal.hand.layer.addChild(slot)
      let finish!: (presentation: MinionPreviewPresentation) => void
      vi.spyOn(internal, 'presentMinionPlayed').mockReturnValue(
        new Promise((resolve) => {
          finish = resolve
        })
      )
      const submit = vi
        .spyOn(internal, 'commitPendingCardPlay')
        .mockImplementation(() => undefined)
      internal.cardPlay.beginCardTargeting(
        entry,
        {
          participantId: internal.session.localParticipantId,
          cardInstanceId: slot.instanceId,
          cardId: entry.card.cardId,
          currentCost: 1,
          requiresPosition: true,
          legalPositions: [0],
          targetSelectors: [{}],
          legalTargetOptions: [
            [{ kind: 'hero', participantId: internal.session.remoteParticipantId }]
          ],
          choiceCount: 0,
          legalChoices: [],
          choiceOptions: [],
          choiceTiming: 'before-play',
          skipTargetedBattlecry: false,
          effectPreview: null
        },
        0
      )
      const preview = internal.cardPlay.minionTargetPreview()!
      await Promise.resolve() // Start the queued preview before testing late artwork.
      if (action === 'cancel') {
        internal.cardPlay.cancelCardTargeting()
        await preview.reversePromise
      } else value.dispose()
      const view = await MinionView.create(
        {
          label: 'late-minion-preview',
          attack: 1,
          health: 1,
          maxHealth: 1,
          legendary: false,
          taunt: false,
          enraged: false,
          divineShield: false,
          frozen: false,
          stealth: false,
          deathrattle: false,
          poisonous: false,
          aura: false,
          trigger: false,
          inspire: false,
          windfury: false,
          spellDamage: false,
          lifesteal: false,
          elusive: false,
          immune: false
        },
        new Proxy({} as MinionViewTextures, { get: () => Texture.WHITE }),
        Texture.WHITE
      )
      finish({ view, slot, resting: { x: 960, y: 600, scale: 1 } })
      await preview.presentationPromise
      await Promise.resolve()
      expect(view.destroyed).toBe(true)
      expect(internal.cardPlay.current).toBeNull()
      expect(submit).not.toHaveBeenCalled()
    }
  )

  it('collects a spell target without dispatching and restores its hidden card on blur', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      hand: GameHandView
      heroViews: Map<PlayerId, HeroView>
      cardPlay: GameCardTargeting
      createHeroes(state: OpeningMatchState): void
      commitPendingCardPlay(): void
      handleWindowBlur(): void
    }
    internal.createHeroes(internal.session.getState())
    const owner = internal.session.localParticipantId
    const target = internal.heroViews.get(internal.session.remoteParticipantId)!
    const slot = Object.assign(mulliganSlot('pending-spell'), {
      suppressPlayableOutline: vi.fn()
    })
    const rest = layoutHand(1)[0]!
    const entry: HandEntry = {
      card: { instanceId: slot.instanceId, cardId: asCardId('basic_fireball') },
      slot,
      restTransform: rest,
      displaced: false
    }
    internal.hand.append(entry)
    internal.hand.layer.addChild(slot)
    const input: PlayCardInput = {
      participantId: owner,
      cardInstanceId: slot.instanceId,
      cardId: entry.card.cardId,
      currentCost: 4,
      requiresPosition: false,
      legalPositions: [],
      targetSelectors: [{}],
      legalTargetOptions: [
        [{ kind: 'hero', participantId: internal.session.remoteParticipantId }]
      ],
      choiceCount: 0,
      legalChoices: [],
      choiceOptions: [],
      choiceTiming: 'before-play',
      skipTargetedBattlecry: false,
      effectPreview: null
    }
    const dispatch = vi.spyOn(internal.session, 'dispatch')
    const submit = vi
      .spyOn(internal, 'commitPendingCardPlay')
      .mockImplementation(() => undefined)
    internal.cardPlay.beginCardTargeting(entry, input)
    expect(slot.visible).toBe(false)
    expect(dispatch).not.toHaveBeenCalled()
    internal.cardPlay.commitCardTarget(target)
    expect(internal.cardPlay.current?.targets).toEqual(input.legalTargetOptions[0])
    expect(submit).toHaveBeenCalledOnce()
    internal.handleWindowBlur()
    expect(internal.cardPlay.current).toBeNull()
    expect(slot.visible).toBe(true)
    gsap.getTweensOf(slot)[0]!.parent!.progress(1)
    await Promise.resolve()
    expect(internal.hand.drag.returning).toBe(false)
    expect(slot.position.x).toBe(rest.x)
    expect(slot.position.y).toBe(rest.y)
  })

  it('owns captured deathrattle ghosts through completion and scene exit', async () => {
    const value = board()
    const { combat } = value as unknown as { combat: GameCombatPresentation }
    combat.captureDeathMarker('captured-death', {
      texture: Texture.WHITE,
      globalPosition: { x: 500, y: 400 },
      worldScale: 0.7
    })
    const first = combat.presentDeathrattleGhost('captured-death')
    const ghost = combat.layer.getChildByLabel('game.deathrattle.captured-death')!
    expect({ x: ghost.x, y: ghost.y, scale: ghost.scale.x }).toEqual({
      x: 500,
      y: 400,
      scale: 0.7
    })
    expect(ghost.eventMode).toBe('none')
    const timeline = gsap.getTweensOf(ghost)[0]!.parent!
    value.pauseAnimations()
    expect(timeline.paused()).toBe(true)
    value.resumeAnimations()
    timeline.progress(1)
    await first
    expect(ghost.destroyed).toBe(true)
    const second = combat.presentDeathrattleGhost('captured-death')
    const interrupted = combat.layer.getChildByLabel('game.deathrattle.captured-death')!
    value.dispose()
    await second
    expect(interrupted.destroyed).toBe(true)
    expect(combat.layer.destroyed).toBe(true)
  })

  it.each([false, true])(
    'restores a combat attacker using queued stats and immunity (persistent: %s)',
    async (persistentImmune) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        animationScope: AnimationScope
        createHeroes(state: OpeningMatchState): void
        heroViews: Map<PlayerId, HeroView>
        combat: GameCombatPresentation
        enqueuePresentation(
          state: OpeningMatchState,
          present: () => Promise<void>
        ): Promise<void>
      }
      for (const player of internal.session.getState().players) {
        const result = internal.session.dispatch({
          type: 'confirm-mulligan',
          participantId: player.participantId,
          replaceInstanceIds: []
        })
        expect(result.accepted).toBe(true)
      }
      const state = internal.session.getState()
      internal.createHeroes(state)
      const [first, second] = state.players
      const attacker = internal.heroViews.get(first.participantId)!
      const defender = internal.heroViews.get(second.participantId)!
      const origin = {
        x: attacker.x,
        y: attacker.y,
        zIndex: attacker.zIndex,
        parent: attacker.parent,
        index: attacker.parent!.getChildIndex(attacker)
      }
      const beforeAttacker = {
        participantId: first.participantId,
        character: { kind: 'hero' } as const,
        attack: 3,
        healthBefore: 30,
        armorBefore: 0,
        immune: true
      }
      const beforeDefender = {
        participantId: second.participantId,
        character: { kind: 'hero' } as const,
        attack: 2,
        healthBefore: 30,
        armorBefore: 0
      }
      if (persistentImmune) {
        expect(
          internal.session.dispatch({
            type: 'dev-summon-minion',
            participantId: first.participantId,
            cardId: 'goblins_vs_gnomes_malganis'
          }).accepted
        ).toBe(true)
      }
      const captured = internal.session.dispatch({
        type: 'dev-set-hero',
        participantId: first.participantId,
        health: 27
      })
      expect(captured.accepted).toBe(true)
      const setStats = vi.spyOn(attacker, 'setHealthAndArmor')
      const timelines: gsap.core.Timeline[] = []
      const timeline = internal.animationScope.timeline.bind(internal.animationScope)
      vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
        const result = timeline(vars)
        timelines.push(result)
        return result
      })
      let completed = false
      const job = internal.enqueuePresentation(
        internal.session.getState(),
        async () => {
          await internal.combat.presentCombatStarted({
            type: 'combat-started',
            combatId: 'baseline-combat',
            attacker: beforeAttacker,
            defender: beforeDefender
          })
          expect(attacker.parent).toBe(internal.combat.layer)
          expect(attacker.zIndex).toBe(100)
          expect(attacker.getChildByLabel('hero.immune')!.visible).toBe(true)
          // An intervening HUD refresh uses the final state, where Longbow expired.
          attacker.setImmune(false)
          expect(attacker.getChildByLabel('hero.immune')!.visible).toBe(true)
          expect(defender.parent).toBe(origin.parent)
          await internal.combat.presentCombatResolved({
            type: 'character-combat-resolved',
            combatId: 'baseline-combat',
            weapon: null,
            attacker: {
              ...beforeAttacker,
              damageDealt: 3,
              attemptedDamage: 2,
              healthAfter: 28,
              armorAfter: 0,
              destroyed: false
            },
            defender: {
              ...beforeDefender,
              damageDealt: 2,
              attemptedDamage: 3,
              healthAfter: 27,
              armorAfter: 0,
              destroyed: false
            }
          })
          expect(attacker.getChildByLabel('hero.immune')!.visible).toBe(
            persistentImmune
          )
          completed = true
        }
      )
      // A newer authoritative command must not replace the running job's snapshot.
      const newer = internal.session.dispatch({
        type: 'dev-set-hero',
        participantId: first.participantId,
        health: 15
      })
      expect(newer.accepted).toBe(true)
      for (let pass = 0; pass < 30 && !completed; pass++) {
        await Promise.resolve()
        for (const animation of timelines) animation.progress(1)
      }
      expect(completed).toBe(true)
      await job
      expect(setStats).toHaveBeenLastCalledWith(27, 0, 30)
      expect(attacker.parent).toBe(origin.parent)
      expect(attacker.parent!.getChildIndex(attacker)).toBe(origin.index)
      expect({ x: attacker.x, y: attacker.y, zIndex: attacker.zIndex }).toEqual({
        x: origin.x,
        y: origin.y,
        zIndex: origin.zIndex
      })
      expect(internal.combat.layer.children).not.toContain(attacker)
      const exiting = internal.combat.presentCombatStarted({
        type: 'combat-started',
        combatId: 'exit-combat',
        attacker: beforeAttacker,
        defender: beforeDefender
      })
      expect(attacker.parent).toBe(internal.combat.layer)
      const timelinesAtExit = timelines.length
      value.dispose()
      await exiting
      expect(timelines).toHaveLength(timelinesAtExit)
      expect(attacker.destroyed).toBe(true)
      expect(defender.destroyed).toBe(true)
    }
  )

  it('updates a hero immediately for a set-health effect event', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      createHeroes(state: OpeningMatchState): void
      heroViews: Map<PlayerId, HeroView>
      wait(duration: number): Promise<void>
      enqueuePresentation(
        state: OpeningMatchState,
        present: () => Promise<void>
      ): Promise<void>
      presentEffectResolved(
        event: Extract<OpeningMatchEvent, { type: 'effect-resolved' }>
      ): Promise<void>
    }
    for (const player of internal.session.getState().players) {
      const result = internal.session.dispatch({
        type: 'confirm-mulligan',
        participantId: player.participantId,
        replaceInstanceIds: []
      })
      expect(result.accepted).toBe(true)
    }
    const ownerId = internal.session.localParticipantId
    const changed = internal.session.dispatch({
      type: 'dev-set-hero',
      participantId: ownerId,
      health: 10
    })
    expect(changed.accepted).toBe(true)
    if (!changed.accepted) return

    internal.createHeroes(changed.state)
    const hero = internal.heroViews.get(ownerId)!
    const setStats = vi.spyOn(hero, 'setStats')
    vi.spyOn(internal, 'wait').mockResolvedValue()
    const event: Extract<OpeningMatchEvent, { type: 'effect-resolved' }> = {
      type: 'effect-resolved',
      revision: changed.state.revision,
      sourceInstanceId: 'alexstrasza-instance',
      sourceCardId: asCardId('classic_alexstrasza'),
      controllerId: ownerId,
      action: 'set-health',
      actionPath: 'play-card.battlecry[0]',
      data: {
        target: `${ownerId}:hero`,
        health: 15,
        healthBefore: 10,
        healthAfter: 15,
        maximumHealthAfter: 30
      }
    }

    await internal.enqueuePresentation(changed.state, () =>
      internal.presentEffectResolved(event)
    )

    expect(setStats).toHaveBeenCalledWith(0, 15, 0, 30)
  })

  it('removes Divine Shield from a surviving minion on a character damage summary', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      activePresentationState: OpeningMatchState | null
      insertRemoteMinionView(position: number, view: MinionView): void
      presentCharacterStateChange(
        event: Extract<OpeningMatchEvent, { type: 'character-damaged' }>
      ): void
    }
    const session = internal.session
    for (const player of session.getState().players) {
      const result = session.dispatch({
        type: 'confirm-mulligan',
        participantId: player.participantId,
        replaceInstanceIds: []
      })
      expect(result.accepted).toBe(true)
    }

    const summoned = session.dispatch({
      type: 'dev-summon-minion',
      participantId: session.remoteParticipantId,
      cardId: asCardId('classic_argent_squire')
    })
    expect(summoned.accepted).toBe(true)
    if (!summoned.accepted) return
    const before = summoned.state.players.find(
      (player) => player.participantId === session.remoteParticipantId
    )!.board[0]!
    const view = await MinionView.create(
      {
        label: `damage-summary.${before.instanceId}`,
        attack: before.attack,
        health: before.health,
        maxHealth: before.maxHealth,
        legendary: false,
        taunt: false,
        enraged: false,
        divineShield: true,
        frozen: false,
        stealth: false,
        deathrattle: false,
        poisonous: false,
        aura: false,
        trigger: false,
        inspire: false,
        windfury: false,
        spellDamage: false,
        lifesteal: false,
        elusive: false,
        immune: false
      },
      new Proxy({} as MinionViewTextures, { get: () => Texture.WHITE }),
      Texture.WHITE
    )
    view.instanceId = before.instanceId
    view.ownerId = session.remoteParticipantId
    view.cardId = before.cardId
    internal.insertRemoteMinionView(0, view)
    const shield = view.getChildByLabel('minion.divine-shield') as Sprite
    expect(shield.visible).toBe(true)

    expect(
      session.dispatch({
        type: 'dev-set-mana',
        participantId: session.localParticipantId,
        available: 2,
        maximum: 2
      }).accepted
    ).toBe(true)
    const result = session.dispatch({
      type: 'use-hero-power',
      participantId: session.localParticipantId,
      target: {
        kind: 'minion',
        participantId: session.remoteParticipantId,
        instanceId: before.instanceId
      }
    })
    expect(result.accepted).toBe(true)
    if (!result.accepted) return
    const damaged = result.events.find(
      (event): event is Extract<OpeningMatchEvent, { type: 'character-damaged' }> =>
        event.type === 'character-damaged' &&
        event.character.kind === 'minion' &&
        event.character.instanceId === before.instanceId
    )
    expect(damaged).toBeDefined()
    if (!damaged) return

    internal.activePresentationState = result.state
    internal.presentCharacterStateChange(damaged)
    expect(shield.visible).toBe(false)
  })

  it('does not route deck-originated discards through the hand animation', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      presentEffectResolved(
        event: Extract<OpeningMatchEvent, { type: 'effect-resolved' }>
      ): Promise<void>
      presentHandDiscard(
        event: Extract<OpeningMatchEvent, { type: 'effect-resolved' }>
      ): Promise<void>
    }
    const handDiscard = vi.spyOn(internal, 'presentHandDiscard').mockResolvedValue()
    const event: Extract<OpeningMatchEvent, { type: 'effect-resolved' }> = {
      type: 'effect-resolved',
      revision: 1,
      sourceInstanceId: 'fel-reaver-instance',
      sourceCardId: asCardId('goblins_vs_gnomes_fel_reaver'),
      controllerId: internal.session.remoteParticipantId,
      action: 'discard',
      actionPath: 'trigger.on-card-played[0].discard[0]',
      data: {
        target: `${internal.session.remoteParticipantId}:deck:1`,
        cardId: null,
        fromZone: 'deck',
        participantId: internal.session.remoteParticipantId
      }
    }

    await internal.presentEffectResolved(event)

    expect(handDiscard).not.toHaveBeenCalled()
  })

  it('keeps hand hover blocked by reflow and targeting and clears listeners on exit', () => {
    const value = board()
    const internal = value as unknown as {
      hand: GameHandView
      heroPowerTargeting: boolean
    }
    const hand = internal.hand
    const slot = mulliganSlot('hover-card')
    const rest = layoutHand(1)[0]!
    slot.position.set(rest.x, rest.y)
    hand.layer.addChild(slot)
    hand.append({
      card: { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') },
      slot,
      restTransform: rest,
      displaced: false
    })
    hand.activate()
    hand.activate()
    const deferPreparation = vi.spyOn(hand.drag, 'deferPreparation')
    expect(hand.layer.listenerCount('pointermove')).toBe(1)
    expect(hand.layer.listenerCount('globalpointermove')).toBe(1)
    const move = (offsetX = 0) =>
      hand.layer.emit('pointermove', {
        getLocalPosition: () => ({ x: rest.x + offsetX, y: rest.y - 40 })
      } as unknown as FederatedPointerEvent)
    hand.setReflowing(true)
    move()
    expect(hand.hoveredSlot).toBeNull()
    hand.setReflowing(false)
    internal.heroPowerTargeting = true
    move()
    expect(hand.hoveredSlot).toBeNull()
    internal.heroPowerTargeting = false
    hand.refreshHover()
    expect(hand.hoveredSlot).toBe(slot)
    expect(slot.zIndex).toBe(1000)
    move(1)
    expect(hand.hoveredSlot).toBe(slot)
    expect(deferPreparation).toHaveBeenCalledTimes(1)
    hand.setReflowing(true)
    hand.resetHover()
    hand.refreshHover()
    expect(hand.hoveredSlot).toBeNull()
    hand.setReflowing(false)
    hand.refreshHover()
    expect(hand.hoveredSlot).toBe(slot)
    hand.layer.emit('pointerleave', {} as FederatedPointerEvent)
    hand.setReflowing(true)
    hand.setReflowing(false)
    hand.refreshHover()
    expect(hand.hoveredSlot).toBeNull()
    value.dispose()
    expect(hand.layer.listenerCount('pointermove')).toBe(0)
    expect(hand.layer.listenerCount('globalpointermove')).toBe(0)
    expect(slot.destroyed).toBe(true)
  })

  it('snaps desktop focus poses and interrupts movement without displacing neighbors', () => {
    const value = board()
    const { hand, animationScope } = value as unknown as {
      hand: GameHandView
      animationScope: AnimationScope
    }
    const rests = layoutHand(4)
    const slots = rests.map((rest, index) => {
      const slot = mulliganSlot(`focus-${index}`)
      slot.position.set(rest.x, rest.y)
      slot.rotation = rest.rotation
      slot.scale.set(rest.scale)
      hand.layer.addChild(slot)
      hand.append({
        card: { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') },
        slot,
        restTransform: rest,
        displaced: false
      })
      return slot
    })
    const create = animationScope.to.bind(animationScope)
    const tweens: gsap.core.Tween[] = []
    vi.spyOn(animationScope, 'to').mockImplementation((target, vars) => {
      const tween = create(target, vars).pause()
      tweens.push(tween)
      return tween
    })
    // Simulate a card midway through reflow: focus must not snap its X.
    const first = slots[0]!
    first.x -= 25
    hand.hoverForBenchmark(first)
    hand.applyHoverDelta()
    expect(first.x).toBeCloseTo(rests[0]!.x - 25)
    expect(first.y).toBeCloseTo(1020 + 0.1 * DEFAULT_HAND_LAYOUT.verticalUnitsToPixels)
    expect(first.rotation).toBe(0)
    expect(first.scale.x).toBeCloseTo(DEFAULT_HAND_LAYOUT.hoverScale)
    expect(first.zIndex).toBe(ACTIVE_HAND_CARD_DEPTH)
    const entryMove = tweens.find((tween) => tween.vars.y !== undefined)!
    expect(entryMove.duration()).toBe(0.5)
    expect(entryMove.vars.ease).toBe(handEaseOutExpo)
    expect(tweens).toHaveLength(1)
    entryMove.progress(0.5)
    expect(first.x).toBeCloseTo(rests[0]!.x - 25 * 2 ** -5, 5)
    const interruptedX = first.x
    hand.hoverForBenchmark(slots[3]!)
    hand.applyHoverDelta()
    expect(gsap.getTweensOf(first)).not.toContain(entryMove)
    expect(first.x).toBe(interruptedX)
    expect(first.y).toBeCloseTo(
      rests[0]!.y - 0.5 * DEFAULT_HAND_LAYOUT.verticalUnitsToPixels
    )
    expect(first.scale.x).toBe(rests[0]!.scale)
    expect(first.rotation).toBeCloseTo(rests[0]!.rotation, 6)
    for (const index of [1, 2]) {
      expect(slots[index]!.x).toBe(rests[index]!.x)
      expect(slots[index]!.y).toBe(rests[index]!.y)
      expect(gsap.getTweensOf(slots[index]!)).toHaveLength(0)
    }
    for (const slot of [first, slots[3]!]) {
      for (const tween of gsap.getTweensOf([slot, slot.scale])) tween.progress(1)
    }
    expect(first.x).toBeCloseTo(rests[0]!.x)
    expect(first.y).toBeCloseTo(rests[0]!.y)
    expect(slots[3]!.y).toBe(1020)
  })

  it('matches the extracted hand ease and lands exactly on its target', () => {
    for (const progress of [0, 0.1, 0.25, 0.5, 0.9]) {
      expect(handEaseOutExpo(progress)).toBeCloseTo(1 - 2 ** (-10 * progress), 12)
    }
    expect(handEaseOutExpo(1)).toBe(1)
  })

  it('releases interrupted scoped tweens while preserving paused and delayed work', () => {
    const scope = new AnimationScope()
    const tracked = (
      scope as unknown as { tracked: Set<{ animation: gsap.core.Animation }> }
    ).tracked
    const target = { x: 0 }
    const paused = scope.to({ x: 0 }, { x: 1, duration: 1, paused: true })
    const delayed = scope.to({ x: 0 }, { x: 1, duration: 1, delay: 100 })
    try {
      for (let index = 0; index < 100; index++) {
        const tween = scope.to(target, { x: index + 1, duration: 0.5 }).pause()
        tween.progress(0.2)
        gsap.killTweensOf(target)
      }
      scope.pause()
      expect([...tracked].map((item) => item.animation)).toEqual([paused, delayed])
      scope.resume()
      expect(paused.paused()).toBe(false)
      expect(delayed.paused()).toBe(false)

      const partialTarget = { x: 0, y: 0 }
      const partial = scope.to(partialTarget, { x: 1, y: 1, duration: 1 }).pause()
      partial.progress(0.2)
      gsap.killTweensOf(partialTarget, 'x')
      scope.pause()
      expect([...tracked].map((item) => item.animation)).toContain(partial)
      partial.progress(1)
      expect(partialTarget.x).toBeLessThan(1)
      expect(partialTarget.y).toBe(1)
    } finally {
      scope.kill()
    }
  })

  it('refreshes the current pointer after a lock without hovering through an overlay', () => {
    const value = board()
    const internal = value as unknown as {
      hand: GameHandView
      heroPowerTargeting: boolean
    }
    const { hand } = internal
    const slot = mulliganSlot('stationary')
    const rest = layoutHand(1)[0]!
    hand.layer.addChild(slot)
    hand.append({
      card: { instanceId: 'stationary', cardId: asCardId('classic_wisp') },
      slot,
      restTransform: rest,
      displaced: false
    })
    hand.activate()
    const overlay = new Container()
    const hitTest = vi.fn<() => Container | null>(() => overlay)
    const pointer = { global: hand.layer.toGlobal({ x: rest.x, y: 1060 }) }
    const renderer = (hand as unknown as { renderer: { events: unknown } }).renderer
    renderer.events = { pointer, rootBoundary: { hitTest } }
    internal.heroPowerTargeting = true
    hand.refreshHover()
    internal.heroPowerTargeting = false
    hand.refreshHover()
    expect(hand.hoveredSlot).toBeNull()
    hitTest.mockReturnValue(slot)
    hand.refreshHover()
    expect(hand.hoveredSlot).toBe(slot)
    // Discard disables event delivery; use the renderer's latest position on unlock.
    hand.layer.eventMode = 'none'
    hand.resetHover()
    hand.refreshHover()
    pointer.global.set(50, 50)
    hitTest.mockReturnValue(null)
    hand.layer.eventMode = 'static'
    hand.refreshHover()
    expect(hand.hoveredSlot).toBeNull()
    overlay.destroy()
  })

  it('restores stationary hover when a held card finishes returning', () => {
    const value = board()
    const { hand } = value as unknown as { hand: GameHandView }
    const slot = mulliganSlot('returning')
    const rest = layoutHand(1)[0]!
    hand.layer.addChild(slot)
    hand.append({
      card: { instanceId: 'returning', cardId: asCardId('classic_wisp') },
      slot,
      restTransform: rest,
      displaced: false
    })
    hand.activate()
    const index = vi.spyOn(hand.drag, 'index', 'get').mockReturnValue(0)
    hand.layer.emit('pointermove', {
      getLocalPosition: () => ({ x: rest.x, y: rest.y - 40 })
    } as unknown as FederatedPointerEvent)
    hand.refreshHover()
    expect(hand.hoveredSlot).toBeNull()
    index.mockReturnValue(null)
    hand.refreshHover()
    expect(hand.hoveredSlot).toBe(slot)
  })

  it.each(['Minion', 'Spell', 'Weapon', 'Hero'] as const)(
    'allows remaining-card hover during %s play and follow-up effects',
    async (kind) => {
      const value = board()
      type Result = Extract<
        ReturnType<GameBoardSession['dispatch']>,
        { accepted: true }
      >
      const internal = value as unknown as {
        session: GameBoardSession
        hand: GameHandView
        wait(duration: number): Promise<void>
        presentAcceptedMinionPlay(entry: HandEntry, result: Result): Promise<void>
        presentAcceptedWeaponPlay(entry: HandEntry, result: Result): Promise<void>
        presentAcceptedHeroPlay(entry: HandEntry, result: Result): Promise<void>
        presentAcceptedSpellPlay(
          entry: HandEntry,
          result: Result,
          pose: unknown
        ): Promise<void>
        presentMinionPlayed(): Promise<void>
        presentWeaponEquipped(): Promise<void>
        presentResolutionEvents(): Promise<void>
        cardPlayAnimation: {
          present(): Promise<void>
          presentChoice(): Promise<void>
        }
      }
      const { hand } = internal
      const entries = ['played', 'first', 'second'].map((id, index) => {
        const slot = mulliganSlot(id)
        const rest = layoutHand(3)[index]!
        slot.position.set(rest.x, rest.y)
        slot.scale.set(rest.scale)
        hand.layer.addChild(slot)
        const entry = {
          card: { instanceId: id, cardId: asCardId('classic_wisp') },
          slot,
          restTransform: rest,
          displaced: false
        }
        hand.append(entry)
        return entry
      })
      hand.activate()
      hand.setReflowing(true)
      let finishAnimation!: () => void
      const animation = new Promise<void>((resolve) => {
        finishAnimation = resolve
      })
      let finishEffects!: () => void
      const effects = new Promise<void>((resolve) => {
        finishEffects = resolve
      })
      vi.spyOn(internal, 'wait').mockReturnValue(animation)
      vi.spyOn(internal, 'presentMinionPlayed').mockReturnValue(animation)
      vi.spyOn(internal, 'presentWeaponEquipped').mockReturnValue(animation)
      vi.spyOn(internal.cardPlayAnimation, 'present').mockReturnValue(animation)
      vi.spyOn(internal.cardPlayAnimation, 'presentChoice').mockReturnValue(animation)
      const resolution = vi
        .spyOn(internal, 'presentResolutionEvents')
        .mockReturnValue(effects)
      const events = (
        kind === 'Minion'
          ? [{ type: 'minion-played' }]
          : kind === 'Weapon'
            ? [
                {
                  type: 'weapon-equipped',
                  participantId: internal.session.localParticipantId,
                  weapon: { instanceId: entries[0].card.instanceId }
                }
              ]
            : []
      ) as OpeningMatchEvent[]
      const result = {
        accepted: true as const,
        state: internal.session.getState(),
        events
      }
      const play =
        kind === 'Spell'
          ? internal.presentAcceptedSpellPlay(entries[0], result, {})
          : internal[`presentAccepted${kind}Play`](entries[0], result)
      const move = (index: number) => {
        const rest = hand.entries[index].restTransform!
        hand.layer.emit('pointermove', {
          getLocalPosition: () => ({ x: rest.x, y: rest.y - 40 })
        } as unknown as FederatedPointerEvent)
      }
      expect(hand.isReflowing).toBe(false)
      expect(hand.entries).not.toContain(entries[0])
      move(0)
      expect(hand.hoveredSlot).toBe(entries[1].slot)
      move(1)
      expect(hand.hoveredSlot).toBe(entries[2].slot)
      expect(resolution).not.toHaveBeenCalled()
      finishAnimation()
      for (let pass = 0; pass < 12; pass++) await Promise.resolve()
      expect(resolution).toHaveBeenCalledOnce()
      if (kind === 'Weapon') {
        expect(internal.presentWeaponEquipped).toHaveBeenCalledExactlyOnceWith(
          events[0],
          false,
          entries[0].slot
        )
        expect(resolution).toHaveBeenCalledWith(events, events[0])
      }
      move(0)
      expect(hand.hoveredSlot).toBe(entries[1].slot)
      finishEffects()
      await play
    }
  )

  it('keeps local hover available throughout an opponent discard', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      hand: GameHandView
      remoteBacks: Sprite[]
      remoteBackCount: number
      animationScope: AnimationScope
      presentHandDiscards(events: OpeningMatchEvent[]): Promise<void>
    }
    const { hand } = internal
    const slot = mulliganSlot('survivor')
    const rest = layoutHand(1)[0]!
    hand.layer.addChild(slot)
    hand.append({
      card: { instanceId: 'survivor', cardId: asCardId('classic_wisp') },
      slot,
      restTransform: rest,
      displaced: false
    })
    hand.activate()
    internal.remoteBacks.push(new Sprite(Texture.WHITE))
    internal.remoteBackCount = 1
    const timelines: gsap.core.Timeline[] = []
    const timeline = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const result = timeline(vars)
      timelines.push(result)
      return result
    })
    const play = internal.presentHandDiscards([
      {
        type: 'effect-resolved',
        action: 'discard',
        revision: 1,
        sourceInstanceId: 'remote-source',
        sourceCardId: asCardId('classic_soulfire'),
        controllerId: internal.session.remoteParticipantId,
        actionPath: 'play-card.discard',
        data: {
          fromZone: 'hand',
          target: 'remote-card',
          participantId: internal.session.remoteParticipantId
        }
      }
    ])
    expect(hand.layer.eventMode).toBe('static')
    expect(hand.isReflowing).toBe(false)
    hand.layer.emit('pointermove', {
      getLocalPosition: () => ({ x: rest.x, y: rest.y - 40 })
    } as unknown as FederatedPointerEvent)
    expect(hand.hoveredSlot).toBe(slot)
    // A lock acquired during this unrelated animation must also survive its completion.
    hand.setReflowing(true)
    for (const item of timelines) item.progress(1)
    await play
    expect(hand.isReflowing).toBe(true)
    expect(hand.hoveredSlot).toBe(slot)
  })

  it.each(['draw', 'generated', 'discover'] as const)(
    'keeps hover responsive while a %s card arrives',
    async (source) => {
      const value = board()
      const internal = value as unknown as {
        hand: GameHandView
        cardSelectionOverlay: CardSelectionOverlay
        createSlot(card: OpeningCard): Promise<GameCardSlot>
        prepareSlotAtDeck(): void
        prepareSlotAtGeneratedOrigin(): void
        addLocalCard(card: OpeningCard): Promise<void>
        spawnLocalCard(
          card: OpeningCard,
          origin: { x: number; y: number }
        ): Promise<void>
      }
      const hand = internal.hand
      const existing = ['first', 'second'].map((id, index) => {
        const slot = mulliganSlot(id)
        const rest = layoutHand(2)[index]!
        slot.position.set(rest.x, rest.y)
        slot.scale.set(rest.scale)
        hand.layer.addChild(slot)
        hand.append({
          card: { instanceId: id, cardId: asCardId('classic_wisp') },
          slot,
          restTransform: rest,
          displaced: false
        })
        return slot
      })
      hand.activate()
      const move = (index: number) => {
        const rest = hand.entries[index]!.restTransform!
        hand.layer.emit('pointermove', {
          getLocalPosition: () => ({ x: rest.x, y: rest.y - 40 })
        } as unknown as FederatedPointerEvent)
      }
      move(0)
      const enlargedScale = existing[0]!.scale.x
      const incoming = mulliganSlot('incoming')
      const card = { instanceId: 'incoming', cardId: asCardId('classic_wisp') }
      vi.spyOn(internal, 'createSlot').mockResolvedValue(incoming)
      vi.spyOn(internal, 'prepareSlotAtDeck').mockImplementation(() => {})
      vi.spyOn(internal, 'prepareSlotAtGeneratedOrigin').mockImplementation(() => {})
      vi.spyOn(hand, 'configureSlot').mockImplementation(() => {})
      if (source === 'discover') {
        vi.spyOn(internal.cardSelectionOverlay, 'takeSelected').mockReturnValue({
          card,
          slot: incoming,
          globalPosition: { x: 0, y: 0 }
        })
      }
      let land!: () => void
      const travel = new Promise<void>((resolve) => {
        land = resolve
      })
      vi.spyOn(hand, 'animateSlotToHand').mockReturnValue(travel)
      let finished = false
      const arrival = (
        source === 'generated'
          ? internal.spawnLocalCard(card, { x: 0, y: 0 })
          : internal.addLocalCard(card)
      ).then(() => {
        finished = true
      })
      await Promise.resolve()
      expect(hand.isReflowing).toBe(false)
      expect(hand.hoveredSlot).toBe(existing[0])
      for (const tween of gsap.getTweensOf([existing[0], existing[0]!.scale]))
        tween.progress(1)
      expect(existing[0]!.scale.x).toBeCloseTo(enlargedScale, 6)
      move(1)
      expect(hand.hoveredSlot).toBe(existing[1])
      for (const tween of gsap.getTweensOf([existing[1], existing[1]!.scale]))
        tween.progress(1)
      expect(existing[1]!.scale.x).toBeCloseTo(enlargedScale, 6)
      hand.layer.emit('pointerleave', {} as FederatedPointerEvent)
      expect(hand.hoveredSlot).toBeNull()
      move(2)
      expect(hand.hoveredSlot).toBeNull()
      expect(finished).toBe(false)
      // Finishing a draw must not release an unrelated interaction barrier.
      hand.setReflowing(true)
      land()
      await arrival
      expect(hand.isReflowing).toBe(true)
      move(2)
      expect(hand.hoveredSlot).toBeNull()
      hand.setReflowing(false)
      move(2)
      expect(hand.hoveredSlot).toBe(incoming)
    }
  )

  it.each(['cast', 'scene-exit'] as const)(
    'preserves a queued spell tilt through hand reflow and releases it on %s',
    async (cleanup) => {
      const value = board()
      const { hand } = value as unknown as { hand: GameHandView }
      const card = Object.assign(new Container(), {
        plan: { width: 620, template: 'spell' },
        renderedHeight: 900,
        createAppearanceSnapshot: vi.fn(() =>
          RenderTexture.create({ width: 620, height: 900 })
        ),
        flushAppearanceSnapshot: vi.fn()
      })
      card.addChild(new Sprite(Texture.WHITE))
      const slot = Object.assign(mulliganSlot('queued-spell'), {
        card,
        playableOutlineTexture: Texture.WHITE,
        suppressPlayableOutline: vi.fn(),
        isPlayableOutlineEnabled: () => true,
        getPlayableOutlinePalette: () => 'blue',
        getPlayableOutlineTuning: () => undefined,
        getPlayableOutlinePreset: () => 'card'
      })
      slot.addChild(card)
      const rest = layoutHand(1)[0]!
      slot.position.set(rest.x, rest.y)
      hand.layer.addChild(slot)
      hand.append({
        card: { instanceId: slot.instanceId, cardId: asCardId('basic_flamestrike') },
        slot,
        restTransform: rest,
        displaced: true
      })
      hand.drag.begin(0, { x: rest.x, y: rest.y }, 1)
      hand.drag.update(16)
      hand.drag.moveForBenchmark({ x: rest.x + 180, y: rest.y - 120 })
      hand.drag.update(16)
      const corners = hand.drag.capturePerspective()
      expect(corners?.topLeft).not.toEqual({ x: 0, y: 0 })
      const meshes = slot.children.filter((child) => child instanceof PerspectiveMesh)
      const pose = {
        x: slot.x,
        y: slot.y,
        rotation: slot.rotation,
        scale: slot.scale.x
      }
      expect(hand.drag.acceptSpellCard()).toEqual(corners)
      expect(hand.drag.index).toBeNull()
      expect(hand.drag.isAwaitingPresentation(slot)).toBe(true)
      hand.drag.update(16)
      await hand.applyLayout({ positionDuration: 0, scaleDuration: 0 })
      expect(card.visible).toBe(false)
      expect(slot.children.filter((child) => child instanceof PerspectiveMesh)).toEqual(
        meshes
      )
      expect({
        x: slot.x,
        y: slot.y,
        rotation: slot.rotation,
        scale: slot.scale.x
      }).toEqual(pose)
      if (cleanup === 'cast') {
        hand.removeAt(0)
        expect(hand.drag.isAwaitingPresentation(slot)).toBe(false)
        expect(meshes.every((mesh) => mesh.destroyed)).toBe(true)
        slot.destroy({ children: true })
      }
      value.dispose()
      expect(meshes.every((mesh) => mesh.destroyed)).toBe(true)
      expect(card.createAppearanceSnapshot.mock.results[0]!.value.destroyed).toBe(true)
    }
  )

  it('reuses held card resources on return and releases them on exit', async () => {
    const value = board()
    const internal = value as unknown as {
      hand: GameHandView
      updateLocalBoardPreview(point: { x: number; y: number }): void
    }
    const card = Object.assign(new Container(), {
      plan: { width: 620, template: 'minion' },
      renderedHeight: 900,
      createAppearanceSnapshot: vi.fn(() =>
        RenderTexture.create({ width: 620, height: 900 })
      ),
      flushAppearanceSnapshot: vi.fn()
    })
    card.addChild(new Sprite(Texture.WHITE))
    const slot = Object.assign(mulliganSlot('held-card'), {
      card,
      playableOutlineTexture: Texture.WHITE,
      suppressPlayableOutline: vi.fn(),
      isPlayableOutlineEnabled: () => true,
      getPlayableOutlinePalette: () => 'blue',
      getPlayableOutlineTuning: () => undefined,
      getPlayableOutlinePreset: () => 'card'
    })
    slot.addChild(card)
    const rest = layoutHand(1)[0]!
    slot.position.set(rest.x, rest.y)
    internal.hand.layer.addChild(slot)
    internal.hand.append({
      card: { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') },
      slot,
      restTransform: rest,
      displaced: true
    })
    internal.hand.drag.activate()
    const preview = vi
      .spyOn(internal, 'updateLocalBoardPreview')
      .mockImplementation(() => undefined)
    internal.hand.drag.begin(0, { x: rest.x, y: rest.y }, 1)
    expect(card.createAppearanceSnapshot).not.toHaveBeenCalled()
    expect(card.visible).toBe(true)
    internal.hand.drag.update(16)
    preview.mockClear()
    expect(card.visible).toBe(false)
    expect(slot.children).toHaveLength(3)
    const firstSnapshot = card.createAppearanceSnapshot.mock.results[0]!.value
    const firstMeshes = slot.children.filter(
      (child): child is PerspectiveMesh => child instanceof PerspectiveMesh
    )
    const destroyGeometry = firstMeshes.map((mesh) =>
      vi.spyOn(mesh.geometry, 'destroy')
    )
    expect(internal.hand.layer.listenerCount('globalpointermove')).toBe(1)
    internal.hand.layer.emit('globalpointermove', {
      pointerId: 1,
      getLocalPosition: () => ({ x: rest.x + 11, y: rest.y })
    } as unknown as FederatedPointerEvent)
    expect(internal.hand.drag.movedBeyondThreshold).toBe(true)
    expect(internal.hand.drag.pointer).toEqual({ x: rest.x + 11, y: rest.y })
    for (const x of [rest.x + 30, rest.x])
      internal.hand.layer.emit('globalpointermove', {
        pointerId: 1,
        getLocalPosition: () => ({ x, y: rest.y })
      } as unknown as FederatedPointerEvent)
    expect(internal.hand.drag.movedBeyondThreshold).toBe(true)
    expect(preview).not.toHaveBeenCalled()
    internal.hand.drag.update(16)
    expect(preview).toHaveBeenCalledExactlyOnceWith({ x: rest.x, y: rest.y })
    internal.hand.drag.flushPointer({ x: rest.x + 50, y: rest.y - 40 }, 1)
    expect(preview).toHaveBeenLastCalledWith({ x: rest.x + 50, y: rest.y - 40 })
    internal.hand.drag.end()
    gsap.getTweensOf(slot)[0]!.parent!.progress(1)
    await Promise.resolve()
    expect(internal.hand.drag.index).toBeNull()
    expect(firstSnapshot.destroyed).toBe(false)
    expect(card.visible).toBe(true)
    expect(slot.children).toEqual([card])
    expect(slot.suppressPlayableOutline).toHaveBeenLastCalledWith(false)
    internal.hand.drag.begin(0, { x: rest.x, y: rest.y }, 2)
    internal.hand.drag.update(16)
    expect(card.createAppearanceSnapshot).toHaveBeenCalledOnce()
    expect(slot.children.filter((child) => child instanceof PerspectiveMesh)).toEqual(
      firstMeshes
    )
    const pickupTween = gsap
      .getTweensOf(slot)
      .find((tween) => tween.vars.rotation === 0)!
    expect(pickupTween).toBeDefined()
    internal.hand.drag.acceptCard(() => {
      expect(pickupTween.parent).toBeNull()
      expect(card.visible).toBe(false)
      expect(slot.children).toHaveLength(3)
    })
    expect(card.visible).toBe(true)
    expect(slot.children).toEqual([card])
    expect(internal.hand.drag.index).toBeNull()
    expect(internal.hand.drag.returning).toBe(true)
    expect(internal.hand.isReflowing).toBe(true)
    internal.hand.drag.presentationSettled()
    const entry = internal.hand.entries[0]!
    internal.hand.drag.begin(0, { x: rest.x, y: rest.y }, 3)
    internal.hand.drag.update(16)
    const targetPickup = gsap
      .getTweensOf(slot)
      .find((tween) => tween.vars.rotation === 0)!
    expect(targetPickup).toBeDefined()
    internal.hand.drag.releaseForTargeting(entry)
    expect(targetPickup.parent).toBeNull()
    expect(slot.children).toEqual([card])
    expect(slot.suppressPlayableOutline).toHaveBeenLastCalledWith(true)
    expect(internal.hand.drag.index).toBeNull()
    internal.hand.drag.begin(0, { x: rest.x, y: rest.y }, 4)
    internal.hand.drag.update(16)
    internal.hand.drag.hideForPendingPlay(entry)
    expect(slot.visible).toBe(false)
    expect(slot.children).toEqual([card])
    expect(internal.hand.drag.index).toBeNull()
    slot.visible = true
    internal.hand.drag.begin(0, { x: rest.x, y: rest.y }, 5)
    internal.hand.drag.update(16)
    value.dispose()
    for (const result of card.createAppearanceSnapshot.mock.results)
      expect(result.value.destroyed).toBe(true)
    for (const destroy of destroyGeometry)
      expect(destroy).toHaveBeenCalledExactlyOnceWith(true)
    expect(slot.destroyed).toBe(true)
  })

  it('gates mulligan selection until the deal finishes and restores it after rejection', async () => {
    const value = board()
    const internal = value as unknown as {
      createSlot(card: OpeningCard): Promise<GameCardSlot>
      createInitialLocalCards(cards: readonly OpeningCard[]): Promise<void>
      mulligan: GameMulliganView
      session: GameBoardSession
      confirmMulligan(): Promise<void>
      hand: GameHandView
    }
    const slot = mulliganSlot('missing-card')
    vi.spyOn(internal, 'createSlot').mockResolvedValue(slot)
    internal.mulligan.createLayer()
    internal.mulligan.createControls()
    const confirmButton = internal.mulligan.layer.children.find(
      (child) => child instanceof Button
    )!
    const dispatch = vi.spyOn(internal.session, 'dispatch')
    await internal.createInitialLocalCards([
      { instanceId: slot.instanceId, cardId: asCardId('classic_wisp') }
    ])
    const tap = (button = 0) =>
      slot.emit('pointertap', { button } as FederatedPointerEvent)
    tap()
    expect(slot.setSelected).not.toHaveBeenCalled()
    internal.mulligan.setInputEnabled(true)
    tap(2)
    expect(slot.setSelected).not.toHaveBeenCalled()
    tap()
    expect(slot.setSelected).toHaveBeenLastCalledWith(true)
    expect(slot.setPlayableOutlineEnabled).toHaveBeenLastCalledWith(false)
    await internal.confirmMulligan()
    expect(dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ replaceInstanceIds: ['missing-card'] })
    )
    expect(confirmButton.visible).toBe(true)
    expect(slot.setMulliganInteractionEnabled).toHaveBeenLastCalledWith(true)
    expect(slot.setSelected).toHaveBeenLastCalledWith(true)
    tap()
    expect(slot.setSelected).toHaveBeenLastCalledWith(false)
    expect(slot.setPlayableOutlineEnabled).toHaveBeenLastCalledWith(true)
    confirmButton.emit('pointerdown', { button: 0 } as FederatedPointerEvent)
    expect(gsap.getTweensOf(confirmButton.content.scale).length).toBeGreaterThan(0)
    value.dispose()
    expect(gsap.getTweensOf(confirmButton.content.scale)).toHaveLength(0)
    expect(slot.destroyed).toBe(true)
    expect(slot.disposePlayableOutline).toHaveBeenCalledOnce()
  })

  it.each([3, 4])(
    'keeps %i opening cards in hand order when artwork finishes in reverse',
    async (count) => {
      const value = board()
      const internal = value as unknown as {
        mulligan: GameMulliganView
        createSlot(card: OpeningCard): Promise<GameCardSlot>
        createInitialLocalCards(cards: readonly OpeningCard[]): Promise<void>
        prepareSlotAtDeck(): void
        animateDeckDeparture(
          slot: GameCardSlot,
          delay: number,
          profile: string
        ): Promise<void>
        drawOrigins: WeakMap<Container, Sprite>
        hand: GameHandView
      }
      const slots = Array.from({ length: count }, (_, index) =>
        mulliganSlot(`opening-${index}`)
      )
      const cards = slots.map((slot) => ({
        instanceId: slot.instanceId,
        cardId: asCardId('classic_wisp')
      }))
      const releases: Array<(slot: GameCardSlot) => void> = []
      vi.spyOn(internal, 'createSlot').mockImplementation(
        () => new Promise((resolve) => releases.push(resolve))
      )
      const creating = internal.createInitialLocalCards(cards)
      for (let index = count - 1; index >= 0; index--) {
        releases[index]!(slots[index]!)
        await Promise.resolve()
      }
      await creating
      for (const slot of slots) {
        expect(slot.card.createAppearanceSnapshot).toHaveBeenCalledOnce()
        expect(
          vi.mocked(slot.card.createAppearanceSnapshot).mock.results[0]!.value.destroyed
        ).toBe(true)
        expect(slot.alpha).toBe(0)
      }
      expect(internal.hand.entries.map((entry) => entry.slot)).toEqual(slots)
      expect(internal.mulligan.initialCardCount).toBe(count)
      vi.spyOn(internal, 'prepareSlotAtDeck').mockImplementation(() => undefined)
      const depart = vi.spyOn(internal, 'animateDeckDeparture').mockResolvedValue()
      const deck = new Sprite(Texture.WHITE)
      for (const slot of slots) internal.drawOrigins.set(slot, deck)
      await internal.mulligan.dealInitialCards(0, Math.min(3, count))
      if (count === 4)
        await internal.mulligan.dealInitialCards(
          3,
          4,
          OPENING_TIMING.playerTwoFourthCard
        )
      expect(depart.mock.calls.map(([slot]) => slot)).toEqual(slots)
      expect(depart.mock.calls.map(([, delay]) => delay)).toEqual(
        count === 4 ? [0, 0.5, 1, 0] : [0, 0.5, 1]
      )
      const layout = GAME_BOARD_LAYOUT.mulligan.cards
      expect(slots.map((slot) => slot.x)).toEqual(
        slots.map(
          (_, index) =>
            layout.centerX +
            (index - (count - 1) / 2) * (count === 3 ? layout.threeCardGap : layout.gap)
        )
      )
      for (const slot of slots) {
        expect(slot.parent).toBe(internal.mulligan.layer)
        expect(slot.y).toBe(layout.baselineY)
        expect(slot.scale.x).toBe(layout.scale)
      }
      deck.destroy()
    }
  )

  it('settles failed opening-card loads before releasing late successful slots', async () => {
    const value = board()
    const internal = value as unknown as { mulligan: GameMulliganView }
    const late = mulliganSlot('late-opening')
    let release!: (slot: GameCardSlot) => void
    const cards = ['failed-opening', 'late-opening'].map((instanceId) => ({
      instanceId,
      cardId: asCardId('classic_wisp')
    }))
    let settled = false
    const job = internal.mulligan
      .createInitialCards(cards, (card) =>
        card.instanceId === 'failed-opening'
          ? Promise.reject(new Error('opening artwork unavailable'))
          : new Promise((resolve) => {
              release = resolve
            })
      )
      .finally(() => {
        settled = true
      })
    const rejected = expect(job).rejects.toThrow('opening artwork unavailable')
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(late.parent).toBeNull()
    release(late)
    await rejected
    expect(late.destroyed).toBe(true)
    expect(internal.mulligan.initialCardCount).toBe(0)
  })

  it('discards late opening cards when their mulligan layer is already destroyed', async () => {
    const value = board()
    const internal = value as unknown as { mulligan: GameMulliganView }
    const late = mulliganSlot('late-opening')
    let release!: (slot: GameCardSlot) => void
    const job = internal.mulligan.createInitialCards(
      [{ instanceId: late.instanceId, cardId: asCardId('classic_wisp') }],
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    internal.mulligan.layer.destroy({ children: true })
    release(late)
    await expect(job).resolves.toEqual([])
    expect(late.destroyed).toBe(true)
    expect(internal.mulligan.initialCardCount).toBe(0)
  })

  it('keeps mulligan animations in the board scope and ignores a departed card after disposal', async () => {
    const value = board()
    const internal = value as unknown as {
      mulligan: GameMulliganView
      drawOrigins: WeakMap<Container, Sprite>
      travelLayer: Container
      animateDeckDeparture(): Promise<void>
    }
    internal.mulligan.createLayer()
    internal.mulligan.createControls()
    const slot = mulliganSlot('replacement')
    internal.travelLayer.addChild(slot)
    const movement = internal.mulligan.animateSlot(slot, 0, 3, OPENING_TIMING.cardDeal)
    const timeline = gsap.getTweensOf(slot)[0]!.parent!
    value.pauseAnimations()
    expect(timeline.paused()).toBe(true)
    value.resumeAnimations()
    expect(timeline.paused()).toBe(false)
    timeline.progress(1)
    await movement
    expect(slot.parent).toBe(internal.mulligan.layer)
    internal.mulligan.enableSelection()
    expect(internal.mulligan.beginConfirmation([slot])).toEqual([])
    expect(internal.mulligan.beginConfirmation([slot])).toBeNull()
    internal.mulligan.showConfirmed(true)
    const waiting = internal.mulligan.layer.getChildByLabel(
      'game.mulligan.opponent-still-choosing'
    )!
    expect(waiting.visible).toBe(true)
    let release!: () => void
    vi.spyOn(internal, 'animateDeckDeparture').mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const deck = new Sprite(Texture.WHITE)
    internal.drawOrigins.set(slot, deck)
    const pending = internal.mulligan.animateSlot(slot, 0, 3, OPENING_TIMING.cardDeal)
    value.dispose()
    release()
    await pending
    expect(slot.destroyed).toBe(true)
    expect(waiting.destroyed).toBe(true)
    expect(internal.mulligan.layer.destroyed).toBe(true)
    deck.destroy()
  })

  it('keeps queued presentation snapshots separate from immediately accepted commands', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      enqueuePresentation(
        state: OpeningMatchState,
        present: () => Promise<void>
      ): Promise<void>
      presentationState(): OpeningMatchState
    }
    const firstState = internal.session.getState()
    let release!: () => void
    const order: number[] = []
    const first = internal.enqueuePresentation(firstState, async () => {
      order.push(internal.presentationState().revision)
      await new Promise<void>((resolve) => {
        release = resolve
      })
      expect(internal.presentationState()).toEqual(firstState)
    })
    await Promise.resolve()
    const result = internal.session.dispatch({
      type: 'dev-set-mana',
      participantId: internal.session.localParticipantId,
      available: 5,
      maximum: 5
    })
    expect(result.accepted).toBe(true)
    expect(internal.session.getState().revision).toBeGreaterThan(firstState.revision)
    const second = internal.enqueuePresentation(result.state, async () => {
      order.push(internal.presentationState().revision)
    })
    expect(order).toEqual([firstState.revision])
    release()
    await Promise.all([first, second])
    expect(order).toEqual([firstState.revision, result.state.revision])
    expect(internal.presentationState()).toEqual(internal.session.getState())
  })

  it('clears targeting and choice presentation on focus loss and scene exit', () => {
    const value = board()
    const internal = value as unknown as {
      heroPowerTargeting: boolean
      targetGestures: TargetGestureController<{ kind: 'hero-power' }>
      cardPlay: GameCardTargeting
      handleWindowBlur(): void
    }
    internal.heroPowerTargeting = true
    internal.targetGestures.begin({ kind: 'hero-power' }, 7, { x: 10, y: 10 })
    const choice = new Sprite(Texture.WHITE)
    internal.cardPlay.cardChoiceLayer.addChild(choice)
    internal.handleWindowBlur()
    expect(internal.heroPowerTargeting).toBe(false)
    expect(internal.targetGestures.current).toBeNull()
    expect(choice.destroyed).toBe(true)
    value.dispose()
    expect(value.destroyed).toBe(true)
    const replacement = board()
    expect(replacement.destroyed).toBe(false)
  })

  it('owns a banner through pause, resume, replacement, completion, and disposal', async () => {
    const value = board()
    const internal = value as unknown as {
      hud: { presentYourTurnFlag(texture: Texture): void }
      turnLayer: Container
    }
    internal.hud.presentYourTurnFlag(Texture.WHITE)
    const first = internal.turnLayer.children.find(
      (child) => child.label === 'game.your-turn-flag'
    ) as Sprite
    expect(first).toBeDefined()
    expect(first.eventMode).toBe('none')
    const tween = gsap.getTweensOf(first)[0]!
    expect(tween).toBeDefined()
    value.pauseAnimations()
    expect(tween.parent!.paused()).toBe(true)
    value.resumeAnimations()
    expect(tween.parent!.paused()).toBe(false)
    const oldTimelinePause = vi.spyOn(tween.parent!, 'pause')
    internal.hud.presentYourTurnFlag(Texture.WHITE)
    expect(first.destroyed).toBe(true)
    value.pauseAnimations()
    expect(oldTimelinePause).not.toHaveBeenCalled()
    value.resumeAnimations()
    const second = internal.turnLayer.children.find(
      (child) => child.label === 'game.your-turn-flag'
    ) as Sprite
    expect(second).not.toBe(first)
    gsap.getTweensOf(second)[0]!.parent!.progress(1)
    await Promise.resolve()
    expect(second.destroyed).toBe(true)
    internal.hud.presentYourTurnFlag(Texture.WHITE)
    const third = internal.turnLayer.children.find(
      (child) => child.label === 'game.your-turn-flag'
    ) as Sprite
    value.dispose()
    expect(third.destroyed).toBe(true)
  })
})

describe('PresentationQueue', () => {
  it('runs presentation work in submission order without delaying submission', async () => {
    const queue = new PresentationQueue()
    const order: string[] = []
    let releaseFirst: (() => void) | undefined
    const first = queue.enqueue(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = () => {
            order.push('first')
            resolve()
          }
        })
    )
    const second = queue.enqueue(async () => {
      order.push('second')
    })

    await Promise.resolve()
    expect(queue.busy).toBe(true)
    expect(order).toEqual([])

    releaseFirst?.()
    await Promise.all([first, second])
    expect(order).toEqual(['first', 'second'])
    expect(queue.busy).toBe(false)
  })

  it('continues after a failed presentation', async () => {
    const queue = new PresentationQueue()
    const failed = queue.enqueue(async () => {
      throw new Error('presentation failed')
    })
    const next = queue.enqueue(async () => 'presented')

    await expect(failed).rejects.toThrow('presentation failed')
    await expect(next).resolves.toBe('presented')
  })
})

describe('shared board card hover preview', () => {
  it.each(['drag', 'card', 'hero-power', 'combat'] as const)(
    'dismisses previews while %s is active',
    async (mode) => {
      const value = board()
      const internal = value as unknown as {
        hand: GameHandView
        cardPlay: { current: unknown }
        heroPowerTargeting: boolean
        selectedCombatView: Container | null
        boardCardPreview: Container | null
        hoveredBoardCardView: Container | null
        showBoardCardPreview(view: Container): Promise<void>
        isBoardCardPreviewEnabled(): boolean
      }
      expect(internal.isBoardCardPreviewEnabled()).toBe(true)
      const source = new Container()
      const preview = new Container()
      internal.boardCardPreview = preview
      internal.hoveredBoardCardView = source
      if (mode === 'drag')
        vi.spyOn(internal.hand.drag, 'index', 'get').mockReturnValue(0)
      if (mode === 'card')
        vi.spyOn(internal.cardPlay, 'current', 'get').mockReturnValue({})
      if (mode === 'hero-power') internal.heroPowerTargeting = true
      if (mode === 'combat') internal.selectedCombatView = source
      expect(internal.isBoardCardPreviewEnabled()).toBe(false)
      await internal.showBoardCardPreview(source)
      expect(preview.destroyed).toBe(true)
      expect(internal.boardCardPreview).toBeNull()
      expect(internal.hoveredBoardCardView).toBeNull()
      vi.restoreAllMocks()
      internal.heroPowerTargeting = false
      internal.selectedCombatView = null
      source.destroy()
    }
  )
})

describe('hero power hover during mulligan', () => {
  it('does not arm a hero-power preview while the match is in mulligan', () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      heroPowerViews: Map<
        PlayerId,
        {
          toLocal(point: { readonly x: number; readonly y: number }): {
            readonly x: number
            readonly y: number
          }
          containsCanvasPoint(x: number, y: number): boolean
          setHoverAura(enabled: boolean): void
          dispose(): void
        }
      >
      updateHeroPowerHover(point: { readonly x: number; readonly y: number }): void
      hoveredHeroPowerParticipantId: PlayerId | null
      hoverPreview: { currentKey(): string | null }
    }
    const participantId = internal.session.localParticipantId
    internal.heroPowerViews.set(participantId, {
      toLocal: () => ({ x: 0, y: 0 }),
      containsCanvasPoint: () => true,
      setHoverAura: vi.fn(),
      dispose: vi.fn()
    })

    internal.updateHeroPowerHover({ x: 0, y: 0 })

    expect(internal.hoveredHeroPowerParticipantId).toBeNull()
    expect(internal.hoverPreview.currentKey()).toBeNull()
  })
})

describe('board preview asynchronous cancellation', () => {
  it.each(['leave', 'remove', 'switch'] as const)(
    'cancels pending artwork on %s',
    async (action) => {
      const value = board()
      const internal = value as unknown as {
        resolver: { loadArtwork(): Promise<unknown> }
        boardCardPreviewForView(view: Container): unknown
        showBoardCardPreview(view: Container): Promise<void>
        hideBoardCardPreview(view?: Container): void
        removeWeaponView(owner: PlayerId, view: Container): void
        weaponViews: Map<PlayerId, Container>
        boardCardPreview: Container | null
        hoveredBoardCardView: Container | null
      }
      const source = new Container()
      const other = new Container()
      value.addChild(source, other)
      vi.spyOn(internal, 'boardCardPreviewForView').mockReturnValue({
        key: 'weapon-1',
        model: { card: { id: asCardId('basic_fiery_war_axe') } }
      })
      let resolveArtwork!: () => void
      vi.spyOn(internal.resolver, 'loadArtwork').mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveArtwork = resolve
          })
      )
      const pending = internal.showBoardCardPreview(source)
      const finishFirst = resolveArtwork
      if (action === 'leave') internal.hideBoardCardPreview(source)
      if (action === 'remove') {
        const owner = 'local' as PlayerId
        internal.weaponViews.set(owner, source)
        internal.removeWeaponView(owner, source)
      }
      let next: Promise<void> | undefined
      if (action === 'switch') next = internal.showBoardCardPreview(other)
      finishFirst()
      await pending
      expect(internal.boardCardPreview).toBeNull()
      expect(internal.hoveredBoardCardView).toBe(action === 'switch' ? other : null)
      if (next) {
        internal.hideBoardCardPreview(other)
        resolveArtwork()
        await next
      }
    }
  )
})

describe('Secret reveal choreography', () => {
  it('separates banner/count/card stages and resolves only after the fast fade', async () => {
    const view = new SecretRevealView(Texture.WHITE)
    const internal = view as unknown as {
      resolver: CardAssetResolver
      animations: AnimationScope
      screen: Sprite
    }
    const card = new Container() as CardView
    vi.spyOn(internal.resolver, 'loadArtwork').mockResolvedValue(undefined)
    const create = vi.spyOn(CardView, 'create').mockResolvedValue(card)
    const timeline = gsap.timeline({ paused: true })
    vi.spyOn(internal.animations, 'timeline').mockReturnValue(timeline)
    const consume = vi.fn()
    let finished = false
    const job = view
      .present('classic_counterspell', { x: 1027, y: 100 }, consume, true, 'remote')
      .then(() => {
        finished = true
      })
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(create.mock.calls[0][2]).toMatchObject({
      premium: true,
      premiumSide: 'remote'
    })
    expect(card.visible).toBe(false)
    expect(card.position).toMatchObject({ x: 1027, y: 100 })
    timeline.totalTime(0.35, false)
    expect(internal.screen.scale.x).toBe(1)
    expect(internal.screen.alpha).toBe(1)
    timeline.totalTime(0.79, false)
    expect(consume).not.toHaveBeenCalled()
    expect(card.visible).toBe(false)
    timeline.totalTime(0.81, false)
    expect(consume).toHaveBeenCalledOnce()
    expect(internal.screen.visible).toBe(false)
    expect(card.visible).toBe(true)
    timeline.totalTime(1.45, false)
    expect(card.position).toMatchObject(SECRET_LAYOUT.revealCard.position)
    expect(card.scale.x).toBeCloseTo(0.6)
    expect(card.alpha).toBe(1)
    expect(finished).toBe(false)
    timeline.totalTime(1.6, false)
    await job
    expect(finished).toBe(true)
    expect(card.destroyed).toBe(true)
    expect(view.visible).toBe(false)
    timeline.kill()
    view.destroy({ children: true })
  })

  it('settles on disposal even while artwork is pending', async () => {
    const view = new SecretRevealView(Texture.WHITE)
    const internal = view as unknown as { resolver: CardAssetResolver }
    let release!: () => void
    vi.spyOn(internal.resolver, 'loadArtwork').mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve(undefined)
      })
    )
    const create = vi.spyOn(CardView, 'create')
    const consume = vi.fn()
    const job = view.present('classic_counterspell', { x: 985, y: 100 }, consume)
    view.destroy({ children: true })
    await job
    release()
    await Promise.resolve()
    expect(create).not.toHaveBeenCalled()
    expect(consume).not.toHaveBeenCalled()
  })
})

describe('grouped summon presentation', () => {
  function boomEvents() {
    const scenario = createMatchScenario({
      cardId: 'goblins_vs_gnomes_dr_boom',
      seed: 240
    })
    scenario.confirmBothMulligans()
    const participantId = scenario.match.getState().activePlayerId!
    scenario.match.dispatch({
      type: 'dev-set-mana',
      participantId,
      available: 10,
      maximum: 10
    })
    const card = scenario.match
      .getState()
      .players.find((player) => player.participantId === participantId)!
      .hand.find((card) => card.cardId === 'goblins_vs_gnomes_dr_boom')!
    const result = scenario.match.dispatch({
      type: 'play-card',
      participantId,
      cardInstanceId: card.instanceId,
      position: 0
    })
    if (!result.accepted) throw new Error(result.message)
    return result.events
  }

  it('groups a real Boom Battlecry across its summon bookkeeping', () => {
    const events = boomEvents()
    const start = events.findIndex(
      (event) => event.type === 'minion-summoned' && !!event.summonGroupId
    )
    const batch = summonPresentationBatch(events, start)!
    expect(batch.summons).toHaveLength(2)
    expect(batch.bookkeeping.some((event) => event.type === 'effect-resolved')).toBe(
      true
    )
    expect(batch.end).toBeGreaterThan(start)
  })

  it('stops at gameplay consequences and distinct action executions', () => {
    const summons = boomEvents()
      .filter((event) => event.type === 'minion-summoned')
      .filter((event) => !!event.summonGroupId)
    const first = summons[0]!
    const second = summons[1]!
    const barrier: OpeningMatchEvent = {
      type: 'death-batch-completed',
      batchId: 'death'
    }
    expect(summonPresentationBatch([first, barrier, second], 0)!.summons).toHaveLength(
      1
    )
    expect(
      summonPresentationBatch(
        [first, { ...second, summonGroupId: 'another-action' }],
        0
      )!.summons
    ).toHaveLength(1)
    expect(
      summonPresentationBatch([{ ...first, summonGroupId: undefined }, second], 0)
    ).toBeNull()
  })

  it.each([
    ['local', false, 'deck'],
    ['remote', false, 'deck'],
    ['local', true, 'hand'],
    ['remote', true, 'hand']
  ] as const)(
    'waits for all artwork and starts the %s entrances together (mixed: %s, source: %s)',
    async (side, mixed, sourceZone) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        animationScope: AnimationScope
        landingCracks: MinionLandingCracks
        boardPositions: BoardPositionController
        createSummonedMinionView(event: unknown): Promise<MinionView>
        presentMinionSummonBatch(events: readonly OpeningMatchEvent[]): Promise<void>
        wireMinionView(view: MinionView): void
        syncBoardAttackability(): void
      }
      vi.spyOn(internal, 'wireMinionView').mockImplementation(() => undefined)
      vi.spyOn(internal, 'syncBoardAttackability').mockImplementation(() => undefined)
      const fakeView = () =>
        Object.assign(new Container(), {
          setBaseScale: vi.fn(),
          presentTauntPop: vi.fn(),
          isSelected: () => false
        }) as unknown as MinionView
      const firstView = fakeView()
      const secondView = fakeView()
      let resolveSecond!: (view: MinionView) => void
      vi.spyOn(internal, 'createSummonedMinionView')
        .mockResolvedValueOnce(firstView)
        .mockReturnValueOnce(
          new Promise((resolve) => {
            resolveSecond = resolve
          })
        )
      const participantId =
        side === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId
      const events = boomEvents()
        .filter((event) => event.type === 'minion-summoned')
        .filter((event) => !!event.summonGroupId)
        .map((event, index) => ({
          ...event,
          participantId,
          position: 0,
          minion: { ...event.minion, attack: 7 },
          ...(mixed && index === 1 ? { sourceZone } : {})
        }))
      const layout = vi.spyOn(internal.boardPositions, 'layout')
      const timelines: gsap.core.Timeline[] = []
      const makeTimeline = internal.animationScope.timeline.bind(
        internal.animationScope
      )
      vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
        const timeline = makeTimeline(vars).pause()
        timelines.push(timeline)
        return timeline
      })
      const cracks = vi.spyOn(internal.landingCracks, 'play')
      const job = internal.presentMinionSummonBatch(events)
      for (let i = 0; i < 8; i++) await Promise.resolve()
      expect(firstView.parent).toBeNull()
      expect(timelines).toHaveLength(0)
      resolveSecond(secondView)
      for (let i = 0; i < 15; i++) await Promise.resolve()
      expect(internal.boardPositions.views(side)).toEqual([secondView, firstView])
      expect(layout).toHaveBeenCalledTimes(1)
      expect(timelines).toHaveLength(1)
      const timeline = timelines[0]!
      expect(firstView.alpha).toBe(0)
      expect(secondView.alpha).toBe(0)
      timeline.time(SUMMON_GLOW_LAYOUT.buildup / 2)
      expect(firstView.alpha).toBe(0)
      if (mixed) expect(secondView.alpha).toBeGreaterThan(0)
      else expect(secondView.alpha).toBe(0)
      timeline.time(SUMMON_GLOW_LAYOUT.buildup + SUMMON_GLOW_LAYOUT.peak / 2)
      expect(firstView.alpha).toBeGreaterThan(0)
      if (!mixed) expect(firstView.alpha).toBe(secondView.alpha)
      timeline.progress(1)
      await job
      expect(cracks).toHaveBeenCalledTimes(sourceZone === 'hand' ? 1 : 0)
    }
  )
  it.each(['failure', 'disposal'] as const)(
    'cleans prepared summon views on %s',
    async (mode) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        createSummonedMinionView(event: unknown): Promise<MinionView>
        presentMinionSummonBatch(events: readonly OpeningMatchEvent[]): Promise<void>
      }
      const firstView = new Container() as unknown as MinionView
      const secondView = new Container() as unknown as MinionView
      let resolveSecond!: (view: MinionView) => void
      let rejectSecond!: (error: Error) => void
      vi.spyOn(internal, 'createSummonedMinionView')
        .mockResolvedValueOnce(firstView)
        .mockReturnValueOnce(
          new Promise((resolve, reject) => {
            resolveSecond = resolve
            rejectSecond = reject
          })
        )
      const events = boomEvents()
        .filter((event) => event.type === 'minion-summoned')
        .filter((event) => !!event.summonGroupId)
        .map((event) => ({
          ...event,
          participantId: internal.session.localParticipantId
        }))
      const job = internal.presentMinionSummonBatch(events)
      if (mode === 'failure') {
        const rejected = expect(job).rejects.toThrow('artwork failed')
        rejectSecond(new Error('artwork failed'))
        await rejected
        secondView.destroy()
      } else {
        value.dispose()
        resolveSecond(secondView)
        await job
        expect(secondView.destroyed).toBe(true)
      }
      expect(firstView.destroyed).toBe(true)
    }
  )

  it('does not recreate or duplicate views already materialized by reconciliation', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      boardPositions: BoardPositionController
      createSummonedMinionView(event: unknown): Promise<MinionView>
      presentMinionSummoned(event: unknown): Promise<void>
      presentMinionSummonBatch(events: readonly OpeningMatchEvent[]): Promise<void>
    }
    const events = boomEvents()
      .filter((event) => event.type === 'minion-summoned')
      .filter((event) => !!event.summonGroupId)
      .map((event) => ({
        ...event,
        participantId: internal.session.localParticipantId
      }))
    const views = events.map(
      (event) =>
        Object.assign(new Container(), {
          instanceId: event.minion.instanceId,
          ownerId: event.participantId,
          isSelected: () => false,
          setBaseScale: vi.fn()
        }) as unknown as MinionView
    )
    views.forEach((view, index) => internal.boardPositions.insert('local', index, view))
    const create = vi.spyOn(internal, 'createSummonedMinionView')
    vi.spyOn(internal, 'presentMinionSummoned').mockResolvedValue()
    await internal.presentMinionSummonBatch(events)
    expect(create).not.toHaveBeenCalled()
    expect(internal.boardPositions.views('local')).toEqual(views)
  })
})

it('shatters a broken weapon immediately and releases its snapshot', async () => {
  const value = board()
  const internal = value as unknown as {
    session: GameBoardSession
    combat: GameCombatPresentation
    animationScope: AnimationScope
  }
  const context = (
    internal.combat as unknown as {
      context: ConstructorParameters<typeof GameCombatPresentation>[2]
    }
  ).context
  const view = await WeaponView.create(
    {
      label: 'weapon.shatter-test',
      attack: 3,
      durability: 0,
      printedDurability: 2,
      deathrattle: false,
      trigger: false,
      lifesteal: false,
      poisonous: false
    },
    new Proxy({} as WeaponViewTextures, { get: () => Texture.WHITE }),
    Texture.WHITE
  )
  view.instanceId = 'broken-weapon'
  internal.combat.layer.addChild(view)
  vi.spyOn(context, 'weaponView').mockReturnValue(view)
  const remove = vi
    .spyOn(context, 'removeWeapon')
    .mockImplementation(() => view.destroy({ children: true }))
  const effect = { setProgress: vi.fn(), dispose: vi.fn() }
  const shatter = vi.spyOn(ShatterEffect, 'createShatter').mockReturnValue(effect)
  const timeline = gsap.timeline({ paused: true })
  vi.spyOn(internal.animationScope, 'timeline').mockReturnValue(timeline)
  const job = internal.combat.presentDeathBatchStarted({
    type: 'death-batch-started',
    batchId: 'broken-weapon-batch',
    deaths: [
      {
        kind: 'weapon',
        instanceId: view.instanceId,
        participantId: internal.session.localParticipantId,
        cardId: asCardId('basic_fiery_war_axe'),
        hasDeathrattle: false
      }
    ]
  })
  timeline.time(0.01)
  expect(shatter).toHaveBeenCalledOnce()
  expect(remove).not.toHaveBeenCalled()
  timeline.progress(1)
  await job
  expect(effect.setProgress).toHaveBeenLastCalledWith(1)
  expect(effect.dispose).toHaveBeenCalledOnce()
  expect(remove).toHaveBeenCalledOnce()
  timeline.kill()
})

it('builds moving shatter geometry and releases its snapshot on restore', () => {
  vi.spyOn(DOMAdapter.get(), 'createCanvas').mockReturnValue({
    getContext: () => null
  } as unknown as HTMLCanvasElement)
  const parent = new Container()
  const target = new Sprite(Texture.WHITE)
  target.anchor.set(0.5)
  target.position.set(40, 70)
  target.rotation = 0.3
  target.scale.set(2, 3)
  parent.addChild(target)
  const texture = RenderTexture.create({ width: 10, height: 10 })
  const renderer = { generateTexture: () => texture } as unknown as Parameters<
    typeof ShatterEffect.createShatter
  >[0]
  const effect = ShatterEffect.createShatter(renderer, target)
  const replacement = parent.children[1]
  expect(target.visible).toBe(false)
  expect(replacement.position.equals(target.position)).toBe(true)
  expect(replacement.scale.equals(target.scale)).toBe(true)
  expect(replacement.rotation).toBe(target.rotation)
  const mesh = replacement.children[0] as import('pixi.js').Mesh
  const initial = Array.from(mesh.geometry.getBuffer('aPosition').data)
  effect.setProgress(0.5)
  expect(Array.from(mesh.geometry.getBuffer('aPosition').data)).not.toEqual(initial)
  effect.setProgress(1)
  expect(mesh.visible).toBe(false)
  effect.dispose()
  effect.dispose()
  expect(target.visible).toBe(true)
  expect(parent.children).toEqual([target])
  expect(texture.destroyed).toBe(true)
  parent.destroy({ children: true })
})

it.each([false, true])(
  'prewarms a visible shatter mesh offscreen and cleans up (render failure: %s)',
  (fail) => {
    vi.spyOn(DOMAdapter.get(), 'createCanvas').mockReturnValue({
      getContext: () => null
    } as unknown as HTMLCanvasElement)
    const snapshot = RenderTexture.create({ width: 16, height: 16 })
    let output: RenderTexture | undefined
    let stage: Container | undefined
    let mesh: import('pixi.js').Mesh | undefined
    let program: import('pixi.js').GlProgram | undefined
    let geometryDestroyed: ReturnType<typeof vi.spyOn> | undefined
    const renderer = {
      generateTexture: vi.fn(() => snapshot),
      render: vi.fn((options: { container: Container; target: RenderTexture }) => {
        output = options.target
        stage = options.container
        mesh = stage.children[1].children[0] as import('pixi.js').Mesh
        program = mesh.shader!.glProgram
        geometryDestroyed = vi.spyOn(mesh.geometry, 'destroy')
        expect(mesh.visible).toBe(true)
        expect(
          mesh.shader!.resources.shatterUniforms.uniforms.uOpacity
        ).toBeGreaterThan(0)
        expect(output).toBeInstanceOf(RenderTexture)
        if (fail) throw new Error('warmup render failure')
      })
    } as unknown as Parameters<typeof ShatterEffect.prewarmShatter>[0]
    if (fail)
      expect(() => ShatterEffect.prewarmShatter(renderer)).toThrow(
        'warmup render failure'
      )
    else ShatterEffect.prewarmShatter(renderer)
    expect(renderer.render).toHaveBeenCalledOnce()
    expect(snapshot.destroyed).toBe(true)
    expect(output?.destroyed).toBe(true)
    expect(stage?.destroyed).toBe(true)
    expect(mesh?.destroyed).toBe(true)
    expect(geometryDestroyed).toHaveBeenCalledOnce()
    expect(program?.vertex).toContain('aPosition')
    expect(Texture.WHITE.destroyed).toBe(false)
  }
)

describe('summon glow', () => {
  it.each(['local', 'remote'] as const)(
    'presents one %s summon and releases it on cancellation',
    async (side) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        animationScope: AnimationScope
        boardPositions: BoardPositionController
        summonLayer: Container
        createSummonedMinionView(event: unknown): Promise<MinionView>
        presentMinionSummoned(event: unknown): Promise<void>
        wireMinionView(view: MinionView): void
        syncBoardAttackability(): void
      }
      vi.spyOn(internal, 'wireMinionView').mockImplementation(() => undefined)
      vi.spyOn(internal, 'syncBoardAttackability').mockImplementation(() => undefined)
      const view = Object.assign(new Container(), {
        setBaseScale: vi.fn(),
        presentTauntPop: vi.fn(),
        isSelected: () => false
      }) as unknown as MinionView
      vi.spyOn(internal, 'createSummonedMinionView').mockResolvedValue(view)
      const participantId =
        side === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId
      const timelines: gsap.core.Timeline[] = []
      const makeTimeline = internal.animationScope.timeline.bind(
        internal.animationScope
      )
      vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
        const timeline = makeTimeline(vars).pause()
        timelines.push(timeline)
        return timeline
      })
      const job = internal.presentMinionSummoned({
        type: 'minion-summoned',
        participantId,
        position: 0,
        minion: { instanceId: 'glow-test', cardId: 'classic_wisp' }
      })
      for (let i = 0; i < 15; i++) await Promise.resolve()
      expect(internal.boardPositions.views(side)).toContain(view)
      expect(view.alpha).toBe(0)
      expect(internal.summonLayer.children).toHaveLength(1)
      const timeline = timelines.at(-1)!
      timeline.time(SUMMON_GLOW_LAYOUT.buildup / 2)
      expect(view.alpha).toBe(0)
      internal.animationScope.cancel(timeline)
      await job
      expect(view.alpha).toBe(1)
      expect(internal.summonLayer.children).toHaveLength(0)
    }
  )

  it('excludes hand/deck pulls and other entry paths', () => {
    for (const sourceZone of [undefined, 'graveyard', 'hand', 'deck'] as const) {
      expect(
        hasSummonGlow({ type: 'minion-summoned', sourceZone } as OpeningMatchEvent)
      ).toBe(sourceZone !== 'hand' && sourceZone !== 'deck')
    }
    expect(
      hasSummonGlow({ type: 'hero-power-minion-summoned' } as OpeningMatchEvent)
    ).toBe(true)
    for (const type of [
      'minion-played',
      'dev-minion-summoned',
      'effect-resolved'
    ] as const) {
      expect(hasSummonGlow({ type } as OpeningMatchEvent)).toBe(false)
    }
  })

  it.each(['complete', 'interrupt'] as const)(
    'conceals the body until peak and cleans up on %s',
    (mode) => {
      const root = new Container()
      const row = new Container()
      const layer = new Container()
      root.addChild(row, layer)
      const view = new Container()
      view.pivot.set(80, 105)
      view.position.set(300, 400)
      view.scale.set(0.8)
      row.addChild(view)
      const reveal = vi.fn()
      const timeline = gsap.timeline({ paused: true })
      const cleanup = appendSummonGlow(
        timeline,
        layer,
        Texture.WHITE,
        view,
        0.8,
        reveal
      )
      const glow = layer.children[0] as Sprite
      expect(glow.position.x).toBeCloseTo(300)
      expect(glow.position.y).toBeCloseTo(388)
      expect(glow.blendMode).toBe('add')
      expect(glow.eventMode).toBe('none')
      timeline.time(SUMMON_GLOW_LAYOUT.buildup / 2)
      expect(glow.alpha).toBeGreaterThan(0)
      expect(view.alpha).toBe(0)
      expect(reveal).not.toHaveBeenCalled()
      if (mode === 'complete') {
        timeline.time(SUMMON_GLOW_LAYOUT.buildup + SUMMON_GLOW_LAYOUT.peak)
        expect(glow.alpha).toBe(1)
        expect(view.alpha).toBe(1)
        expect(reveal).toHaveBeenCalledTimes(1)
        timeline.progress(1)
        expect(glow.alpha).toBe(0)
      } else {
        timeline.kill()
      }
      cleanup()
      expect(view.alpha).toBe(1)
      expect(glow.destroyed).toBe(true)
      expect(layer.children).toHaveLength(0)
      timeline.kill()
      root.destroy({ children: true })
    }
  )
})

describe('minion landing dust', () => {
  it('qualifies plays and hand pulls, excluding every other entrance origin', () => {
    expect(hasMinionLandingDust({ type: 'minion-played' } as OpeningMatchEvent)).toBe(
      true
    )
    for (const sourceZone of [
      undefined,
      'hand',
      'deck',
      'graveyard',
      'revealed',
      'discarded'
    ] as const) {
      expect(
        hasMinionLandingDust({
          type: 'minion-summoned',
          sourceZone
        } as OpeningMatchEvent)
      ).toBe(sourceZone === 'hand' || sourceZone === 'deck')
    }
    expect(
      hasMinionLandingDust({ type: 'dev-minion-summoned' } as OpeningMatchEvent)
    ).toBe(false)
    expect(
      hasMinionLandingDust({ type: 'hero-power-minion-summoned' } as OpeningMatchEvent)
    ).toBe(false)
  })

  it('cleans up completed and cancelled bursts without destroying shared textures', () => {
    const dust = new MinionLandingDust([
      Texture.WHITE,
      Texture.WHITE,
      Texture.WHITE,
      Texture.WHITE
    ])
    const internal = dust as unknown as { animationScope: AnimationScope }
    const timelines: gsap.core.Timeline[] = []
    const makeTimeline = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const timeline = makeTimeline(vars)
      timelines.push(timeline)
      return timeline
    })
    const completed = dust.play(100, 200, 1)
    timelines[0].progress(1)
    expect(completed.destroyed).toBe(true)
    expect(dust.children).toHaveLength(0)
    const cancelled = dust.play(300, 200, 1)
    cancelled.destroy({ children: true })
    expect(timelines[1].parent).toBeNull()
    expect(dust.children).toHaveLength(0)
    dust.play(400, 200, 1)
    dust.dispose()
    expect(dust.destroyed).toBe(true)
    expect(Texture.WHITE.destroyed).toBe(false)
  })
})

describe('Expert attention presentation', () => {
  it('keeps a considered card down across target changes and removes that exact back', () => {
    const value = board()
    const internal = value as unknown as {
      remoteBacks: Sprite[]
      remoteBackCount: number
      bindRemoteHand(cards: readonly OpeningCard[]): void
      presentAiAttention(
        value: import('../ai/ai-attention-controller').AiAttention | null
      ): void
      animateRemoteAttention(back: Sprite, enabled: boolean): void
      removeRemoteBack(id: string): void
      remoteBackIndex(id: string): number
      remoteHandTransform(index: number, count: number): { y: number }
    }
    const cards = ['a', 'b', 'c'].map((instanceId) => ({ instanceId }) as OpeningCard)
    internal.bindRemoteHand(cards)
    const [a, b, c] = internal.remoteBacks
    const motion = vi.spyOn(internal, 'animateRemoteAttention')
    const attention = (target: string) => ({
      matchId: 'match',
      requestId: 'request',
      expectedRevision: 0,
      intent: {
        type: 'play-card',
        source: 'a',
        targets: [target],
        position: null,
        option: null
      }
    })
    internal.presentAiAttention(attention('target-one'))
    for (const tween of gsap.getTweensOf(a)) tween.progress(1)
    expect(a.y).toBe(
      internal.remoteHandTransform(0, 3).y + GAME_BOARD_LAYOUT.remoteHand.attentionDrop
    )
    expect([a.zIndex, b.zIndex, c.zIndex]).toEqual([0, 1, 2])
    a.parent!.sortChildren()
    expect(a.parent!.children).toEqual([a, b, c])
    internal.presentAiAttention(attention('target-two'))
    expect(motion).toHaveBeenCalledTimes(1)
    internal.presentAiAttention(null)
    for (const tween of gsap.getTweensOf(a)) tween.progress(1)
    expect([a.zIndex, b.zIndex, c.zIndex]).toEqual([0, 1, 2])
    expect(a.y).toBe(internal.remoteHandTransform(0, 3).y)
    internal.removeRemoteBack('a')
    expect(a.destroyed).toBe(true)
    expect(internal.remoteBacks).toEqual([b, c])
    expect(internal.remoteBackIndex('b')).toBe(0)
    expect(gsap.getTweensOf(a)).toHaveLength(0)
    internal.bindRemoteHand([cards[2], cards[1], { instanceId: 'd' } as OpeningCard])
    expect(internal.remoteBacks[0]).toBe(c)
    expect(internal.remoteBacks[1]).toBe(b)
    expect(internal.remoteBackIndex('d')).toBe(2)
  })

  it('allows attention during the opponent turn input lock but blocks unresolved visuals', () => {
    const update = vi.fn()
    const harness = {
      session: {},
      match: {
        getState: () => ({ phase: 'turns', activePlayerId: 'ai', revision: 7 })
      },
      remoteParticipantId: 'ai',
      aiAttentionReady: true,
      inspectionPaused: false,
      presentationQueue: { busy: false },
      resolutionPresentationDepth: 0,
      turnInProgress: true,
      randomSpellRevision: null,
      turnLayer: { visible: true },
      aiAttention: { update }
    }
    const tick = (GameBoardView.prototype as unknown as { updateAiAttention(): void })
      .updateAiAttention
    tick.call(harness)
    expect(update).toHaveBeenLastCalledWith(expect.any(Number), true, 7)
    harness.presentationQueue.busy = true
    tick.call(harness)
    expect(update).toHaveBeenLastCalledWith(expect.any(Number), false, 7)
    harness.presentationQueue.busy = false
    harness.inspectionPaused = true
    tick.call(harness)
    expect(update).toHaveBeenLastCalledWith(expect.any(Number), false, 7)
  })
})

describe('Committed opponent attack warning', () => {
  it.each(['impact', 'exit', 'error', 'local'] as const)(
    'clears at the correct boundary: %s',
    async (ending) => {
      const value = board()
      const internal = value as unknown as {
        session: GameBoardSession
        createHeroes(state: OpeningMatchState): void
        heroViews: Map<PlayerId, HeroView>
        combat: GameCombatPresentation
        animationScope: AnimationScope
      }
      internal.createHeroes(internal.session.getState())
      const attackerId =
        ending === 'local'
          ? internal.session.localParticipantId
          : internal.session.remoteParticipantId
      const defenderId =
        ending === 'local'
          ? internal.session.remoteParticipantId
          : internal.session.localParticipantId
      const defender = internal.heroViews.get(defenderId)!
      const warning = vi.spyOn(defender, 'setAttackWarning')
      const privateCombat = internal.combat as unknown as {
        wait(duration: number): Promise<void>
        showCombatImpact(...args: unknown[]): void
      }
      let release!: () => void
      let reject!: (error: Error) => void
      vi.spyOn(privateCombat, 'wait').mockImplementation(
        () =>
          new Promise<void>((resolve, fail) => {
            release = resolve
            reject = fail
          })
      )
      const impact = vi
        .spyOn(privateCombat, 'showCombatImpact')
        .mockImplementation(() => {
          if (ending !== 'local') expect(warning).toHaveBeenLastCalledWith(false)
        })
      const timelines: gsap.core.Timeline[] = []
      const timeline = internal.animationScope.timeline.bind(internal.animationScope)
      vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
        const result = timeline(vars)
        timelines.push(result)
        return result
      })
      const job = internal.combat.presentCombatStarted({
        type: 'combat-started',
        combatId: 'warning-test',
        attacker: {
          participantId: attackerId,
          character: { kind: 'hero' },
          attack: 3,
          healthBefore: 30,
          armorBefore: 0
        },
        defender: {
          participantId: defenderId,
          character: { kind: 'hero' },
          attack: 0,
          healthBefore: 30,
          armorBefore: 0
        }
      })
      if (ending === 'local') expect(warning).not.toHaveBeenCalled()
      else {
        expect(warning).toHaveBeenLastCalledWith(true)
        defender.setAiAttention(false)
        expect(defender.getChildByLabel('hero.attention-outline-proxy')!.visible).toBe(
          true
        )
      }
      expect(impact).not.toHaveBeenCalled()
      if (ending === 'error') {
        const assertion = expect(job).rejects.toThrow('Interrupted windup')
        reject(new Error('Interrupted windup'))
        await assertion
        expect(warning).toHaveBeenLastCalledWith(false)
        return
      }
      if (ending === 'exit') value.dispose()
      release()
      for (let pass = 0; pass < 10; pass++) {
        await Promise.resolve()
        for (const animation of timelines) animation.progress(1)
      }
      await job
      if (ending === 'local') expect(warning).not.toHaveBeenCalled()
      else expect(warning).toHaveBeenLastCalledWith(false)
      expect(impact).toHaveBeenCalledTimes(ending === 'exit' ? 0 : 1)
    }
  )
})

describe('minion landing cracks', () => {
  it('uses event attack for plays, hand pulls and deck recruits', () => {
    for (const attack of [6, 7, 8]) {
      for (const type of [
        'minion-played',
        'minion-summoned',
        'dev-minion-summoned'
      ] as const) {
        for (const sourceZone of ['hand', 'deck', 'graveyard'] as const) {
          const event = {
            type,
            sourceZone,
            minion: { cardId: asCardId('basic_bloodfen_raptor'), attack }
          } as OpeningMatchEvent
          expect(hasMinionLandingCracks(event)).toBe(
            attack >= 7 &&
              (type === 'minion-played' ||
                (type === 'minion-summoned' &&
                  (sourceZone === 'hand' || sourceZone === 'deck')))
          )
        }
      }
    }
  })

  it('holds independent marks, pauses, and cleans up without destroying shared textures', () => {
    const cracks = new MinionLandingCracks(Texture.WHITE)
    const internal = cracks as unknown as { animationScope: AnimationScope }
    const timelines: gsap.core.Timeline[] = []
    const makeTimeline = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const timeline = makeTimeline(vars)
      timelines.push(timeline)
      return timeline
    })
    const first = cracks.play(100, 200, 0.5)
    const second = cracks.play(300, 400, 1)
    expect(first.position.x).toBe(100)
    expect(first.scale.x).toBe(0.5)
    timelines[0].time(3)
    expect(first.alpha).toBe(1)
    cracks.pauseAnimations()
    expect(timelines.every((timeline) => timeline.paused())).toBe(true)
    cracks.resumeAnimations()
    expect(timelines.every((timeline) => !timeline.paused())).toBe(true)
    timelines[0].progress(1)
    expect(first.destroyed).toBe(true)
    expect(second.destroyed).toBe(false)
    second.destroy({ children: true })
    expect(timelines[1].parent).toBeNull()
    expect(cracks.children).toHaveLength(0)
    const third = cracks.play(500, 400, 1)
    cracks.dispose()
    expect(third.destroyed).toBe(true)
    expect(Texture.WHITE.destroyed).toBe(false)
  })
})

describe('hero attack return dust', () => {
  it.each([
    ['local', 'early'],
    ['remote', 'early'],
    ['local', 'normal'],
    ['remote', 'normal'],
    ['local', 'cancel'],
    ['remote', 'cancel']
  ] as const)('emits once on the %s hero return (%s)', async (side, mode) => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      combat: GameCombatPresentation
      createHeroes(state: OpeningMatchState): void
      heroViews: Map<string, HeroView>
      landingDust: MinionLandingDust
      animationScope: AnimationScope
    }
    internal.createHeroes(internal.session.getState())
    const owner =
      side === 'local'
        ? internal.session.localParticipantId
        : internal.session.remoteParticipantId
    const opponent =
      side === 'local'
        ? internal.session.remoteParticipantId
        : internal.session.localParticipantId
    const hero = internal.heroViews.get(owner)!
    const center = internal.landingDust.toLocal(hero.toGlobal(hero.pivot))
    const dust = vi.spyOn(internal.landingDust, 'play')
    const timelines: gsap.core.Timeline[] = []
    const makeTimeline = internal.animationScope.timeline.bind(internal.animationScope)
    vi.spyOn(internal.animationScope, 'timeline').mockImplementation((vars) => {
      const timeline = makeTimeline(vars).pause()
      timelines.push(timeline)
      return timeline
    })
    const finish = async (job: Promise<void>): Promise<void> => {
      let done = false
      void job.then(() => {
        done = true
      })
      for (let pass = 0; pass < 60 && !done; pass++) {
        for (const timeline of timelines) timeline.progress(1)
        await Promise.resolve()
      }
      expect(done).toBe(true)
      await job
    }
    const attacker = {
      participantId: owner,
      character: { kind: 'hero' as const },
      attack: 1,
      healthBefore: 30,
      armorBefore: 0
    }
    const defender = { ...attacker, participantId: opponent, attack: 0 }
    await finish(
      internal.combat.presentCombatStarted({
        type: 'combat-started',
        combatId: 'hero-dust',
        attacker,
        defender
      })
    )
    expect(dust).not.toHaveBeenCalled()
    if (mode !== 'normal') {
      const returning = internal.combat.returnLatestAttacker()!
      if (mode === 'cancel') {
        const timeline = timelines.at(-1)!
        timeline.progress(0.5)
        timeline.kill()
        await returning
        expect(dust).not.toHaveBeenCalled()
        value.dispose()
        return
      }
      await finish(returning)
      expect(dust).toHaveBeenCalledTimes(1)
    }
    await finish(
      internal.combat.presentCombatResolved({
        type: 'character-combat-resolved',
        combatId: 'hero-dust',
        weapon: null,
        attacker: {
          ...attacker,
          damageDealt: 0,
          attemptedDamage: 0,
          healthAfter: 30,
          armorAfter: 0,
          destroyed: false
        },
        defender: {
          ...defender,
          damageDealt: 0,
          attemptedDamage: 1,
          healthAfter: 30,
          armorAfter: 0,
          destroyed: false
        }
      })
    )
    expect(dust).toHaveBeenCalledTimes(1)
    expect(dust.mock.calls[0][0]).toBeCloseTo(center.x)
    expect(dust.mock.calls[0][1]).toBeCloseTo(center.y)
    expect(dust.mock.calls[0][2]).toBeGreaterThan(0)
    expect(dust.mock.calls[0][3]).toBeGreaterThan(0)
    value.dispose()
  })
})

describe('match graphics preferences', () => {
  it.each([true, false])(
    'applies application shadow visibility to board and selection layers when enabled=%s',
    (enableShadows) => {
      setShadowsEnabled(enableShadows)
      const value = board()
      const internal = value as unknown as {
        shadowLayer?: Container
        cardSelectionOverlay: Container & {
          shadowLayer?: Container
          updateShadows(delta: number): void
        }
      }
      try {
        expect(internal.shadowLayer?.renderable).toBe(enableShadows)
        expect(internal.cardSelectionOverlay.shadowLayer?.renderable).toBe(
          enableShadows
        )
        setShadowsEnabled(false)
        internal.cardSelectionOverlay.visible = true
        expect(() => internal.cardSelectionOverlay.updateShadows(16)).not.toThrow()
        expect(internal.shadowLayer?.renderable).toBe(false)
        expect(internal.cardSelectionOverlay.shadowLayer?.renderable).toBe(false)
        setShadowsEnabled(true)
        expect(internal.shadowLayer?.renderable).toBe(true)
        expect(internal.cardSelectionOverlay.shadowLayer?.renderable).toBe(true)
      } finally {
        value.dispose()
        setShadowsEnabled(true)
      }
    }
  )
})

describe('Bob committed Battlecry choices', () => {
  it('waits for entrance and Battlecry presentation before opening the action menu', async () => {
    const value = board()
    type Result = Extract<ReturnType<GameBoardSession['dispatch']>, { accepted: true }>
    const internal = value as unknown as {
      session: GameBoardSession
      hand: GameHandView
      cardSelectionOverlay: CardSelectionOverlay
      presentAcceptedMinionPlay(entry: HandEntry, result: Result): Promise<void>
      presentMinionPlayed(): Promise<void>
      presentBattlecryRepetitionStarted(): Promise<void>
      presentResolutionEvents(events: readonly OpeningMatchEvent[]): Promise<void>
      presentEvent(event: OpeningMatchEvent): Promise<void>
    }
    const slot = mulliganSlot('bob')
    const entry = {
      card: { instanceId: 'bob', cardId: asCardId('future_past_bob_the_bartender') },
      slot,
      restTransform: layoutHand(1)[0]!,
      displaced: false
    }
    internal.hand.layer.addChild(slot)
    internal.hand.append(entry)
    let land!: () => void
    let battlecry!: () => void
    vi.spyOn(internal, 'presentMinionPlayed').mockReturnValue(
      new Promise((resolve) => {
        land = resolve
      })
    )
    const banner = vi
      .spyOn(internal, 'presentBattlecryRepetitionStarted')
      .mockReturnValue(
        new Promise((resolve) => {
          battlecry = resolve
        })
      )
    const menu = vi
      .spyOn(internal.cardSelectionOverlay, 'showChoices')
      .mockResolvedValue()
    vi.spyOn(internal, 'presentResolutionEvents').mockImplementation(async (events) => {
      for (const event of events)
        if (
          event.type === 'battlecry-repetition-started' ||
          event.type === 'card-choice-started'
        )
          await internal.presentEvent(event)
    })
    const participantId = internal.session.localParticipantId
    const events = [
      { type: 'minion-played', participantId },
      { type: 'battlecry-repetition-started', participantId },
      {
        type: 'card-choice-started',
        participantId,
        sourceCardInstanceId: 'bob',
        sourceCardId: entry.card.cardId,
        options: []
      }
    ] as unknown as OpeningMatchEvent[]
    const playing = internal.presentAcceptedMinionPlay(entry, {
      accepted: true,
      state: internal.session.getState(),
      events
    })
    expect(menu).not.toHaveBeenCalled()
    expect(banner).not.toHaveBeenCalled()
    land()
    await vi.waitFor(() => expect(banner).toHaveBeenCalledOnce())
    expect(menu).not.toHaveBeenCalled()
    battlecry()
    await playing
    expect(menu).toHaveBeenCalledOnce()
  })
})

describe('committed effect choice targeting', () => {
  it('collects Recruit’s target without replaying or refunding Bob', async () => {
    const value = board()
    const internal = value as unknown as {
      session: GameBoardSession
      pendingEffectTarget: unknown
      chooseVisibleCardOption(choice: number): void
      chooseEffectTarget(view: MinionView): void
      dispatchCommand(command: unknown): ReturnType<GameBoardSession['dispatch']>
      enqueuePresentation(): Promise<void>
    }
    const { session } = internal
    for (const participant of session.getState().players)
      session.dispatch({
        type: 'confirm-mulligan',
        participantId: participant.participantId,
        replaceInstanceIds: []
      })
    if (session.getState().activePlayerId !== session.localParticipantId)
      session.dispatch({ type: 'end-turn', participantId: session.remoteParticipantId })
    const participantId = session.localParticipantId
    session.dispatch({
      type: 'dev-set-mana',
      participantId,
      available: 10,
      maximum: 10
    })
    session.dispatch({
      type: 'dev-add-card',
      participantId,
      cardId: 'future_past_bob_the_bartender'
    })
    session.dispatch({
      type: 'dev-summon-minion',
      participantId: session.remoteParticipantId,
      cardId: 'basic_chillwind_yeti'
    })
    const player = () =>
      session
        .getState()
        .players.find((player) => player.participantId === participantId)!
    const bob = player().hand.find(
      (card) => card.cardId === 'future_past_bob_the_bartender'
    )!
    expect(
      session.dispatch({
        type: 'play-card',
        participantId,
        cardInstanceId: bob.instanceId,
        position: 0
      }).accepted
    ).toBe(true)
    const dispatch = vi
      .spyOn(internal, 'dispatchCommand')
      .mockImplementation((command) => session.dispatch(command))
    vi.spyOn(internal, 'enqueuePresentation').mockResolvedValue()
    internal.chooseVisibleCardOption(1)
    expect(internal.pendingEffectTarget).not.toBeNull()
    expect(dispatch).not.toHaveBeenCalled()
    expect(player().mana.available).toBe(4)
    const enemy = session
      .getState()
      .players.find((player) => player.participantId === session.remoteParticipantId)!
      .board[0]!
    const target = Object.assign(Object.create(MinionView.prototype) as MinionView, {
      instanceId: enemy.instanceId,
      ownerId: session.remoteParticipantId
    })
    internal.chooseEffectTarget(target)
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'choose-card-option',
        choice: 1,
        targets: [
          {
            kind: 'minion',
            participantId: session.remoteParticipantId,
            instanceId: enemy.instanceId
          }
        ]
      })
    )
    expect(session.getState().pendingCardChoice).toBeUndefined()
    expect(player().mana.available).toBe(4)
    expect(internal.pendingEffectTarget).toBeNull()
    await Promise.resolve()
  })
})

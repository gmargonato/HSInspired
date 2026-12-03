import { countBoardMinions, isPermanentBoardObject } from '../rules/board-objects'
import { effectiveHeroCombatKeywords } from '../rules/hero-combat-keywords'
import {
  zombeastId,
  zombeastPoolCards,
  zombeastPoolOffers
} from '../../content/cards/zombeast'
import {
  applyCthunToCard,
  cthunEnchantment,
  cthunSnapshot,
  CTHUN_ID,
  EMPTY_CTHUN
} from '../cthun'
import { HistoryRecorder, historySnapshot } from '../history-recorder'
import {
  canPayCardCost,
  cardCostResource,
  cardPaymentCost
} from '../rules/card-cost-resource'
import {
  kazakusCostOptions,
  ingredientChoiceOptions,
  firstPotionIngredientChoice,
  potionIngredientOffers
} from '../kazakus-potion'
import {
  scaleSpellDamage,
  spellDamageBonus,
  spellDamageMultiplier
} from '../spell-damage'
import { runSummonAction, type SummonActionContext } from './summon-actions'
import { runManaAction, type ManaActionContext } from './mana-actions'
import { MAX_MANA, stringValue } from './effect-primitives'
import { EffectQueries } from './effect-queries'
import { heroPowerUseLimit } from './hero-power-use-limit'
import {
  isRecord,
  integer,
  clamp,
  cardDefinition,
  cardHasTrigger,
  isBattlecryBlock,
  entityKey,
  MAX_BOARD_SIZE
} from './effect-primitives'
import type {
  Mutable,
  DraftState,
  DraftPlayer,
  DraftMinion,
  DraftCard,
  EntityRef,
  SemanticEvent,
  EffectFrame
} from './effect-context'
import {
  asCardId,
  cardHasTribe,
  cardHasClass,
  CARD_CATALOG,
  CARD_KEYWORDS,
  CARD_TRIGGERS,
  GENERATED_CARD_DEFINITIONS,
  type CardAction,
  type CardDefinition,
  type CardEffectBlock,
  type CardEventType,
  type CardId,
  type CardKeyword,
  type CardSummonPlacement,
  type CardTrigger
} from '../../content/cards'
import { HERO_CATALOG } from '../../content/heroes'
import {
  BASIC_HERO_POWER_UPGRADES,
  HERO_POWER_CATALOG
} from '../../content/hero-powers'
import { createSeededRng, type DeterministicRng } from '../rng'
import type {
  CardPlayTargetRef,
  CardChoiceOption,
  CardPlayEffectPreview,
  AttackCharacterRef,
  BattlecryRepetitionStartedEvent,
  CombatStartedEvent,
  DeathBatchCompletedEvent,
  DeathBatchStartedEvent,
  EffectDomainEvent,
  CardReveal,
  DeckAddition,
  EffectTraceEntry,
  GraveyardMinion,
  MatchHistory,
  MatchLegality,
  MinionSummonedEvent,
  MinionCardMovement,
  OpeningCard,
  OpeningMatchEvent,
  OpeningMatchState,
  OpeningPlayerState,
  PendingCardChoice,
  PendingDiscoverContinuation,
  PendingDiscoverChoice,
  PendingCostModifier,
  PlayCardInput,
  HeroPowerTargetRef,
  RuntimeCostAdjustment,
  RuntimeAttachedEffect,
  RuntimeEnchantment,
  RuntimeEntityKind,
  RuntimeEntityReference,
  RuntimeGrantedTrigger,
  RuntimeZone,
  ScheduledEffect,
  SecretState,
  TriggerActivatedEvent
} from '../opening-match-types'
import type {
  PlayerHeroState,
  BoardMinion,
  BoardWeapon,
  ResolutionDiagnostic,
  CharacterCombatantResult
} from '../opening-match-types'
import type { PlayerId } from '../match-types'
import {
  UnsupportedEffectCapabilityError,
  inspectCardCapabilities,
  runtimeCapabilityKeys
} from './capability'
import { insertCardIntoPlayer, removeCardFromPlayer } from '../rules/zone-state'
import { assertOpeningMatchInvariants } from '../rules/invariants'
import { hasJainaElementalLifesteal } from '../rules/minion-abilities'
import {
  boardMinionAttacksUsed,
  effectiveBoardMinionKeywords,
  hasBoardMinionEntryExhaustion
} from '../rules/minion-attack-state'
import type { ResolutionCorrelation, TriggerEventContract } from '../contracts'
import {
  DEFAULT_RESOLUTION_BUDGET,
  ResolutionQueue,
  ResolutionQueueBudgetError,
  type ResolutionQueueKind
} from './resolution-queue'

const MAX_HAND_SIZE = 10
const MAX_RESOLUTION_STEPS = DEFAULT_RESOLUTION_BUDGET
const WEAPON_ATTACK_COST_REPLACEMENT = 'weapon-attack-instead-of-durability'

/** Opening-only Quests cannot be played meaningfully from a generated hand. */
function isGeneratableCard(card: CardDefinition): boolean {
  return card.type !== 'Spell' || !card.quest
}

export interface EffectRuntimeOptions {
  readonly state: OpeningMatchState
  readonly rng?: DeterministicRng
  readonly participantId: PlayerId
  readonly cardInstanceId: string
  readonly position?: number
  readonly targets?: readonly CardPlayTargetRef[]
  readonly choice?: number
  /** Defers an explicitly after-placement Choice instead of selecting a branch now. */
  readonly deferChoice?: boolean
  readonly nextEntityOrdinal?: number
  readonly recordTrace?: boolean
}

export interface PendingCardChoiceRuntimeOptions {
  readonly targets?: readonly CardPlayTargetRef[]
  readonly state: OpeningMatchState
  readonly rng?: DeterministicRng
  readonly participantId: PlayerId
  readonly sourceCardInstanceId: string
  readonly choice: number
  readonly nextEntityOrdinal?: number
  readonly recordTrace?: boolean
}

export interface PendingDiscoverRuntimeOptions {
  readonly state: OpeningMatchState
  readonly rng?: DeterministicRng
  readonly participantId: PlayerId
  readonly cardInstanceId: string
  readonly nextEntityOrdinal?: number
  readonly recordTrace?: boolean
}

export interface AttackRuntimeOptions {
  readonly state: OpeningMatchState
  readonly rng?: DeterministicRng
  readonly participantId: PlayerId
  readonly attacker: AttackCharacterRef
  readonly defender: AttackCharacterRef
  readonly legacyMinionEvent?: boolean
  readonly nextEntityOrdinal?: number
  readonly recordTrace?: boolean
}

export interface BoardObjectRuntimeOptions {
  readonly state: OpeningMatchState
  readonly rng?: DeterministicRng
  readonly participantId: PlayerId
  readonly boardObjectInstanceId: string
  readonly cardInstanceId: string
  readonly nextEntityOrdinal?: number
  readonly recordTrace?: boolean
}

export interface CardTradeRuntimeOptions {
  readonly state: OpeningMatchState
  readonly rng?: DeterministicRng
  readonly participantId: PlayerId
  readonly cardInstanceId: string
  readonly nextEntityOrdinal?: number
  readonly recordTrace?: boolean
}

export interface HeroPowerRuntimeOptions {
  readonly state: OpeningMatchState
  readonly rng?: DeterministicRng
  readonly participantId: PlayerId
  readonly target?: HeroPowerTargetRef
  readonly choice?: number
  readonly nextEntityOrdinal?: number
  readonly recordTrace?: boolean
}

export interface TurnTransitionRuntimeOptions {
  readonly state: OpeningMatchState
  readonly rng?: DeterministicRng
  readonly participantId: PlayerId
  readonly nextEntityOrdinal?: number
  readonly recordTrace?: boolean
}

export interface EffectResolutionSuccess {
  readonly accepted: true
  readonly state: OpeningMatchState
  readonly events: readonly OpeningMatchEvent[]
  readonly trace: readonly EffectTraceEntry[]
  readonly nextEntityOrdinal: number
  readonly triggerEvents: readonly TriggerEventContract[]
}

export interface EffectResolutionFailure {
  readonly accepted: false
  readonly code:
    | 'missing-input'
    | 'extra-input'
    | 'duplicate-target'
    | 'stale-target'
    | 'wrong-zone'
    | 'wrong-controller'
    | 'illegal-target'
    | 'immune-target'
    | 'insufficient-mana'
    | 'board-full'
    | 'invalid-position'
    | 'unsupported-effect'
    | 'resolution-failed'
    | 'resolution-budget-exhausted'
    | 'invalid-target'
    | 'invalid-attacker'
    | 'minion-cannot-attack'
    | 'hero-cannot-attack'
    | 'hero-power-unavailable'
  readonly message: string
  readonly state: OpeningMatchState
  readonly events: readonly []
  readonly trace: readonly EffectTraceEntry[]
  readonly nextEntityOrdinal: number
  readonly triggerEvents: readonly TriggerEventContract[]
  readonly diagnostic: {
    readonly code:
      'unsupported-capability' | 'resolution-budget-exhausted' | 'resolution-failed'
    readonly message: string
    readonly sourceCardId: CardId | null
    readonly actionPath: string
    readonly recentQueue: readonly string[]
  }
}

export type EffectResolutionResult = EffectResolutionSuccess | EffectResolutionFailure

export class ResolutionBudgetError extends Error {
  readonly frame: EffectFrame | null

  constructor(message: string, frame: EffectFrame | null) {
    super(message)
    this.name = 'ResolutionBudgetError'
    this.frame = frame
  }
}

class ResolutionInputError extends Error {
  readonly code:
    | 'missing-input'
    | 'extra-input'
    | 'duplicate-target'
    | 'stale-target'
    | 'wrong-zone'
    | 'wrong-controller'
    | 'illegal-target'
    | 'immune-target'
    | 'insufficient-mana'
    | 'board-full'
    | 'invalid-position'
    | 'resolution-failed'
    | 'invalid-target'
    | 'invalid-attacker'
    | 'minion-cannot-attack'
    | 'hero-cannot-attack'
    | 'hero-power-unavailable'
  readonly actionPath: string

  constructor(
    code: ResolutionInputError['code'],
    message: string,
    actionPath = 'play-card.input'
  ) {
    super(message)
    this.name = 'ResolutionInputError'
    this.code = code
    this.actionPath = actionPath
  }
}

function clonePlain<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => clonePlain(entry)) as T
  if (!isRecord(value)) return value
  const result: Record<string, unknown> = {}
  for (const [key, nested] of Object.entries(value)) result[key] = clonePlain(nested)
  return result as T
}

function copyPlainArray<T>(value: readonly T[]): T[] {
  return value.map((entry) => clonePlain(entry))
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * Hearthstone raises current Health with maximum Health, but a maximum reduction
 * only clamps current Health when it no longer fits under the new maximum.
 */
function healthAfterMaximumChange(
  currentHealth: number,
  previousMaximum: number,
  nextMaximum: number
): number {
  if (nextMaximum > previousMaximum)
    return clamp(currentHealth + nextMaximum - previousMaximum, 0, nextMaximum)
  return clamp(currentHealth, 0, nextMaximum)
}

function createHistory(): MatchHistory {
  return {
    cardsPlayedThisTurn: [],
    cardsCastThisTurn: [],
    cardsDrawnThisTurn: [],
    minionsSummonedThisTurn: [],
    minionsDiedThisTurn: [],
    damageDealtThisTurn: 0,
    damageTakenThisTurn: 0,
    healingThisTurn: 0,
    armorGainedThisTurn: 0,
    cardsPlayedThisGame: [],
    spellsCastThisGameByPlayer: {},
    totemsSummonedThisGameByPlayer: {},
    secretsPlayedThisGameByPlayer: {},
    cardsDiedThisGame: [],
    cardsDiscardedThisGameByPlayer: {},
    overloadedManaThisGameByPlayer: {},
    offClassCardsAddedToHandThisGameByPlayer: {},
    beastsSummonedByPlayer: {},
    heroPowersUsedByPlayer: {}
  }
}

function historyOf(state: DraftState): Mutable<MatchHistory> {
  return (
    state.history ? clonePlain(state.history) : createHistory()
  ) as Mutable<MatchHistory>
}

function attacksPerTurnForKeywords(keywords: ReadonlySet<CardKeyword>): number {
  if (keywords.has('mega-windfury')) return 4
  return keywords.has('windfury') ? 2 : 1
}

function isMindControlSpell(card: CardDefinition): boolean {
  return (
    card.type === 'Spell' &&
    card.effects.some(
      (effect) =>
        effect.trigger === 'cast' &&
        (effect.actions ?? []).some((action) => action.action === 'take-control')
    )
  )
}

function isDiscoverSummonSpell(card: CardDefinition): boolean {
  if (card.type !== 'Spell') return false
  const actions = card.effects
    .filter((effect) => effect.trigger === 'cast')
    .flatMap((effect) => effect.actions ?? [])
  return (
    actions.length === 1 &&
    actions[0].action === 'discover' &&
    actions[0].destination === 'board' &&
    actions[0].player === 'self'
  )
}

function sourceCardId(source: EntityRef | null): CardId | null {
  return source?.cardId ?? null
}

function eventController(event: SemanticEvent): PlayerId | null {
  if (
    event.type === 'character-attacked' ||
    event.type === 'hero-attacked' ||
    event.type === 'hero-damaged' ||
    event.type === 'hero-would-die' ||
    event.type === 'friendly-minion-attacked'
  )
    return (
      event.targetControllerId ??
      event.target?.participantId ??
      event.controllerId ??
      event.source?.participantId ??
      null
    )
  return event.controllerId ?? event.source?.participantId ?? null
}

function triggerEventType(trigger: CardTrigger): CardEventType | null {
  switch (trigger) {
    case 'on-attack':
      return 'character-attacked'
    case 'inspire':
      return 'hero-power-used'
    case 'on-card-played':
      return 'card-played'
    case 'on-cast':
      return 'spell-cast'
    case 'on-damage':
      return 'damage-dealt'
    case 'on-death':
      return 'minion-died'
    case 'on-draw':
      return null
    case 'on-divine-shield-lost':
      return 'divine-shield-lost'
    case 'on-freeze':
      return 'minion-frozen'
    case 'on-discard':
      return 'card-discarded'
    case 'on-equip':
      return 'weapon-equipped'
    case 'on-gain-armor':
      return null
    case 'on-heal':
      return 'health-restored'
    case 'on-overload':
      return 'overload-applied'
    case 'on-play':
      return 'card-played'
    case 'on-secret-played':
      return 'secret-played'
    case 'on-secret-revealed':
      return 'secret-revealed'
    case 'on-summon':
      return 'minion-summoned'
    default:
      return null
  }
}

function cloneFrame(frame: EffectFrame, actionPath: string): EffectFrame {
  return {
    ...frame,
    lastEvent: frame.lastEvent,
    chosenTargets: frame.chosenTargets.map((target) => ({ ...target })),
    targetContext: frame.targetContext,
    lastActionTarget: frame.lastActionTarget,
    preserved: new Map(
      [...frame.preserved.entries()].map(([key, targets]) => [
        key,
        targets.map((target) => ({ ...target }))
      ])
    ),
    stored: new Map(
      [...frame.stored.entries()].map(([key, targets]) => [
        key,
        targets.map((target) => ({ ...target }))
      ])
    ),
    storedValues: new Map(frame.storedValues),
    actionPath,
    choiceIndex: frame.choiceIndex,
    selectedTargetCursor: 0,
    damageDealt: 0,
    lastDamageAmount: frame.lastDamageAmount,
    removedKeywordCount: 0,
    addedCards: [],
    drawnCards: [],
    randomDamageExcluded: new Set(),
    continuous: frame.continuous,
    skipLifesteal: frame.skipLifesteal
  }
}

function publicTarget(value: EntityRef): CardPlayTargetRef | null {
  if (value.kind === 'hero') return { kind: 'hero', participantId: value.participantId }
  if (value.kind === 'minion')
    return {
      kind: 'minion',
      participantId: value.participantId,
      instanceId: value.instanceId
    }
  if (value.kind === 'weapon')
    return {
      kind: 'weapon',
      participantId: value.participantId,
      instanceId: value.instanceId
    }
  if (value.kind === 'card')
    return {
      kind: 'card',
      participantId: value.participantId,
      instanceId: value.instanceId,
      cardId: value.cardId,
      zone: ['deck', 'hand', 'revealed', 'discarded'].includes(value.zone)
        ? (value.zone as 'deck' | 'hand' | 'revealed' | 'discarded')
        : undefined
    }
  if (value.kind === 'secret')
    return {
      kind: 'secret',
      participantId: value.participantId,
      instanceId: value.instanceId
    }
  return null
}

function makeEffectEvent(
  revision: number,
  frame: EffectFrame,
  action: string,
  actionPath: string,
  eventType?: CardEventType,
  data?: Readonly<Record<string, unknown>>
): EffectDomainEvent {
  return {
    type: 'effect-resolved',
    ...(action === 'summon' && frame.summonGroupId
      ? { summonGroupId: frame.summonGroupId }
      : {}),
    revision,
    sourceInstanceId: frame.source.instanceId,
    sourceCardId: frame.sourceCardId,
    controllerId: frame.controllerId,
    correlation: frame.correlation,
    action,
    actionPath,
    ...(eventType ? { eventType } : {}),
    ...(data ? { data: clonePlain(data) } : {})
  }
}

function collectTargetSelectors(
  value: unknown,
  path: string,
  result: {
    selector: Readonly<Record<string, unknown>>
    path: string
    optional?: boolean
  }[],
  choiceIndex?: number
): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      collectTargetSelectors(entry, `${path}[${index}]`, result, choiceIndex)
    )
    return
  }
  if (!isRecord(value)) return
  if (value.action === 'choose-effect') return
  const choice = value.choice
  if (isRecord(choice) && Array.isArray(choice.options) && choiceIndex !== undefined) {
    if (choiceIndex === -1) {
      choice.options.forEach((option, index) =>
        collectTargetSelectors(option, `${path}.choice[${index}]`, result, choiceIndex)
      )
    } else {
      const option = choice.options[choiceIndex]
      if (option !== undefined)
        collectTargetSelectors(
          option,
          `${path}.choice[${choiceIndex}]`,
          result,
          choiceIndex
        )
    }
  }
  if (value.selection === 'chosen' || value.selection === 'chosen-and-adjacent')
    result.push({ selector: value, path })
  for (const [key, nested] of Object.entries(value)) {
    if (key === 'choice') continue
    if (
      key === 'target' &&
      value.allowEmptyTargets === true &&
      isRecord(nested) &&
      (nested.selection === 'chosen' || nested.selection === 'chosen-and-adjacent')
    ) {
      result.push({ selector: nested, path: `${path}.target`, optional: true })
      continue
    }
    collectTargetSelectors(nested, `${path}.${key}`, result, choiceIndex)
  }
}

function collectChoiceOptions(value: unknown): readonly unknown[] | null {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const options = collectChoiceOptions(entry)
      if (options) return options
    }
    return null
  }
  if (!isRecord(value)) return null
  if (isRecord(value.choice) && Array.isArray(value.choice.options))
    return value.choice.options
  for (const nested of Object.values(value)) {
    const options = collectChoiceOptions(nested)
    if (options) return options
  }
  return null
}

function collectSelectedEffectActions(
  value: unknown,
  choiceIndex: number | undefined,
  result: Readonly<Record<string, unknown>>[]
): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectSelectedEffectActions(entry, choiceIndex, result)
    return
  }
  if (!isRecord(value)) return
  if (typeof value.action === 'string') result.push(value)
  const choice = value.choice
  if (isRecord(choice) && Array.isArray(choice.options) && choiceIndex !== undefined) {
    if (choiceIndex === -1) {
      for (const option of choice.options)
        collectSelectedEffectActions(option, choiceIndex, result)
    } else {
      const option = choice.options[choiceIndex]
      if (option !== undefined)
        collectSelectedEffectActions(option, choiceIndex, result)
    }
  }
  for (const [key, nested] of Object.entries(value)) {
    if (key === 'choice' || key === 'target' || key === 'source') continue
    collectSelectedEffectActions(nested, choiceIndex, result)
  }
}

/**
 * The shared declarative effect interpreter. It owns selection, value evaluation,
 * action ordering, semantic trigger facts, checkpoint processing, and rollback-ready
 * draft state. It deliberately has no renderer or platform dependencies.
 */
export class EffectRuntime {
  readonly queries: EffectQueries
  private readonly summonContext: SummonActionContext
  private readonly manaContext: ManaActionContext
  private readonly initialState: OpeningMatchState
  private readonly draft: DraftState
  private readonly events: OpeningMatchEvent[] = []
  private readonly trace: EffectTraceEntry[] = []
  private readonly recordTrace: boolean
  private readonly resolutionQueue = new ResolutionQueue()
  private readonly resolutionId: string
  private readonly triggerEvents: TriggerEventContract[] = []
  private readonly firedTriggers = new Set<string>()
  private readonly deadSources = new Map<
    string,
    {
      readonly source: EntityRef
      readonly blocks: readonly CardEffectBlock[]
      readonly position?: number
      readonly boardOrder?: readonly string[]
      readonly playOrder?: number
      readonly weapon?: BoardWeapon
    }
  >()
  private readonly pendingWeaponDeaths = new Map<
    string,
    {
      readonly source: EntityRef
      readonly blocks: readonly CardEffectBlock[]
      readonly playOrder?: number
      readonly weapon: BoardWeapon
    }
  >()
  /** Latest weapon destroyed for each player during this atomic resolution. */
  private readonly destroyedWeaponSnapshots = new Map<PlayerId, BoardWeapon>()
  private readonly rng: DeterministicRng
  private readonly rngSnapshot: unknown
  private nextEntityOrdinal: number
  private semanticSequence = 0
  private vfxSequence = 0
  private readonly resolvedHorsemenPlayers = new Set<PlayerId>()
  private activeVfxGroup: {
    id: string
    frame: EffectFrame
    paths: readonly string[]
  } | null = null
  private presentationSequence = 0
  private combatSequence = 0
  private activeFrame: EffectFrame | null = null
  private readonly activeTriggerIds: string[] = []
  private historyRecorder: HistoryRecorder | null = null
  private automaticChoiceDepth = 0
  private deathBatchSequence = 0
  private deathResolutionDepth = 0
  private effectPhaseDepth = 0
  private pendingDamageConsequences:
    ({ event: SemanticEvent; frame: EffectFrame | null } | (() => void))[] | null = null
  private deriving = false

  constructor(
    state: OpeningMatchState,
    rng: DeterministicRng = createSeededRng(),
    nextEntityOrdinal = state.nextEntityOrdinal ?? 0,
    recordTrace = true
  ) {
    this.initialState = clonePlain(state) as OpeningMatchState
    this.resolutionId = `resolution:${state.revision + 1}`
    this.draft = clonePlain(state) as unknown as DraftState
    this.rng = rng
    this.rngSnapshot = rng.snapshot()
    this.nextEntityOrdinal = nextEntityOrdinal
    this.recordTrace = recordTrace
    this.draft.pendingResolution = true
    this.draft.history = historyOf(this.draft)
    this.queries = new EffectQueries({
      draft: this.draft,
      rng: this.rng,
      destroyedWeaponSnapshots: this.destroyedWeaponSnapshots,
      playerIndex: this.playerIndex.bind(this),
      entityCard: this.entityCard.bind(this),
      currentMinion: this.currentMinion.bind(this),
      currentCard: this.currentCard.bind(this),
      player: this.player.bind(this),
      costForEntity: this.costForEntity.bind(this),
      hasKeyword: this.hasKeyword.bind(this),
      readMaximumHealth: this.readMaximumHealth.bind(this),
      readAttack: this.readAttack.bind(this),
      allEntities: this.allEntities.bind(this),
      step: this.step.bind(this),
      sourcePlayer: this.sourcePlayer.bind(this),
      isFrozen: this.isFrozen.bind(this),
      frameFor: this.frameFor.bind(this)
    })
    this.summonContext = {
      rng: this.rng,
      queries: this.queries,
      actionCardId: this.actionCardId.bind(this),
      storedSummonController: this.readSourceStoredControllerId.bind(this),
      actionTargets: this.actionTargets.bind(this),
      sourceEntities: this.sourceEntities.bind(this),
      currentMinion: this.currentMinion.bind(this),
      summonPosition: this.summonPosition.bind(this),
      createMinion: (
        participantId,
        cardId,
        frame,
        path,
        sourceInstanceId,
        position,
        copyFrom,
        modifications
      ) =>
        this.createMinion(
          participantId,
          cardId,
          frame,
          path,
          sourceInstanceId,
          position,
          copyFrom,
          undefined,
          false,
          modifications
        )
    }
    this.manaContext = {
      player: this.player.bind(this),
      targetPlayers: this.targetPlayers.bind(this),
      evaluate: this.queries.evaluate.bind(this.queries),
      emit: this.emit.bind(this),
      emitSemantic: this.emitSemantic.bind(this)
    }
    this.recomputeContinuousEffects()
  }

  select(selector: unknown, frame: EffectFrame): readonly EntityRef[] {
    return this.queries.select(selector, frame)
  }

  evaluate(value: unknown, frame: EffectFrame, allowFull = false): number {
    return this.queries.evaluate(value, frame, allowFull)
  }

  private get revision(): number {
    return this.draft.revision + 1
  }

  private step(path: string, kind: ResolutionQueueKind = 'action'): number {
    try {
      return this.resolutionQueue.record(path, kind)
    } catch (error) {
      if (error instanceof ResolutionQueueBudgetError)
        throw new ResolutionBudgetError(error.message, this.activeFrame)
      throw error
    }
  }

  private executeQueued<T>(
    path: string,
    task: () => T,
    kind: ResolutionQueueKind = 'action'
  ): T {
    try {
      return this.resolutionQueue.execute(path, task, kind)
    } catch (error) {
      if (error instanceof ResolutionQueueBudgetError)
        throw new ResolutionBudgetError(error.message, this.activeFrame)
      throw error
    }
  }

  private correlationFor(queueSequence?: number): ResolutionCorrelation {
    const activeSequence = this.resolutionQueue.currentSequence
    return {
      resolutionId: this.resolutionId,
      queueSequence: queueSequence ?? activeSequence ?? 0,
      parentQueueSequence: activeSequence
    }
  }

  private allocateId(prefix: string): string {
    const id = `${prefix}:${this.nextEntityOrdinal}`
    this.nextEntityOrdinal += 1
    return id
  }

  private players(): DraftPlayer[] {
    return this.draft.players as DraftPlayer[]
  }

  private playerIndex(participantId: PlayerId): 0 | 1 {
    if (this.draft.players[0].participantId === participantId) return 0
    if (this.draft.players[1].participantId === participantId) return 1
    throw new Error(`Unknown participant ${participantId}.`)
  }

  private player(participantId: PlayerId): DraftPlayer {
    return this.players()[this.playerIndex(participantId)]
  }

  private sourcePlayer(frame: EffectFrame): DraftPlayer {
    return this.player(frame.controllerId)
  }

  /** Attach a single batch to its last outcome without creating extra history. */
  private annotateDeckAddition(
    frame: EffectFrame,
    path: string,
    participantId: PlayerId,
    cards: DeckAddition['cards'],
    sourceInstanceId = frame.source.instanceId
  ): void {
    if (this.deriving || cards.length === 0) return
    for (let index = this.events.length - 1; index >= 0; index--) {
      const event = this.events[index]!
      if (
        event.type === 'effect-resolved' &&
        event.sourceInstanceId === frame.source.instanceId &&
        (event.actionPath === path || event.actionPath.startsWith(path + '.'))
      ) {
        this.events[index] = {
          ...event,
          deckAddition: clonePlain({
            id: `${this.resolutionId}:${index}`,
            participantId,
            sourceInstanceId,
            cards
          })
        }
        return
      }
    }
  }

  private actionVfxGroupId(frame: EffectFrame, actionPath: string): string | undefined {
    const group = this.activeVfxGroup
    if (
      group?.frame === frame &&
      group.paths.some(
        (path) => actionPath === path || actionPath.startsWith(path + '.')
      )
    )
      return group.id
    return undefined
  }

  private emit(
    frame: EffectFrame,
    action: string,
    actionPath: string,
    data?: Readonly<Record<string, unknown>>,
    cardMovement?: MinionCardMovement,
    cardReveal?: CardReveal,
    deckToSecret?: EffectDomainEvent['deckToSecret']
  ): void {
    if (this.deriving) return
    const directVfx =
      action === 'damage' ||
      action === 'destroy' ||
      action === 'freeze' ||
      action === 'restore'
        ? this.actionVfxGroupId(frame, actionPath)
        : undefined
    const vfxGroupId =
      directVfx ??
      (action === 'freeze' && frame.event?.target?.instanceId === data?.target
        ? frame.event?.vfxGroupId
        : undefined)
    this.events.push({
      ...makeEffectEvent(
        this.revision,
        frame,
        action,
        actionPath,
        frame.event?.type,
        data
      ),
      ...(vfxGroupId ? { vfxGroupId } : {}),
      ...(cardMovement ? { cardMovement: clonePlain(cardMovement) } : {}),
      ...(cardReveal ? { cardReveal: clonePlain(cardReveal) } : {}),
      ...(deckToSecret ? { deckToSecret: clonePlain(deckToSecret) } : {})
    })
    const history = actionPath.endsWith('.fatigue')
      ? null
      : this.historyRecorder?.capture(
          this.draft as unknown as OpeningMatchState,
          {
            sourceId: frame.source.instanceId,
            cardId: frame.sourceCardId,
            participantId: frame.controllerId,
            causeId: this.activeTriggerIds.at(-1) ?? `${this.resolutionId}:root`,
            parentActionId: `${this.resolutionId}:root`
          },
          action,
          data
        )
    if (history)
      // Keep the recorder's event identity: aura checkpoints settle its outcomes.
      this.events.push(
        Object.assign(
          history,
          action === 'summon' && frame.summonGroupId
            ? { summonGroupId: frame.summonGroupId }
            : {}
        )
      )
    for (const revealed of cardReveal?.cards ?? []) {
      const fact = this.historyRecorder?.capture(
        this.draft as unknown as OpeningMatchState,
        {
          sourceId: frame.source.instanceId,
          cardId: frame.sourceCardId,
          participantId: frame.controllerId,
          causeId: this.activeTriggerIds.at(-1) ?? `${this.resolutionId}:root`,
          parentActionId: `${this.resolutionId}:root`
        },
        'reveal',
        {
          instanceId: revealed.card.instanceId,
          participantId: revealed.participantId,
          snapshot: {
            ...revealed.card,
            id: revealed.card.instanceId,
            participantId: revealed.participantId,
            kind: 'card',
            zone: revealed.origin,
            publicIdentity: true
          },
          revealGroupId: cardReveal!.id,
          revealComparison: !!cardReveal!.comparison
        }
      )
      if (fact) this.events.push(fact)
    }
    if (this.recordTrace)
      this.trace.push({
        revision: this.revision,
        sourceInstanceId: frame.source.instanceId,
        sourceCardId: frame.sourceCardId,
        correlation: frame.correlation,
        actionPath,
        ...(frame.event ? { eventType: frame.event.type } : {}),
        publicEventType: 'effect-resolved'
      })
  }

  /** Only authored VFX keys create cues; this never chooses a visual from gameplay. */
  private withActionVfx(
    frame: EffectFrame,
    entries: readonly {
      action: Record<string, unknown>
      path: string
      targets: readonly EntityRef[]
    }[],
    resolve: () => void,
    sourceInstanceIds?: readonly string[]
  ): void {
    const configured = entries.filter((entry) => typeof entry.action.vfx === 'string')
    const visuals = new Map<string, string[]>()
    for (const entry of configured) {
      const targets = entry.targets
        .filter(
          (target) =>
            target.kind === 'hero' ||
            (target.kind === 'minion' &&
              target.zone === 'board' &&
              !this.currentMinion(target)?.dormant)
        )
        .map((target) => target.instanceId)
      if (targets.length) {
        const key = entry.action.vfx as string
        visuals.set(key, [...(visuals.get(key) ?? []), ...targets])
      }
    }
    if (this.deriving || !visuals.size) {
      resolve()
      return
    }
    const groupId = this.resolutionId + ':vfx:' + this.vfxSequence++
    const cues = [...visuals].map(([vfxId, targetInstanceIds]) => ({
      vfxId,
      targetInstanceIds
    }))
    const first = cues[0]!
    const cueIndex = this.events.length
    this.events.push({
      type: 'effect-vfx-started',
      ...first,
      targetInstanceId: first.targetInstanceIds[0],
      ...(cues.length > 1 ? { visuals: cues } : {}),
      sourceInstanceId: frame.source.instanceId,
      ...(sourceInstanceIds ? { sourceInstanceIds } : {}),
      controllerId: frame.controllerId,
      origin: frame.isHeroPower ? 'hero-power' : 'source',
      actionPath: configured[0]!.path,
      vfxGroupId: groupId,
      correlation: frame.correlation
    })
    const previous = this.activeVfxGroup
    this.activeVfxGroup = {
      id: groupId,
      frame,
      paths: configured.map((entry) => entry.path)
    }
    try {
      resolve()
      // Use actual outcomes so redirects and selective clears cannot animate a bystander.
      const outcomes = this.events
        .slice(cueIndex + 1)
        .filter(
          (event): event is EffectDomainEvent =>
            event.type === 'effect-resolved' && event.vfxGroupId === groupId
        )
      const resolved = cues
        .map((cue) => ({
          ...cue,
          targetInstanceIds: outcomes.flatMap((outcome) =>
            typeof outcome.data?.target === 'string' &&
            (outcome.action !== 'restore' ||
              (!outcome.data.replaced &&
                Number(outcome.data.displayAmount ?? outcome.data.amount) > 0)) &&
            configured.some(
              (entry) =>
                entry.action.vfx === cue.vfxId &&
                (outcome.actionPath === entry.path ||
                  outcome.actionPath.startsWith(entry.path + '.'))
            )
              ? [outcome.data.target]
              : []
          )
        }))
        .filter((cue) => cue.targetInstanceIds.length > 0)
      if (resolved.length) {
        this.events[cueIndex] = {
          ...(this.events[cueIndex] as Extract<
            OpeningMatchEvent,
            { type: 'effect-vfx-started' }
          >),
          ...resolved[0]!,
          targetInstanceId: resolved[0]!.targetInstanceIds[0],
          visuals: resolved.length > 1 ? resolved : undefined
        }
      } else this.events.splice(cueIndex, 1)
    } finally {
      this.activeVfxGroup = previous
    }
  }

  /** Records one concrete trigger frame before any of its consequences run. */
  private emitTriggerActivated(
    frame: EffectFrame,
    trigger: CardTrigger
  ): TriggerActivatedEvent | null {
    const event = frame.event
    if (!event) return null
    const activationId = `${this.resolutionId}:trigger:${this.presentationSequence++}`
    this.historyRecorder?.beginCause(
      this.draft as unknown as OpeningMatchState,
      activationId,
      frame.controllerId,
      frame.source.instanceId,
      frame.sourceCardId
    )
    const activation: TriggerActivatedEvent = {
      type: 'trigger-activated',
      activationId,
      parentActivationId:
        this.activeTriggerIds[this.activeTriggerIds.length - 1] ?? null,
      eventSequence: event.sequence,
      eventType: event.type,
      participantId: frame.controllerId,
      source: {
        instanceId: frame.source.instanceId,
        kind: frame.source.kind,
        // Hand cards and Secrets can still be hidden from the opponent. The
        // activation cue preserves queue parentage, but never leaks their id.
        cardId:
          frame.source.kind === 'secret' || frame.source.kind === 'card'
            ? null
            : frame.sourceCardId
      },
      trigger,
      correlation: frame.correlation
    }
    this.events.push(activation)
    return activation
  }

  private historyUpdate(update: (history: Mutable<MatchHistory>) => void): void {
    const history = historyOf(this.draft)
    update(history)
    this.draft.history = history
  }

  findEntity(instanceId: string, preferredParticipant?: PlayerId): EntityRef | null {
    const order = preferredParticipant
      ? [
          this.playerIndex(preferredParticipant),
          this.playerIndex(preferredParticipant) === 0 ? 1 : 0
        ]
      : [0, 1]
    for (const index of order) {
      const player = this.draft.players[index]
      const card = [
        ...player.hand,
        ...player.deck,
        ...(player.revealedCards ?? [])
      ].find((candidate) => candidate.instanceId === instanceId)
      if (card) {
        return {
          instanceId,
          kind: 'card',
          participantId: player.participantId,
          zone:
            card.zone === 'deck'
              ? 'deck'
              : card.zone === 'revealed'
                ? 'revealed'
                : 'hand',
          cardId: card.cardId
        }
      }
      const minion = player.board.find(
        (candidate) => candidate.instanceId === instanceId
      )
      if (minion) {
        return {
          instanceId,
          kind: 'minion',
          participantId: player.participantId,
          zone: 'board',
          cardId: minion.cardId
        }
      }
      if (player.weapon?.instanceId === instanceId) {
        return {
          instanceId,
          kind: 'weapon',
          participantId: player.participantId,
          zone: 'weapon',
          cardId: player.weapon.cardId
        }
      }
      const secret = (player.secrets ?? []).find(
        (candidate) => candidate.instanceId === instanceId
      )
      if (secret) {
        return {
          instanceId,
          kind: 'secret',
          participantId: player.participantId,
          zone: 'secret',
          cardId: secret.cardId
        }
      }
    }
    for (const player of this.draft.players) {
      if (`${player.participantId}:hero` === instanceId)
        return {
          instanceId,
          kind: 'hero',
          participantId: player.participantId,
          zone: 'hero'
        }
      if (`${player.participantId}:hero-power` === instanceId)
        return {
          instanceId,
          kind: 'hero-power',
          participantId: player.participantId,
          zone: 'hero-power'
        }
      const graveyardEntry = (player.graveyard ?? []).find(
        (entry) => entry.minion.instanceId === instanceId
      )
      if (graveyardEntry) {
        return {
          instanceId,
          kind: 'minion',
          participantId: player.participantId,
          zone: 'graveyard',
          cardId: graveyardEntry.minion.cardId
        }
      }
    }
    return null
  }

  private sourceIsInPlay(instanceId: string): boolean {
    const source = this.findEntity(instanceId)
    return (
      source?.zone === 'board' ||
      source?.zone === 'weapon' ||
      source?.zone === 'hero' ||
      source?.zone === 'hero-power' ||
      source?.zone === 'secret'
    )
  }

  private sourceIsEquipped(instanceId: string): boolean {
    return this.draft.players.some((player) => player.weapon?.instanceId === instanceId)
  }

  private currentCard(ref: EntityRef): DraftCard | null {
    if (ref.kind !== 'card') return null
    const player = this.player(ref.participantId)
    return ([...player.hand, ...player.deck, ...(player.revealedCards ?? [])].find(
      (card) => card.instanceId === ref.instanceId
    ) ?? null) as DraftCard | null
  }

  private currentMinion(ref: EntityRef): DraftMinion | null {
    if (ref.kind !== 'minion') return null
    const player = this.player(ref.participantId)
    const board = player.board.find((minion) => minion.instanceId === ref.instanceId)
    if (board) return board as DraftMinion
    const graveyard = (player.graveyard ?? []).find(
      (entry) => entry.minion.instanceId === ref.instanceId
    )
    return graveyard?.minion ? (graveyard.minion as DraftMinion) : null
  }

  /** Returns the timestamp used to order simultaneous trigger queues. */
  private playOrderFor(ref: EntityRef): number | null {
    const dead = this.deadSources.get(ref.instanceId)
    if (dead?.source.kind === ref.kind) return dead.playOrder ?? null
    const pendingWeapon = this.pendingWeaponDeaths.get(ref.instanceId)
    if (pendingWeapon?.source.kind === ref.kind) return pendingWeapon.playOrder ?? null

    if (ref.kind === 'card') {
      const card = this.currentCard(ref)
      return card?.playOrder ?? card?.creationOrdinal ?? null
    }
    if (ref.kind === 'minion') {
      const minion = this.currentMinion(ref)
      return minion?.playOrder ?? minion?.creationOrdinal ?? null
    }
    if (ref.kind === 'weapon') {
      const weapon = this.player(ref.participantId).weapon
      if (weapon?.instanceId === ref.instanceId)
        return weapon.playOrder ?? weapon.creationOrdinal ?? null
      return (
        this.pendingWeaponDeaths.get(ref.instanceId)?.playOrder ??
        this.deadSources.get(ref.instanceId)?.playOrder ??
        null
      )
    }
    if (ref.kind === 'secret') {
      const secret = this.player(ref.participantId).secrets?.find(
        (candidate) => candidate.instanceId === ref.instanceId
      )
      return secret?.playOrder ?? secret?.creationOrdinal ?? null
    }
    return null
  }

  private entityCard(ref: EntityRef): CardDefinition | undefined {
    if (!ref.cardId) return undefined
    return cardDefinition(ref.cardId)
  }

  private persistentReference(ref: EntityRef): RuntimeEntityReference {
    let ownerId = ref.participantId
    let controllerId = ref.participantId
    if (ref.kind === 'card') {
      const card = this.currentCard(ref)
      ownerId = card?.ownerId ?? ownerId
      controllerId = card?.controllerId ?? controllerId
    } else if (ref.kind === 'minion') {
      const minion = this.currentMinion(ref)
      ownerId = minion?.ownerId ?? ownerId
      controllerId = minion?.controllerId ?? controllerId
    } else if (ref.kind === 'weapon') {
      const weapon = this.player(ref.participantId).weapon
      ownerId = weapon?.ownerId ?? ownerId
      controllerId = weapon?.controllerId ?? controllerId
    } else if (ref.kind === 'secret') {
      const secret = this.player(ref.participantId).secrets?.find(
        (candidate) => candidate.instanceId === ref.instanceId
      )
      ownerId = secret?.ownerId ?? ownerId
      controllerId = secret?.controllerId ?? controllerId
    }
    return { ...ref, ownerId, controllerId }
  }

  private fromPersistentReference(ref: RuntimeEntityReference): EntityRef {
    return {
      instanceId: ref.instanceId,
      kind: ref.kind,
      participantId: ref.controllerId,
      zone: ref.zone,
      ...(ref.kind === 'minion' ||
      ref.kind === 'card' ||
      ref.kind === 'weapon' ||
      ref.kind === 'secret'
        ? { cardId: this.findEntity(ref.instanceId, ref.controllerId)?.cardId }
        : {})
    }
  }

  private allEntities(): EntityRef[] {
    const result: EntityRef[] = []
    for (const player of this.draft.players) {
      for (const card of player.deck)
        result.push({
          instanceId: card.instanceId,
          kind: 'card',
          participantId: player.participantId,
          zone: 'deck',
          cardId: card.cardId
        })
      for (const card of player.hand)
        result.push({
          instanceId: card.instanceId,
          kind: 'card',
          participantId: player.participantId,
          zone: 'hand',
          cardId: card.cardId
        })
      for (const card of player.revealedCards ?? [])
        result.push({
          instanceId: card.instanceId,
          kind: 'card',
          participantId: player.participantId,
          zone: 'revealed',
          cardId: card.cardId
        })
      for (const minion of player.board)
        result.push({
          instanceId: minion.instanceId,
          kind: 'minion',
          participantId: player.participantId,
          zone: 'board',
          cardId: minion.cardId
        })
      result.push({
        instanceId: `${player.participantId}:hero`,
        kind: 'hero',
        participantId: player.participantId,
        zone: 'hero'
      })
      result.push({
        instanceId: `${player.participantId}:hero-power`,
        kind: 'hero-power',
        participantId: player.participantId,
        zone: 'hero-power'
      })
      if (player.weapon)
        result.push({
          instanceId: player.weapon.instanceId,
          kind: 'weapon',
          participantId: player.participantId,
          zone: 'weapon',
          cardId: player.weapon.cardId
        })
      for (const secret of player.secrets ?? [])
        result.push({
          instanceId: secret.instanceId,
          kind: 'secret',
          participantId: player.participantId,
          zone: 'secret',
          cardId: secret.cardId
        })
    }
    return result
  }

  private valueForStat(value: unknown, current: number, frame: EffectFrame): number {
    if (typeof value === 'number') return current + value
    if (isRecord(value)) {
      if (
        value.operation === undefined &&
        (value.reference === 'source.health' || value.reference === 'target.health')
      )
        return this.queries.evaluate(value, frame)
      if (value.operation === 'multiply') {
        const multiplier =
          typeof value.value === 'number'
            ? value.value
            : this.queries.evaluate(value, frame)
        return current * multiplier
      }
      if (value.operation === 'set') return this.queries.evaluate(value, frame)
      if (value.operation === 'subtract') {
        const amount =
          value.value === undefined && typeof value.reference === 'string'
            ? this.queries.numericReference(value.reference, frame)
            : value.value === undefined
              ? Math.abs(this.queries.evaluate(value, frame))
              : this.queries.evaluate(value.value, frame)
        return current - amount
      }
    }
    return current + this.queries.evaluate(value, frame)
  }

  private targetPlayers(
    action: Record<string, unknown>,
    frame: EffectFrame
  ): readonly PlayerId[] {
    const player = action.player
    if (player === 'each')
      return this.draft.players.map((candidate) => candidate.participantId)
    if (player === 'opponent') return [this.queries.otherPlayer(frame.controllerId)]
    if (player === 'turn-player')
      return this.draft.activePlayerId
        ? [this.draft.activePlayerId]
        : [frame.controllerId]
    if (
      typeof player === 'string' &&
      this.draft.players.some((candidate) => candidate.participantId === player)
    )
      return [player as PlayerId]
    return [frame.controllerId]
  }

  private renounceDarkness(frame: EffectFrame, path: string): void {
    const replacementOptions = Object.keys(BASIC_HERO_POWER_UPGRADES).flatMap(
      (powerId) => {
        const power = HERO_POWER_CATALOG.get(powerId)
        if (!power || power.classId === 'Warlock') return []
        const cards = CARD_CATALOG.all.filter(
          (card) =>
            cardHasClass(card, power.classId) &&
            card.collectible &&
            isGeneratableCard(card)
        )
        return cards.length > 0 ? [{ power, cards }] : []
      }
    )
    const selected =
      replacementOptions[Math.floor(this.rng.next() * replacementOptions.length)]
    if (!selected) return

    const player = this.player(frame.controllerId)
    let replacedCards = 0
    const replaceInZone = (
      zone: 'hand' | 'deck',
      cards: readonly DraftCard[]
    ): void => {
      for (const card of [...cards]) {
        if (!cardHasClass(cardDefinition(card.cardId), 'Warlock')) continue
        const replacement =
          selected.cards[Math.floor(this.rng.next() * selected.cards.length)]
        if (!replacement) continue
        this.updateCard(
          {
            instanceId: card.instanceId,
            kind: 'card',
            participantId: player.participantId,
            zone,
            cardId: card.cardId
          },
          (current) => {
            current.cardId = replacement.id
            current.baseCost = replacement.cost
            current.currentCost = Math.max(0, replacement.cost - 1)
            current.costAdjustments = []
            current.enchantments = []
          }
        )
        replacedCards += 1
      }
    }

    replaceInZone('hand', player.hand)
    replaceInZone('deck', player.deck)
    player.deckHasNoDuplicates =
      new Set(player.deck.map((card) => card.cardId)).size === player.deck.length

    const previousHeroPowerId = player.heroPower.id
    player.heroPower = {
      ...player.heroPower,
      id: selected.power.id,
      cost: player.heroPowerCostOverride ?? selected.power.cost,
      baseCost: selected.power.cost,
      targetType: selected.power.targeting,
      targetingGranted: selected.power.targeting,
      available: true,
      usesThisTurn: 0,
      effectOverride: undefined
    }
    this.events.push({
      type: 'hero-power-replaced',
      participantId: player.participantId,
      previousHeroPowerId,
      heroPowerId: selected.power.id,
      sourceInstanceId: frame.source.instanceId,
      sourceCardId: frame.sourceCardId
    })
    this.recomputeContinuousEffects()
    this.emit(frame, 'renounce-darkness', path, {
      class: selected.power.classId,
      replacedCards
    })
  }

  private actionTargets(
    action: Record<string, unknown>,
    frame: EffectFrame,
    actionPath?: string
  ): readonly EntityRef[] {
    if (action.target !== undefined)
      return this.queries
        .select(action.target, frame, actionPath)
        .filter((target) => !isPermanentBoardObject(this.currentMinion(target)))
    if (action.player !== undefined) {
      return this.targetPlayers(action, frame).map((participantId) => ({
        instanceId: `${participantId}:hero`,
        kind: 'hero',
        participantId,
        zone: 'hero'
      }))
    }
    return isPermanentBoardObject(this.currentMinion(frame.source))
      ? []
      : [frame.source]
  }

  private replaceEventReference(
    frame: EffectFrame,
    previous: EntityRef,
    next: EntityRef
  ): void {
    const replace = (event: SemanticEvent | null): void => {
      if (!event) return
      if (event.target && entityKey(event.target) === entityKey(previous)) {
        ;(event as Mutable<SemanticEvent>).target = next
      }
      if (event.source && entityKey(event.source) === entityKey(previous)) {
        ;(event as Mutable<SemanticEvent>).source = next
      }
    }
    replace(frame.event)
    if (frame.lastEvent !== frame.event) replace(frame.lastEvent)
  }

  private applyCardZones(player: DraftPlayer, updated: OpeningPlayerState): void {
    player.deck = updated.deck as DraftPlayer['deck']
    player.hand = updated.hand as DraftPlayer['hand']
    player.revealedCards = updated.revealedCards as DraftPlayer['revealedCards']
    player.discardedCards = updated.discardedCards as DraftPlayer['discardedCards']
    this.checkHandQuest(player)
  }

  private recordCardAddedToHand(participantId: PlayerId, cardId: CardId): void {
    const definition = cardDefinition(cardId)
    const player = this.player(participantId)
    const playerClass = HERO_CATALOG.get(player.heroId)?.classId
    if (!definition || definition.cardClass === 'Neutral') return
    this.historyUpdate((history) => {
      if (!cardHasClass(definition, playerClass ?? '')) {
        history.offClassCardsAddedToHandThisGameByPlayer = {
          ...(history.offClassCardsAddedToHandThisGameByPlayer ?? {}),
          [participantId]:
            (history.offClassCardsAddedToHandThisGameByPlayer?.[participantId] ?? 0) + 1
        }
      }
      if (!cardHasClass(definition, 'Rogue')) {
        history.nonRogueClassCardsAddedToHandThisGameByPlayer = {
          ...(history.nonRogueClassCardsAddedToHandThisGameByPlayer ?? {}),
          [participantId]:
            (history.nonRogueClassCardsAddedToHandThisGameByPlayer?.[participantId] ??
              0) + 1
        }
      }
    })
    this.recomputeContinuousEffects()
  }

  private replaceBoard(player: DraftPlayer, board: readonly BoardMinion[]): void {
    player.board = [...board] as DraftPlayer['board']
    const quest = player.quest
    if (
      quest?.goal === 'fill-board-turns' &&
      this.draft.activePlayerId === player.participantId &&
      player.board.length >= MAX_BOARD_SIZE &&
      quest.lastProgressTurn !== this.draft.turnNumber
    ) {
      quest.lastProgressTurn = this.draft.turnNumber
      this.advanceAdditionalQuest(player.participantId)
    }
  }

  private insertBoardMinion(
    player: DraftPlayer,
    minion: DraftMinion,
    index?: number
  ): number {
    const insertion =
      index === undefined ? player.board.length : clamp(index, 0, player.board.length)
    this.replaceBoard(player, [
      ...player.board.slice(0, insertion),
      minion,
      ...player.board.slice(insertion)
    ])
    return insertion
  }

  /**
   * Resolves Hearthstone-style placement for minions created by summon actions.
   * A minion source can place its own summons beside itself; all other sources
   * use the far-right insertion point unless the action supplies an override.
   * A default Deathrattle summon uses its source's remembered death position.
   */
  private summonPosition(
    frame: EffectFrame,
    participantId: PlayerId,
    placement: CardSummonPlacement | undefined,
    summonIndex: number
  ): number {
    const player = this.player(participantId)
    if (placement === 'far-right') return player.board.length
    const sourceIndex =
      frame.source.kind === 'minion' && frame.source.participantId === participantId
        ? player.board.findIndex(
            (minion) => minion.instanceId === frame.source.instanceId
          )
        : -1
    if (sourceIndex >= 0) {
      if (placement === 'alternating-around-source')
        return summonIndex % 2 === 0 ? sourceIndex + 1 : sourceIndex
      return sourceIndex + 1
    }
    if (placement === undefined && frame.source.kind === 'minion') {
      const deathPosition = this.deadSources.get(frame.source.instanceId)?.position
      if (deathPosition !== undefined)
        return clamp(deathPosition, 0, player.board.length)
    }
    return player.board.length
  }

  private takeBoardMinion(
    player: DraftPlayer,
    instanceId: string
  ): { readonly minion: DraftMinion; readonly index: number } | null {
    const index = player.board.findIndex(
      (candidate) => candidate.instanceId === instanceId
    )
    if (index < 0) return null
    const minion = player.board[index] as DraftMinion | undefined
    if (!minion || isPermanentBoardObject(minion)) return null
    this.replaceBoard(player, [
      ...player.board.slice(0, index),
      ...player.board.slice(index + 1)
    ])
    return { minion, index }
  }

  private replaceSecrets(player: DraftPlayer, secrets: readonly SecretState[]): void {
    player.secrets = [...secrets] as DraftPlayer['secrets']
  }

  private appendSecret(player: DraftPlayer, secret: SecretState): void {
    this.replaceSecrets(player, [...(player.secrets ?? []), secret])
  }

  private appendGraveyard(player: DraftPlayer, entry: GraveyardMinion): void {
    if (entry.minion.cardId === CTHUN_ID) player.cthunDied = true
    player.graveyard = [...(player.graveyard ?? []), entry] as DraftPlayer['graveyard']
  }

  private removeGraveyardAt(
    player: DraftPlayer,
    index: number
  ): GraveyardMinion | null {
    const graveyard = player.graveyard ?? []
    if (index < 0 || index >= graveyard.length) return null
    const entry = graveyard[index]
    if (!entry) return null
    player.graveyard = [
      ...graveyard.slice(0, index),
      ...graveyard.slice(index + 1)
    ] as DraftPlayer['graveyard']
    return entry
  }

  private addCardToHand(
    participantId: PlayerId,
    cardId: CardId,
    frame: EffectFrame,
    path: string,
    preferredInstanceId?: string,
    emitGeneratedPresentation = true,
    baseStatsOverride?: OpeningCard['baseStatsOverride']
  ): EntityRef | null {
    const targetPlayer = this.player(participantId)
    const definition = cardDefinition(cardId)
    if (!definition) return null
    const instanceId =
      preferredInstanceId ?? this.allocateId(`${participantId}:generated`)
    const card: DraftCard = {
      instanceId,
      cardId,
      ownerId: participantId,
      controllerId: participantId,
      creationOrdinal: this.nextEntityOrdinal++,
      baseCost: definition.cost,
      currentCost: definition.cost,
      zone: 'hand',
      revealed: true
    }
    if (baseStatsOverride) {
      card.baseStatsOverride = { ...baseStatsOverride }
      card.attack = baseStatsOverride.attack
      card.health = baseStatsOverride.health
    }
    this.applyCardBaseStats(card, targetPlayer)
    Object.assign(card, applyCthunToCard(card, targetPlayer))
    if (targetPlayer.hand.length >= MAX_HAND_SIZE) {
      this.applyCardZones(
        targetPlayer,
        insertCardIntoPlayer(
          targetPlayer as unknown as OpeningPlayerState,
          { ...card, zone: 'discarded', revealed: false },
          'discarded'
        )
      )
      this.emit(frame, 'burn', path, { participantId, cardId, instanceId })
      this.events.push({
        type: 'card-burned',
        participantId,
        card: clonePlain({
          ...card,
          zone: 'discarded',
          revealed: false
        }) as OpeningCard
      })
      return null
    }
    const updatedPlayer = insertCardIntoPlayer(
      targetPlayer as unknown as OpeningPlayerState,
      card,
      'hand'
    )
    this.applyCardZones(targetPlayer, updatedPlayer)
    this.recordCardAddedToHand(participantId, cardId)
    if (emitGeneratedPresentation) {
      this.events.push({
        type: 'card-generated',
        participantId,
        card: clonePlain(card) as OpeningCard,
        origin:
          frame.source.kind === 'minion'
            ? { kind: 'minion', instanceId: frame.source.instanceId }
            : { kind: 'screen-center' }
      })
    }
    const ref: EntityRef = {
      instanceId,
      kind: 'card',
      participantId,
      zone: 'hand',
      cardId
    }
    frame.addedCards.push(ref)
    this.emit(frame, 'add-to-hand', path, {
      participantId,
      cardId,
      instanceId
    })
    this.advanceQuestForAddedCard(participantId, cardId, frame)
    return ref
  }

  private removeCard(ref: EntityRef): DraftCard | null {
    if (ref.kind !== 'card') return null
    const player = this.player(ref.participantId)
    const removed = removeCardFromPlayer(
      player as unknown as OpeningPlayerState,
      ref.instanceId
    )
    if (!removed) return null
    this.applyCardZones(player, removed.player)
    return removed.card as DraftCard
  }

  private revealDeckTop(
    participantId: PlayerId,
    count: number,
    frame: EffectFrame,
    path: string
  ): readonly EntityRef[] {
    const revealed: EntityRef[] = []
    for (let index = 0; index < count; index += 1) {
      const player = this.player(participantId)
      const card = player.deck[0]
      if (!card) break
      const deckRef: EntityRef = {
        instanceId: card.instanceId,
        kind: 'card',
        participantId,
        zone: 'deck',
        cardId: card.cardId
      }
      const removed = this.removeCard(deckRef)
      if (!removed) break
      const updated = insertCardIntoPlayer(
        this.player(participantId),
        removed,
        'revealed'
      ) as DraftPlayer
      this.applyCardZones(player, updated)
      const ref: EntityRef = { ...deckRef, zone: 'revealed' }
      revealed.push(ref)
      this.emit(frame, 'reveal', `${path}.${index}`, {
        participantId,
        cardId: removed.cardId,
        instanceId: removed.instanceId
      })
    }
    return revealed
  }

  private publicRevealCard(
    card: OpeningCard,
    participantId: PlayerId,
    origin: 'deck' | 'hand',
    comparedCost?: number
  ): CardReveal['cards'][number] {
    const cost =
      comparedCost ?? card.currentCost ?? cardDefinition(card.cardId)?.cost ?? 0
    return {
      participantId,
      origin,
      card: {
        instanceId: card.instanceId,
        cardId: card.cardId,
        baseCost: card.baseCost ?? cardDefinition(card.cardId)?.cost,
        currentCost: cost,
        attack: card.attack,
        health: card.health
      }
    }
  }

  private cardRefsFromSource(source: unknown, frame: EffectFrame): EntityRef[] {
    if (typeof source === 'string') {
      if (source === 'random-card') {
        const candidates = CARD_CATALOG.all
          .filter((card) => card.collectible && isGeneratableCard(card))
          .map((card) => ({
            instanceId: `${frame.controllerId}:pool:${card.id}`,
            kind: 'card' as const,
            participantId: frame.controllerId,
            zone: 'revealed' as const,
            cardId: card.id
          }))
        return candidates.length > 0
          ? [candidates[Math.floor(this.rng.next() * candidates.length)]!]
          : []
      }
      if (source === 'deck' || source === 'deck-top') {
        return this.player(frame.controllerId).deck.map((card) => ({
          instanceId: card.instanceId,
          kind: 'card' as const,
          participantId: frame.controllerId,
          zone: 'deck' as const,
          cardId: card.cardId
        }))
      }
      if (source === 'hand') {
        return this.player(frame.controllerId).hand.map((card) => ({
          instanceId: card.instanceId,
          kind: 'card' as const,
          participantId: frame.controllerId,
          zone: 'hand' as const,
          cardId: card.cardId
        }))
      }
      if (source === 'destroyed-minions')
        return frame.destroyedMinions.map((entry) => ({
          ...entry,
          zone: 'graveyard' as const
        }))
      if (source === 'friendly-minions-died-this-turn') {
        return (this.player(frame.controllerId).graveyard ?? [])
          .filter((entry) => entry.diedOnTurn === this.draft.turnNumber)
          .map((entry) => ({
            instanceId: entry.minion.instanceId,
            kind: 'minion' as const,
            participantId: frame.controllerId,
            zone: 'graveyard' as const,
            cardId: entry.minion.cardId
          }))
      }
      if (source === 'friendly-minions-died-this-game') {
        return (this.player(frame.controllerId).graveyard ?? []).map((entry) => ({
          instanceId: entry.minion.instanceId,
          kind: 'minion' as const,
          participantId: frame.controllerId,
          zone: 'graveyard' as const,
          cardId: entry.minion.cardId
        }))
      }
      if (source === 'discarded-minions') {
        return (this.player(frame.controllerId).discardedCards ?? [])
          .filter((card) => cardDefinition(card.cardId)?.type === 'Minion')
          .map((card) => ({
            instanceId: card.instanceId,
            kind: 'card' as const,
            participantId: frame.controllerId,
            zone: 'discarded' as const,
            cardId: card.cardId
          }))
      }
      if (source === 'opponent-deck') {
        const opponent = this.queries.otherPlayer(frame.controllerId)
        return this.player(opponent).deck.map((card) => ({
          instanceId: card.instanceId,
          kind: 'card' as const,
          participantId: opponent,
          zone: 'deck' as const,
          cardId: card.cardId
        }))
      }
      if (source === 'discarded-event-card') {
        const eventTarget = frame.event?.target
        if (eventTarget?.kind === 'card') return [eventTarget]
        if (frame.event?.cardId)
          return [
            {
              instanceId:
                frame.event.cardInstanceId ?? `event-card:${frame.event.sequence}`,
              kind: 'card' as const,
              participantId: frame.event.controllerId ?? frame.controllerId,
              zone: 'discarded' as const,
              cardId: frame.event.cardId
            }
          ]
      }
      if (source === 'minions-died-this-game') {
        return (this.draft.history?.cardsDiedThisGame ?? []).map((cardId, index) => ({
          instanceId: `history:${index}:${cardId}`,
          kind: 'minion' as const,
          participantId: frame.controllerId,
          zone: 'graveyard' as const,
          cardId: cardId as CardId
        }))
      }
      return []
    }
    return [...this.queries.select(source, frame)]
  }

  private updateMinion(
    ref: EntityRef,
    update: (minion: DraftMinion) => void
  ): DraftMinion | null {
    if (ref.kind !== 'minion') return null
    const player = this.player(ref.participantId)
    const minion = player.board.find(
      (candidate) => candidate.instanceId === ref.instanceId
    ) as DraftMinion | undefined
    if (!minion || isPermanentBoardObject(minion)) return null
    update(minion)
    return minion
  }

  private updateCard(
    ref: EntityRef,
    update: (card: DraftCard) => void
  ): DraftCard | null {
    const card = this.currentCard(ref)
    if (!card) return null
    update(card)
    return card
  }

  private emitSemantic(event: Omit<SemanticEvent, 'sequence'>): SemanticEvent {
    const sequence = this.semanticSequence++
    const queueSequence = this.step(`event:${event.type}:${sequence}`, 'trigger')
    const queued: SemanticEvent = {
      ...event,
      sequence,
      correlation: this.correlationFor(queueSequence)
    }
    if (queued.type === 'card-discarded' && queued.controllerId) {
      this.historyUpdate((history) => {
        history.cardsDiscardedThisGameByPlayer = {
          ...(history.cardsDiscardedThisGameByPlayer ?? {}),
          [queued.controllerId!]:
            (history.cardsDiscardedThisGameByPlayer?.[queued.controllerId!] ?? 0) + 1
        }
      })
    }
    if (queued.type === 'overload-applied' && queued.controllerId && queued.amount) {
      this.historyUpdate((history) => {
        history.overloadedManaThisGameByPlayer = {
          ...(history.overloadedManaThisGameByPlayer ?? {}),
          [queued.controllerId!]:
            (history.overloadedManaThisGameByPlayer?.[queued.controllerId!] ?? 0) +
            queued.amount!
        }
      })
    }
    if (
      queued.type === 'card-discarded' ||
      queued.type === 'overload-applied' ||
      queued.type === 'health-restored'
    )
      this.recomputeContinuousEffects()
    this.triggerEvents.push({
      type: 'trigger-event',
      sequence,
      eventType: queued.type,
      sourceInstanceId: queued.source?.instanceId ?? null,
      targetInstanceId: queued.target?.instanceId ?? null,
      correlation: queued.correlation!
    })
    if (this.activeFrame) this.activeFrame.lastEvent = queued
    if (
      this.pendingDamageConsequences &&
      (queued.type === 'damage-dealt' ||
        queued.type === 'hero-damaged' ||
        queued.type === 'divine-shield-lost')
    )
      this.pendingDamageConsequences.push({ event: queued, frame: this.activeFrame })
    else this.resolveEvent(queued)
    if (
      queued.type === 'damage-dealt' &&
      (queued.source?.kind === 'minion' || queued.source?.kind === 'weapon') &&
      queued.target?.kind === 'minion' &&
      (queued.damage ?? 0) > 0 &&
      this.hasKeyword(queued.source, 'poisonous')
    ) {
      const destroyPoisonedTarget = (): void => {
        this.directDestroy(
          queued.target!,
          this.frameFor(queued.source!, queued, []),
          'keyword.poisonous'
        )
      }
      if (this.pendingDamageConsequences)
        this.pendingDamageConsequences.push(destroyPoisonedTarget)
      else destroyPoisonedTarget()
    }
    this.advanceQuest(queued)
    if (queued.type === 'attack-resolved' && queued.source?.kind === 'hero') {
      const player = this.player(queued.source.participantId)
      const power = HERO_POWER_CATALOG.get(player.heroPower.id)
      if (power?.effect.kind === 'summon-and-refresh-after-hero-attack') {
        player.heroPower.available = true
        player.heroPower.usesThisTurn = 0
        delete player.heroPower.disabledThisTurn
      }
    }
    if (queued.type === 'spell-cast' && queued.controllerId) {
      const player = this.player(queued.controllerId)
      const count =
        player.lockAndLoadTurn === this.draft.turnNumber
          ? (player.lockAndLoadCount ?? 0)
          : 0
      if (count > 0) {
        const hunterCards = CARD_CATALOG.all.filter(
          (card) =>
            card.collectible && cardHasClass(card, 'Hunter') && isGeneratableCard(card)
        )
        const frame = this.frameFor(
          queued.source ?? {
            instanceId: `${queued.controllerId}:hero`,
            kind: 'hero',
            participantId: queued.controllerId,
            zone: 'hero'
          },
          queued,
          []
        )
        for (let index = 0; index < count && hunterCards.length > 0; index += 1) {
          const selected = hunterCards[Math.floor(this.rng.next() * hunterCards.length)]
          if (selected)
            this.addCardToHand(queued.controllerId, selected.id, frame, 'lock-and-load')
        }
      }
    }
    return queued
  }

  private questSource(participantId: PlayerId): EntityRef {
    return {
      instanceId: `${participantId}:hero`,
      kind: 'hero',
      participantId,
      zone: 'hero'
    }
  }

  private advanceAdditionalQuest(participantId: PlayerId, amount = 1): void {
    const quest = this.player(participantId).quest
    if (!quest) return
    quest.progress += amount
    if (quest.progress >= quest.target)
      this.completeQuest(participantId, quest, this.questSource(participantId), null)
  }

  private checkHandQuest(player: DraftPlayer): void {
    const quest = player.quest
    if (quest?.goal !== 'fill-then-empty-hand') return
    if (quest.progress === 0 && player.hand.length >= MAX_HAND_SIZE) quest.progress = 1
    else if (quest.progress === 1 && player.hand.length === 0)
      this.advanceAdditionalQuest(player.participantId)
  }

  private recordShuffleIntoDeck(participantId: PlayerId, controllerId: PlayerId): void {
    if (
      participantId === controllerId &&
      this.player(participantId).quest?.goal === 'shuffle-into-own-deck'
    )
      this.advanceAdditionalQuest(participantId)
  }

  private completeQuest(
    participantId: PlayerId,
    quest: NonNullable<DraftPlayer['quest']>,
    source: EntityRef,
    event: SemanticEvent | null
  ): void {
    const player = this.player(participantId)
    if (player.quest !== quest) return
    if (quest.goal === 'summon-murloc-repeatable') {
      quest.progress = 0
      player.murlocSummonBonus = (player.murlocSummonBonus ?? 0) + 1
      return
    }
    player.quest = null
    this.addCardToHand(
      participantId,
      quest.rewardCardId,
      this.frameFor(source, event, []),
      'quest.reward'
    )
  }

  private advanceQuestForAddedCard(
    participantId: PlayerId,
    cardId: CardId,
    frame: EffectFrame
  ): void {
    const player = this.player(participantId)
    const quest = player.quest
    if (!quest || quest.goal !== 'add-other-class-card') return
    const definition = cardDefinition(cardId)
    const playerClass = HERO_CATALOG.get(player.heroId)?.classId
    if (
      !definition ||
      !playerClass ||
      definition.cardClass === 'Neutral' ||
      cardHasClass(definition, playerClass)
    )
      return
    quest.progress += 1
    if (quest.progress < quest.target) return
    this.completeQuest(participantId, quest, frame.source, frame.event)
  }

  private advanceQuest(event: SemanticEvent): void {
    if (!event.controllerId || event.cancelled || event.prevented) return
    const player = this.player(event.controllerId)
    const quest = player.quest
    if (!quest) return
    const definition = event.cardId ? cardDefinition(event.cardId) : undefined
    const minion = definition?.type === 'Minion' ? definition : null
    const playedMinion =
      event.type === 'card-played' &&
      event.kind === 'play' &&
      !!minion &&
      event.target?.kind === 'minion'
    let progressDelta = 0
    switch (quest.goal) {
      case 'fill-board-turns':
        if (
          event.type === 'turn-started' &&
          player.board.length >= MAX_BOARD_SIZE &&
          quest.lastProgressTurn !== this.draft.turnNumber
        ) {
          quest.lastProgressTurn = this.draft.turnNumber
          progressDelta = 1
        }
        break
      case 'play-beast-attack-set':
        if (
          event.type === 'minion-played' &&
          minion &&
          cardHasTribe(minion, 'Beast') &&
          event.target
        ) {
          const attack = this.readAttack(event.target)
          if ([1, 3, 5, 7].includes(attack) && !quest.objectives?.[String(attack)]) {
            quest.objectives = { ...quest.objectives, [String(attack)]: 1 }
            progressDelta = 1
          }
        }
        break
      case 'play-unique-minion-type':
        if (playedMinion) {
          const types = minion!.tribes?.length
            ? minion!.tribes
            : [minion!.subtype ?? 'General']
          const missing = types.find(
            (type) => type !== 'General' && !quest.objectives?.[type]
          )
          if (missing) {
            quest.objectives = { ...quest.objectives, [missing]: 1 }
            progressDelta = 1
          }
        }
        break
      case 'play-demon':
        progressDelta = playedMinion && cardHasTribe(minion!, 'Demon') ? 1 : 0
        break
      case 'survive-turns':
        // Resolved at the end-of-turn checkpoint, after lethal effects.
        break
      case 'summon-murloc-repeatable':
        progressDelta =
          event.type === 'minion-summoned' &&
          definition?.type === 'Minion' &&
          cardHasTribe(definition, 'Murloc')
            ? 1
            : 0
        break
      case 'discover-card':
      case 'shuffle-into-own-deck':
      case 'fill-then-empty-hand':
        break
      case 'summon-attack-5':
        progressDelta =
          event.type === 'minion-summoned' &&
          !!event.target &&
          this.readAttack(event.target) >= 5
            ? 1
            : 0
        break
      case 'play-cost-1-minion':
        progressDelta =
          playedMinion && (event.card?.currentCost ?? minion!.cost) === 1 ? 1 : 0
        break
      case 'cast-generated-spell':
        progressDelta =
          event.type === 'spell-cast' &&
          definition?.type === 'Spell' &&
          event.card?.startedInDeck !== true
            ? 1
            : 0
        break
      case 'target-friendly-minion':
        progressDelta =
          event.type === 'spell-cast' &&
          definition?.type === 'Spell' &&
          (event.spellTargets?.some(
            (target) =>
              target.kind === 'minion' && target.participantId === event.controllerId
          ) ??
            false)
            ? 1
            : 0
        break
      case 'summon-deathrattle':
        progressDelta =
          event.type === 'minion-summoned' &&
          !!event.target &&
          this.actionBlocksFor(event.target, 'deathrattle').length > 0
            ? 1
            : 0
        break
      case 'play-deathrattle-minion':
        progressDelta =
          playedMinion && this.actionBlocksFor(event.target!, 'deathrattle').length > 0
            ? 1
            : 0
        break
      case 'play-same-name':
        if (playedMinion) {
          const name = minion!.name
          const count = (quest.playedNames?.[name] ?? 0) + 1
          quest.playedNames = { ...quest.playedNames, [name]: count }
          quest.progress = Math.max(quest.progress, count)
        }
        break
      case 'discard-card':
        progressDelta = event.type === 'card-discarded' ? 1 : 0
        break
      case 'play-taunt-minion':
        progressDelta = playedMinion && this.hasKeyword(event.target!, 'taunt') ? 1 : 0
        break
      case 'end-turn-unspent-mana':
        progressDelta = event.type === 'turn-ended' && player.mana.available > 0 ? 1 : 0
        break
      case 'summon-minion':
        progressDelta = event.type === 'minion-summoned' ? 1 : 0
        break
      case 'summon-murloc':
        progressDelta =
          event.type === 'minion-summoned' &&
          definition?.type === 'Minion' &&
          cardHasTribe(definition, 'Murloc')
            ? 1
            : 0
        break
      case 'cast-spell':
        progressDelta =
          event.type === 'spell-cast' && definition?.type === 'Spell' ? 1 : 0
        break
      case 'restore-health':
        progressDelta =
          event.type === 'health-restored'
            ? Math.max(0, Math.floor(event.amount ?? 0))
            : 0
        break
      case 'add-other-class-card':
        break
      case 'play-battlecry-minion':
        progressDelta = playedMinion && cardHasTrigger(minion!, 'battlecry') ? 1 : 0
        break
      case 'play-battlecry-card':
        progressDelta =
          event.type === 'card-played' &&
          event.kind === 'play' &&
          definition &&
          cardHasTrigger(definition, 'battlecry')
            ? 1
            : 0
        break
      case 'draw-card':
        progressDelta = event.type === 'card-played' && event.kind === 'draw' ? 1 : 0
        break
      case 'hero-attack':
        progressDelta =
          event.type === 'attack-resolved' && event.source?.kind === 'hero' ? 1 : 0
        break
    }
    if (progressDelta > 0) quest.progress += progressDelta
    if (quest.progress < quest.target) return
    const source = event.source ?? {
      instanceId: `${event.controllerId}:hero`,
      kind: 'hero' as const,
      participantId: event.controllerId,
      zone: 'hero' as const
    }
    this.completeQuest(event.controllerId, quest, source, event)
  }

  private actionBlocksFor(
    ref: EntityRef,
    trigger: CardTrigger
  ): readonly CardEffectBlock[] {
    const definition = ref.cardId ? cardDefinition(ref.cardId) : undefined
    const minion = this.currentMinion(ref)
    const blocks = minion?.silenced
      ? []
      : (definition?.effects.filter((effect) => effect.trigger === trigger) ?? [])
    const granted =
      minion?.grantedTriggers
        ?.filter(
          (entry) =>
            (entry.startsOnTurn === undefined ||
              entry.startsOnTurn <= this.draft.turnNumber) &&
            (entry.expiresOnTurn === undefined ||
              entry.expiresOnTurn >= this.draft.turnNumber)
        )
        ?.filter((entry) => entry.trigger === trigger)
        .map(
          (entry) =>
            ({
              trigger: entry.trigger,
              actions: entry.actions as unknown as readonly CardAction[]
            }) as unknown as CardEffectBlock
        ) ?? []
    const authoredDeathrattleKeys = new Set(
      blocks.map((entry) => JSON.stringify(entry))
    )
    const grantedDeathrattles =
      trigger === 'deathrattle'
        ? (minion?.deathrattles ?? [])
            .filter((entry) => !authoredDeathrattleKeys.has(JSON.stringify(entry)))
            .map(
              (entry) =>
                ({
                  trigger: 'deathrattle',
                  actions: entry.actions
                }) as CardEffectBlock
            )
        : []
    const combined = [...blocks, ...granted, ...grantedDeathrattles]
    if (trigger !== 'deathrattle') return combined
    const multiplier = Math.max(
      1,
      Math.floor(minion?.triggerMultipliers?.deathrattle ?? 1)
    )
    return Array.from({ length: multiplier }, () => combined).flat()
  }

  private controllerMatches(
    event: SemanticEvent,
    source: EntityRef,
    value: unknown
  ): boolean {
    if (value === undefined || value === 'any') return true
    const eventOwner = eventController(event)
    if (!eventOwner) return false
    if (value === 'self') return eventOwner === source.participantId
    if (value === 'opponent') return eventOwner !== source.participantId
    return eventOwner === value
  }

  /** Matches a turn-relative event constraint against the triggering source. */
  private turnPlayerMatches(source: EntityRef, value: unknown): boolean {
    if (value === undefined || value === 'any') return true
    const activePlayerId = this.draft.activePlayerId
    if (!activePlayerId) return false
    if (value === 'self') return activePlayerId === source.participantId
    if (value === 'opponent') return activePlayerId !== source.participantId
    return activePlayerId === value
  }

  private matchesEvent(
    block: CardEffectBlock,
    event: SemanticEvent,
    source: EntityRef
  ): boolean {
    const eventSpec = block.event
    if (block.trigger === 'inspire' && event.controllerId !== source.participantId)
      return false
    // An unfiltered on-attack effect belongs to the character attacking. A
    // weapon uses its controller's hero as the attacking character.
    if (
      event.type === 'character-attacked' &&
      block.trigger === 'on-attack' &&
      eventSpec === undefined &&
      (!event.source ||
        (entityKey(event.source) !== entityKey(source) &&
          !(
            source.kind === 'weapon' &&
            event.source.kind === 'hero' &&
            event.source.participantId === source.participantId
          )))
    )
      return false
    // Unbound on-attack listeners observe the attack-start fact only. Explicit
    // `attack-resolved` event bindings (for example Finja or The Boogeymonster)
    // opt into the post-combat fact instead.
    if (
      event.type === 'attack-resolved' &&
      block.trigger === 'on-attack' &&
      (eventSpec === undefined || asRecord(eventSpec).type === undefined)
    )
      return false
    // Unqualified on-cast listeners belong to the early cast window only.
    if (event.type === 'spell-resolved' && eventSpec?.type !== 'spell-resolved')
      return false
    // A copied spell can trigger cast listeners, but not another copy chain.
    if (
      event.spellCopy &&
      block.actions?.some(
        (action) =>
          action.action === 'copy' &&
          (action.destination === 'cast-on-source' ||
            action.destination === 'cast-on-target')
      )
    )
      return false
    const isOwnEntryEvent =
      source.kind === 'minion' &&
      event.target !== null &&
      entityKey(event.target) === entityKey(source) &&
      (event.type === 'card-played' ||
        event.type === 'minion-played' ||
        event.type === 'first-minion-played-this-turn' ||
        event.type === 'minion-summoned')
    // A minion must already be in play to observe an enter-play event. This
    // prevents summon and card-play listeners from triggering on themselves.
    if (isOwnEntryEvent) return false

    if (
      event.kind === 'play' &&
      event.type !== 'card-played' &&
      block.trigger === 'on-card-played' &&
      eventSpec === undefined
    )
      return false
    if (!eventSpec) return true
    const spec = asRecord(eventSpec)
    // A minion's early card-play event is represented by `card-played` while
    // after-play listeners receive the later `minion-played` fact.  Generic
    // on-card-played blocks only observe the early fact; an explicit event
    // constraint can opt into the later phase.
    if (spec.type === 'hero-damaged' && event.kind === 'armor') return false
    if (spec.type !== undefined && spec.type !== event.type) return false
    if (
      spec.playedFromHand !== undefined &&
      spec.playedFromHand !== event.playedFromHand
    )
      return false
    const controllerValue = spec.controller
    if (!this.controllerMatches(event, source, controllerValue)) return false
    if (!this.turnPlayerMatches(source, spec.turnPlayer)) return false
    if (
      spec.exclude === 'source' &&
      event.source &&
      entityKey(event.source) === entityKey(source)
    )
      return false
    if (
      spec.exclude === 'event-target' &&
      event.target &&
      entityKey(event.target) === entityKey(source)
    )
      return false
    if (
      spec.filter &&
      event.target &&
      !this.queries.matchesFilter(
        event.target,
        spec.filter,
        this.frameFor(source, event, [])
      )
    )
      return false
    if (
      spec.source &&
      (!event.source ||
        !this.selectorContains(spec.source, event.source, source, event))
    )
      return false
    if (
      spec.target &&
      (!event.target ||
        !this.selectorContains(spec.target, event.target, source, event))
    )
      return false
    return true
  }

  private selectorContains(
    selector: unknown,
    value: EntityRef,
    source: EntityRef,
    event: SemanticEvent
  ): boolean {
    const frame = this.frameFor(source, event, [])
    return this.queries
      .select(selector, frame)
      .some((candidate) => entityKey(candidate) === entityKey(value))
  }

  private frameFor(
    source: EntityRef,
    event: SemanticEvent | null,
    chosenTargets: readonly EntityRef[]
  ): EffectFrame {
    return {
      source,
      sourceCardId: sourceCardId(source),
      correlation: this.correlationFor(),
      rng: this.rng,
      controllerId: source.participantId,
      event,
      lastEvent: null,
      chosenTargets,
      targetContext: null,
      lastActionTarget: null,
      choiceIndex: undefined,
      preserved: new Map(),
      stored: new Map(),
      storedValues: new Map(),
      actionPath: 'event',
      selectedTargetCursor: 0,
      damageDealt: 0,
      lastDamageAmount: 0,
      removedKeywordCount: 0,
      addedCards: [],
      drawnCards: [],
      destroyedMinions: [],
      randomDamageExcluded: new Set(),
      continuous: undefined
    }
  }

  private triggerMatches(trigger: CardTrigger, event: SemanticEvent): boolean {
    if (trigger === 'secret') return true
    if (trigger === 'while-in-hand') return true
    if (trigger === 'while-in-deck') return true
    if (event.kind === 'turn-start' || event.kind === 'turn-end') {
      return trigger === (event.kind === 'turn-start' ? 'start-of-turn' : 'end-of-turn')
    }
    if (event.kind === 'discard') return trigger === 'on-discard'
    if (event.kind === 'draw') return trigger === 'on-draw'
    if (event.kind === 'armor') return trigger === 'on-gain-armor'
    if (event.kind === 'heal')
      return (
        (trigger === 'on-heal' && (event.amount ?? 0) > 0) ||
        (trigger === 'overheal' && event.overheal === true)
      )
    if (event.kind === 'summon') return trigger === 'on-summon'
    if (event.type === 'attack-resolved') return trigger === 'on-attack'
    if (event.type === 'spell-targeted-minion') return trigger === 'on-cast'
    if (event.kind === 'damage')
      return trigger === 'on-damage' && event.type === 'damage-dealt'
    if (event.kind === 'cast') return trigger === 'on-cast'
    if (trigger === 'deathrattle' || trigger === 'on-death')
      return event.type === 'minion-died' || event.type === 'weapon-died'
    if (event.kind === 'play') {
      if (event.type === 'secret-played') {
        return trigger === 'on-secret-played' && event.playedFromHand === true
      }
      if (event.type === 'card-played') {
        return trigger === 'on-card-played'
      }
      if (event.type === 'card-resolved') {
        return trigger === 'on-card-played'
      }
      if (
        event.type === 'minion-played' ||
        event.type === 'first-minion-played-this-turn'
      ) {
        return trigger === 'on-card-played'
      }
      return false
    }
    return triggerEventType(trigger) === event.type
  }

  private collectTriggerFrames(event: SemanticEvent): {
    readonly source: EntityRef
    readonly block: CardEffectBlock
    readonly order: number
  }[] {
    const active = this.draft.activePlayerId
    const playerOrder = active
      ? [this.playerIndex(active), this.playerIndex(active) === 0 ? 1 : 0]
      : [0, 1]
    const result: {
      source: EntityRef
      block: CardEffectBlock
      order: number
    }[] = []
    let order = 0
    for (const index of playerOrder) {
      const player = this.draft.players[index]
      for (const minion of player.board) {
        const source: EntityRef = {
          instanceId: minion.instanceId,
          kind: 'minion',
          participantId: player.participantId,
          zone: 'board',
          cardId: minion.cardId
        }
        const definitionBlocks = minion.silenced
          ? []
          : (cardDefinition(minion.cardId)?.effects ?? [])
        const granted = (minion.grantedTriggers ?? [])
          .filter(
            (entry) =>
              (entry.startsOnTurn === undefined ||
                entry.startsOnTurn <= this.draft.turnNumber) &&
              (entry.expiresOnTurn === undefined ||
                entry.expiresOnTurn >= this.draft.turnNumber)
          )
          .map(
            (entry) =>
              ({
                trigger: entry.trigger,
                actions: entry.actions as unknown as readonly CardAction[],
                event: undefined
              }) as unknown as CardEffectBlock
          )
        for (const block of [...definitionBlocks, ...granted]) {
          if (block.activeZone === 'hand') continue
          if (
            minion.dormant &&
            !block.whileDormant &&
            !(
              minion.boardObject === 'nether-portal' && block.trigger === 'end-of-turn'
            ) &&
            !(block.actions ?? []).some((action) => action.action === 'revive-dormant')
          )
            continue
          if (block.whileDormant && !minion.dormant) continue
          // Deathrattles are emitted only from the captured dead source below.
          // A living minion must not treat another minion's death as its own.
          if (block.trigger === 'deathrattle') continue
          // Hand-only effects are evaluated by recomputeContinuousEffects()
          // (or the hand-specific event path below). Once their source has
          // become a board minion, they cannot listen to semantic events.
          if (block.trigger === 'while-in-hand') continue
          // Deck-only triggers belong to the card while it sits in the deck.
          // A minion that entered play (for example Patches the Pirate) must
          // not re-fire its while-in-deck effect from the board.
          if (block.trigger === 'while-in-deck') continue
          // Turn triggers describe their controller's turn unless their
          // authored event explicitly widens the scope (for example, Gruul's
          // "At the end of each turn").
          if (
            (event.kind === 'turn-start' || event.kind === 'turn-end') &&
            (block.trigger === 'start-of-turn' || block.trigger === 'end-of-turn') &&
            !block.event &&
            !this.turnPlayerMatches(source, 'self')
          )
            continue
          if (
            !this.triggerMatches(block.trigger, event) ||
            !this.matchesEvent(block, event, source)
          )
            continue
          const multiplier = Math.max(
            1,
            Math.floor(minion.triggerMultipliers?.[block.trigger] ?? 1)
          )
          for (let repetition = 0; repetition < multiplier; repetition += 1) {
            result.push({ source, block, order: order++ })
          }
        }
      }
      if (player.weapon) {
        const source: EntityRef = {
          instanceId: player.weapon.instanceId,
          kind: 'weapon',
          participantId: player.participantId,
          zone: 'weapon',
          cardId: player.weapon.cardId
        }
        for (const block of cardDefinition(player.weapon.cardId)?.effects ?? []) {
          // A weapon's Deathrattle belongs only to the captured weapon that
          // entered the death queue. The newly equipped weapon must not replay
          // its own Deathrattle when the replaced weapon dies.
          if (block.trigger === 'deathrattle') continue
          // Deck-only triggers cannot apply to an equipped weapon.
          if (block.trigger === 'while-in-deck') continue
          if (
            this.triggerMatches(block.trigger, event) &&
            this.matchesEvent(block, event, source)
          )
            result.push({ source, block, order: order++ })
        }
      }
      for (const card of player.hand) {
        const source: EntityRef = {
          instanceId: card.instanceId,
          kind: 'card',
          participantId: player.participantId,
          zone: 'hand',
          cardId: card.cardId
        }
        for (const block of cardDefinition(card.cardId)?.effects ?? []) {
          const drawnCard =
            block.activeZone !== 'board' &&
            block.trigger === 'on-draw' &&
            event.kind === 'draw' &&
            event.target &&
            entityKey(event.target) === entityKey(source)
          const whileInHand = block.trigger === 'while-in-hand' && block.event
          if (
            (drawnCard || whileInHand) &&
            this.triggerMatches(block.trigger, event) &&
            this.matchesEvent(block, event, source)
          ) {
            result.push({ source, block, order: order++ })
          }
        }
      }
      for (const card of player.deck) {
        const source: EntityRef = {
          instanceId: card.instanceId,
          kind: 'card',
          participantId: player.participantId,
          zone: 'deck',
          cardId: card.cardId
        }
        for (const block of cardDefinition(card.cardId)?.effects ?? []) {
          if (
            block.trigger === 'while-in-deck' &&
            block.event &&
            this.triggerMatches(block.trigger, event) &&
            this.matchesEvent(block, event, source)
          )
            result.push({ source, block, order: order++ })
        }
      }
      for (const secret of player.secrets ?? []) {
        // Secrets are traps for the opposing turn. The current catalog has no
        // explicit self-turn exception, so enforce the common rule here rather
        // than depending on every authored event matcher to repeat it.
        if (this.draft.activePlayerId === player.participantId) continue
        const source: EntityRef = {
          instanceId: secret.instanceId,
          kind: 'secret',
          participantId: player.participantId,
          zone: 'secret',
          cardId: secret.cardId
        }
        for (const block of cardDefinition(secret.cardId)?.effects ?? []) {
          if (block.trigger === 'secret' && this.matchesEvent(block, event, source))
            result.push({ source, block, order: order++ })
        }
      }
    }
    if (event.kind === 'discard' && event.target?.kind === 'card') {
      const source = event.target
      for (const block of source.cardId
        ? (cardDefinition(source.cardId)?.effects ?? [])
        : []) {
        if (
          block.trigger === 'on-discard' &&
          this.triggerMatches(block.trigger, event) &&
          this.matchesEvent(block, event, source)
        )
          result.push({ source, block, order: order++ })
      }
    }
    for (const entry of this.deadSources.values()) {
      for (const block of entry.blocks) {
        // A death batch keeps all dead sources available while each
        // `minion-died` fact is emitted.  A deathrattle belongs only to the
        // matching dead entity; do not replay every queued source on every
        // death fact in the batch.
        if (
          event.source &&
          entityKey(event.source) === entityKey(entry.source) &&
          this.triggerMatches(block.trigger, event) &&
          this.matchesEvent(block, event, entry.source)
        ) {
          result.push({ source: entry.source, block, order: order++ })
        }
      }
    }
    return result.sort((left, right) => {
      const leftPlayOrder = this.playOrderFor(left.source)
      const rightPlayOrder = this.playOrderFor(right.source)
      if (leftPlayOrder !== null && rightPlayOrder !== null)
        return leftPlayOrder - rightPlayOrder || left.order - right.order
      if (leftPlayOrder !== null) return -1
      if (rightPlayOrder !== null) return 1
      return left.order - right.order
    })
  }

  private resolveEvent(
    event: SemanticEvent,
    frames = this.collectTriggerFrames(event)
  ): void {
    // Interrupts and nested reactions own their damage steps, even when the
    // parent is still applying a batch (for example lethal-damage prevention).
    const previous = this.pendingDamageConsequences
    this.pendingDamageConsequences = null
    try {
      this.withEffectPhase(() => this.resolveCapturedEvent(event, frames))
    } finally {
      this.pendingDamageConsequences = previous
    }
  }

  private resolveCapturedEvent(
    event: SemanticEvent,
    frames: ReturnType<EffectRuntime['collectTriggerFrames']>
  ): void {
    this.step(`trigger.dispatch:${event.type}:${event.sequence}`, 'trigger')
    const deathEvent = event.type === 'minion-died' || event.type === 'weapon-died'
    if (deathEvent) {
      // Deathrattles, death triggers, and Secrets share one queue. Deathrattle
      // is not a privileged trigger type; the entity play timestamp decides
      // their order. Secret consumption is handled inline so Duplicate can
      // resolve before or after the dead source's own Deathrattle.
      for (const entry of frames) this.runTriggerFrame(event, entry, true)
      return
    }
    // Secret/replacement effects are an interrupt window.  They must inspect
    // the pending fact before ordinary listeners (such as on-cast) observe it.
    // A canceled event does not dispatch its ordinary trigger frames, but the
    // interrupt queue itself remains deterministic and can still chain.
    const interrupts = frames.filter((entry) => entry.block.trigger === 'secret')
    const ordinary = frames.filter((entry) => entry.block.trigger !== 'secret')
    for (const entry of interrupts) {
      this.runTriggerFrame(event, entry, true)
      if (event.cancelled || event.prevented) break
    }
    if (event.cancelled || event.prevented) return
    for (const entry of ordinary) this.runTriggerFrame(event, entry, false)
  }

  private runTriggerFrame(
    event: SemanticEvent,
    entry: {
      readonly source: EntityRef
      readonly block: CardEffectBlock
      readonly order: number
    },
    consumeSecrets: boolean
  ): void {
    // Earlier end-turn effects can consume or transform another queued source.
    // Its former card's trigger must not resurrect it or resolve as the new card.
    if (
      entry.block.trigger === 'end-of-turn' &&
      entry.source.kind === 'minion' &&
      !this.player(entry.source.participantId).board.some(
        (minion) =>
          minion.instanceId === entry.source.instanceId &&
          minion.cardId === entry.source.cardId &&
          (minion.health > 0 || isPermanentBoardObject(minion)) &&
          !minion.silenced
      )
    )
      return
    const key = `${event.sequence}:${entry.order}:${entry.source.instanceId}:${entry.block.trigger}:${JSON.stringify(entry.block.event ?? null)}`
    if (this.firedTriggers.has(key)) return
    this.firedTriggers.add(key)
    const frame = this.frameFor(entry.source, event, [])
    if (event.kind === 'draw' && event.target?.kind === 'card')
      frame.drawnCards.push(event.target)
    // A matching Secret remains hidden when no action can change the current
    // state (for example, Mirror Entity with a full board). Its target can
    // also disappear after an earlier Secret in this same interrupt window.
    if (entry.source.kind === 'secret' && !this.secretCanTakeEffect(entry.block, frame))
      return
    const secret = this.player(entry.source.participantId).secrets?.find(
      (candidate) => candidate.instanceId === entry.source.instanceId
    )
    const presentSecret = (
      type: 'secret-resolution-started' | 'secret-resolution-completed'
    ): void => {
      if (!secret) return
      this.events.push({
        type,
        secretId: secret.instanceId,
        participantId: entry.source.participantId,
        cardId: secret.cardId,
        state: clonePlain({
          ...this.draft,
          history: undefined,
          effectTrace: undefined
        }) as unknown as OpeningMatchState
      })
    }
    if (consumeSecrets && entry.block.trigger === 'secret')
      presentSecret('secret-resolution-started')
    const consumedSecret =
      consumeSecrets &&
      entry.source.kind === 'secret' &&
      entry.block.trigger === 'secret'
        ? this.takeSecret(entry.source)
        : null
    if (entry.source.kind === 'secret' && !consumedSecret) return
    this.runBlock(entry.block, frame, `trigger.${entry.block.trigger}`, true)
    if (consumedSecret) presentSecret('secret-resolution-completed')
    if (consumedSecret)
      this.revealConsumedSecret(
        entry.source,
        consumedSecret,
        frame,
        `trigger.${entry.block.trigger}`
      )
  }

  /** Whether this Secret has at least one action that can affect the live state. */
  private secretCanTakeEffect(block: CardEffectBlock, frame: EffectFrame): boolean {
    if (block.condition && !this.queries.conditionMatches(block.condition, frame))
      return false
    return (block.actions ?? []).some((rawAction) => {
      const action = rawAction as Record<string, unknown>
      const name = stringValue(action.action)
      const targets = this.actionTargets(action, frame)
      switch (name) {
        case 'reveal':
          return false
        case 'summon': {
          const controller =
            action.controller === 'opponent'
              ? this.queries.otherPlayer(frame.controllerId)
              : frame.controllerId
          return (
            this.player(controller).board.length < MAX_BOARD_SIZE &&
            this.actionCardId(action) !== null
          )
        }
        case 'summon-copy': {
          const sources =
            action.source === undefined ? targets : this.sourceEntities(action, frame)
          return (
            this.player(frame.controllerId).board.length < MAX_BOARD_SIZE &&
            sources.some(
              (target) => target.cardId !== undefined && this.isLiveSecretTarget(target)
            )
          )
        }
        case 'resurrect':
          return (
            this.player(frame.controllerId).board.length < MAX_BOARD_SIZE &&
            targets.some(
              (target) =>
                target.kind === 'minion' &&
                (this.player(target.participantId).graveyard ?? []).some(
                  (entry) => entry.minion.instanceId === target.instanceId
                )
            )
          )
        case 'copy':
          if (action.destination === 'deck')
            return targets.some((target) => target.cardId !== undefined)
          return (
            this.player(frame.controllerId).hand.length < MAX_HAND_SIZE &&
            targets.some((target) => target.cardId !== undefined)
          )
        case 'return-to-hand':
        case 'modify':
        case 'destroy':
        case 'damage':
          return targets.some((target) => this.isLiveSecretTarget(target))
        default:
          return true
      }
    })
  }

  private isLiveSecretTarget(ref: EntityRef): boolean {
    if (ref.kind === 'hero' || ref.kind === 'hero-power') return true
    if (ref.kind === 'minion')
      return this.player(ref.participantId).board.some(
        (minion) =>
          minion.instanceId === ref.instanceId && minion.health > 0 && !minion.dormant
      )
    if (ref.kind === 'card') return this.currentCard(ref) !== null
    if (ref.kind === 'weapon')
      return this.player(ref.participantId).weapon?.instanceId === ref.instanceId
    return (this.player(ref.participantId).secrets ?? []).some(
      (secret) => secret.instanceId === ref.instanceId
    )
  }

  private runBlock(
    block: CardEffectBlock,
    frame: EffectFrame,
    path: string,
    emitTriggerPresentation = false
  ): void {
    this.withEffectPhase(() =>
      this.runBlockInPhase(block, frame, path, emitTriggerPresentation)
    )
    this.processDeaths()
  }

  private runBlockInPhase(
    block: CardEffectBlock,
    frame: EffectFrame,
    path: string,
    emitTriggerPresentation = false
  ): void {
    const kind: ResolutionQueueKind = path.startsWith('trigger.')
      ? 'trigger'
      : path.includes('.repeat')
        ? 'repeat'
        : 'branch'
    this.executeQueued(
      path,
      () => {
        const prior = this.activeFrame
        this.activeFrame = frame
        try {
          if (block.condition && !this.queries.conditionMatches(block.condition, frame))
            return
          const activation = emitTriggerPresentation
            ? this.emitTriggerActivated(frame, block.trigger)
            : null
          if (activation) this.activeTriggerIds.push(activation.activationId)
          try {
            const deathsBeforeInitialActions =
              this.draft.history?.minionsDiedThisTurn.length ?? 0
            let pausedForChoice = false
            if (block.choice) {
              const options = asArray(asRecord(block.choice).options)
              const choice = frame === this.activeFrame ? this.choiceForFrame(frame) : 0
              if (choice === -1) {
                const sourceTransforms = options.flatMap((option) =>
                  asArray(isRecord(option) ? option.actions : undefined).filter(
                    (action): action is Readonly<Record<string, unknown>> =>
                      isRecord(action) &&
                      action.action === 'transform' &&
                      typeof action.cardId === 'string' &&
                      isRecord(action.target) &&
                      action.target.type === 'minion' &&
                      action.target.selection === 'source'
                  )
                )
                const combinedTransform =
                  frame.source.kind === 'minion' && sourceTransforms.length > 1
                    ? this.applyCombinedChooseOneTransform(
                        frame,
                        sourceTransforms,
                        `${path}.combined-transform`
                      )
                    : false
                options.forEach((option, index) => {
                  if (!isRecord(option)) return
                  frame.selectedTargetCursor = 0
                  const optionActions = asArray(option.actions).filter(
                    (action) =>
                      !(
                        combinedTransform &&
                        isRecord(action) &&
                        action.action === 'transform' &&
                        isRecord(action.target) &&
                        action.target.type === 'minion' &&
                        action.target.selection === 'source'
                      )
                  )
                  const paused = this.runActions(
                    optionActions,
                    frame,
                    `${path}.choice[${index}]`
                  )
                  if (paused) pausedForChoice = true
                })
              } else {
                const option = options[choice]
                if (isRecord(option))
                  pausedForChoice = this.runActions(
                    asArray(option.actions),
                    frame,
                    `${path}.choice[${choice}]`
                  )
              }
            } else if (block.actions) {
              pausedForChoice = this.runActions(
                block.actions,
                frame,
                `${path}.actions`,
                this.runValidatedAction.bind(this)
              )
            }
            if (pausedForChoice) return
            if (block.then) {
              const branch = asRecord(block.then)
              if (
                !branch.condition ||
                this.queries.conditionMatches(branch.condition, frame)
              )
                this.runActions(asArray(branch.actions), frame, `${path}.then`)
            }
            if (block.repeat) {
              const repeat = asRecord(block.repeat)
              const tracksMinionDeaths =
                repeat.until === 'repeat-ended-without-minion-death' ||
                (isRecord(repeat.until) &&
                  repeat.until.type === 'repeat-ended-without-minion-death')
              if (tracksMinionDeaths) {
                // Each recast has its own death checkpoint, including the initial
                // cast. Pending deaths cannot be counted from history beforehand.
                this.processDeaths(true)
                frame.storedValues.set(
                  'repeat.minions-died',
                  Math.max(
                    0,
                    (this.draft.history?.minionsDiedThisTurn.length ?? 0) -
                      deathsBeforeInitialActions
                  )
                )
              }
              const repeatLimit =
                typeof repeat.maxCount === 'number'
                  ? Math.min(MAX_RESOLUTION_STEPS, repeat.maxCount)
                  : MAX_RESOLUTION_STEPS
              let count = 0
              while (
                count < repeatLimit &&
                (!tracksMinionDeaths ||
                  this.draft.players.every((player) => player.hero.health > 0)) &&
                !this.queries.conditionMatches(repeat.until, frame)
              ) {
                const priorEventSequence = frame.lastEvent?.sequence
                const deathsBefore = this.draft.history?.minionsDiedThisTurn.length ?? 0
                this.runActions(
                  asArray(repeat.actions),
                  frame,
                  `${path}.repeat[${count}]`
                )
                if (tracksMinionDeaths) {
                  this.processDeaths(true)
                  const deathsAfter =
                    this.draft.history?.minionsDiedThisTurn.length ?? deathsBefore
                  frame.storedValues.set(
                    'repeat.minions-died',
                    Math.max(0, deathsAfter - deathsBefore)
                  )
                }
                count += 1
                // A repeat whose action has no legal target is a completed empty
                // resolution, not an invitation to spin until the global budget.
                if (frame.lastEvent?.sequence === priorEventSequence) break
              }
              if (count >= MAX_RESOLUTION_STEPS)
                throw new ResolutionBudgetError(
                  'Repeat exceeded the resolution budget.',
                  frame
                )
            }
          } finally {
            if (activation) this.activeTriggerIds.pop()
          }
        } finally {
          this.activeFrame = prior
        }
      },
      kind
    )
  }

  private choiceForFrame(_frame: EffectFrame): number {
    return _frame.choiceIndex ?? 0
  }

  private applyCombinedChooseOneTransform(
    frame: EffectFrame,
    transforms: readonly Readonly<Record<string, unknown>>[],
    path: string
  ): boolean {
    if (frame.source.kind !== 'minion') return false
    const override = frame.sourceCardId
      ? this.combinedChooseOneOverride(frame.controllerId, frame.sourceCardId)
      : null
    if (override) {
      this.transformMinion(frame.source, override, frame, path)
      return true
    }
    const definitions = transforms
      .map((action) => cardDefinition(action.cardId as CardId))
      .filter(
        (definition): definition is Extract<CardDefinition, { type: 'Minion' }> =>
          definition?.type === 'Minion'
      )
    if (definitions.length < 2) return false
    const first = transforms[0]
    const firstCardId =
      typeof first?.cardId === 'string' ? (first.cardId as CardId) : null
    if (!firstCardId) return false
    this.transformMinion(frame.source, firstCardId, frame, path)
    const minion = this.currentMinion(frame.source)
    if (!minion) return true
    const keywords = new Set<CardKeyword>(
      definitions.flatMap((definition) => definition.keywords)
    )
    const attack = Math.max(...definitions.map((definition) => definition.attack))
    const health = Math.max(...definitions.map((definition) => definition.health))
    minion.baseAttack = attack
    minion.baseHealth = health
    minion.attack = attack
    minion.maxHealth = health
    minion.health = health
    minion.damageTaken = 0
    minion.keywords = [...keywords]
    minion.divineShield = keywords.has('divine-shield')
    minion.divineShieldConsumed = false
    minion.stealth = keywords.has('stealth')
    minion.stealthRevealed = false
    minion.immune = keywords.has('immune')
    minion.spellImmune = keywords.has('spell-immune')
    return true
  }

  private withEffectPhase<T>(run: () => T): T {
    this.effectPhaseDepth += 1
    try {
      return run()
    } finally {
      this.effectPhaseDepth -= 1
    }
  }

  /** Damage application is atomic; its reactions resolve before the next step. */
  private runDamageStep<T>(run: () => T): T {
    return this.withEffectPhase(() => {
      const previous = this.pendingDamageConsequences
      const consequences: NonNullable<EffectRuntime['pendingDamageConsequences']> = []
      this.pendingDamageConsequences = consequences
      try {
        const result = run()
        this.pendingDamageConsequences = null
        // Capture all eligible listeners before any reaction can summon new ones.
        const resolutions = consequences.map((entry) => {
          if (typeof entry === 'function') return entry
          const frames = this.collectTriggerFrames(entry.event)
          return () => {
            const prior = this.activeFrame
            this.activeFrame = entry.frame
            try {
              if (entry.frame) entry.frame.lastEvent = entry.event
              this.resolveEvent(entry.event, frames)
            } finally {
              this.activeFrame = prior
            }
          }
        })
        for (const resolve of resolutions) resolve()
        return result
      } finally {
        this.pendingDamageConsequences = previous
      }
    })
  }

  private runActions<Action>(
    actions: readonly Action[],
    frame: EffectFrame,
    path: string,
    runAction: (
      action: Action,
      frame: EffectFrame,
      path: string
    ) => void = this.runAction.bind(this)
  ): boolean {
    const paused = this.withEffectPhase(() =>
      this.runActionsInPhase(actions, frame, path, runAction)
    )
    this.processDeaths()
    return paused
  }

  private runActionsInPhase<Action>(
    actions: readonly Action[],
    frame: EffectFrame,
    path: string,
    runAction: (
      action: Action,
      frame: EffectFrame,
      path: string
    ) => void = this.runAction.bind(this)
  ): boolean {
    let previousActionStart = this.events.length
    for (const [index, action] of actions.entries()) {
      const actionPath = `${path}[${index}]`
      const kind: ResolutionQueueKind = path.includes('.repeat') ? 'repeat' : 'action'
      const actionStart = this.events.length
      let paused = false
      this.executeQueued(
        actionPath,
        () => {
          runAction(action, frame, actionPath)
          if (
            isRecord(action) &&
            action.action === 'discover' &&
            index + 1 < actions.length
          )
            paused = this.attachDiscoverContinuation(
              frame,
              action,
              actions.slice(index + 1),
              actionPath
            )
        },
        kind
      )
      if (paused) return true
      const previousAction = actions[index - 1]
      // Damage-and-freeze spells author a single visual on the damage action.
      if (
        isRecord(action) &&
        action.action === 'freeze' &&
        !action.vfx &&
        isRecord(previousAction) &&
        previousAction.action === 'damage' &&
        previousAction.vfx
      ) {
        const damagePath = `${path}[${index - 1}].`
        const damageGroups = new Map<string, string>()
        for (const event of this.events.slice(previousActionStart, actionStart)) {
          if (
            event.type === 'effect-resolved' &&
            event.action === 'damage' &&
            event.sourceInstanceId === frame.source.instanceId &&
            event.actionPath.startsWith(damagePath) &&
            event.vfxGroupId &&
            typeof event.data?.target === 'string'
          )
            damageGroups.set(event.data.target, event.vfxGroupId)
        }
        for (let i = actionStart; i < this.events.length; i += 1) {
          const event = this.events[i]!
          if (
            event.type !== 'effect-resolved' ||
            event.action !== 'freeze' ||
            event.sourceInstanceId !== frame.source.instanceId ||
            event.actionPath !== actionPath ||
            event.vfxGroupId ||
            typeof event.data?.target !== 'string'
          )
            continue
          const group = damageGroups.get(event.data.target)
          if (group) this.events[i] = { ...event, vfxGroupId: group }
        }
      }
      previousActionStart = actionStart
    }
    return false
  }

  private attachDiscoverContinuation(
    frame: EffectFrame,
    action: Readonly<Record<string, unknown>>,
    actions: readonly unknown[],
    actionPath: string
  ): boolean {
    const pending = this.draft.pendingDiscover
    if (!pending || actions.length === 0) return false
    const continuation: PendingDiscoverContinuation = {
      source: { ...frame.source },
      sourceCardId: frame.sourceCardId,
      controllerId: frame.controllerId,
      chosenTargets: frame.chosenTargets.map((target) => ({ ...target })),
      ...(frame.choiceIndex === undefined ? {} : { choiceIndex: frame.choiceIndex }),
      actions: actions
        .filter(isRecord)
        .map((entry) => clonePlain(entry) as Record<string, unknown>),
      actionPath: `${actionPath}.continuation`,
      ...(frame.event
        ? {
            event: clonePlain(frame.event) as unknown as Readonly<
              Record<string, unknown>
            >
          }
        : {}),
      ...(typeof action.storeAs === 'string' ? { storeAs: action.storeAs } : {})
    }
    const entries = [pending, ...(pending.queued ?? [])]
    let targetIndex = -1
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (
        entries[index]?.sourceCardInstanceId === frame.source.instanceId &&
        entries[index]?.participantId === frame.controllerId
      ) {
        targetIndex = index
        break
      }
    }
    if (targetIndex < 0) return false
    if (targetIndex === 0) {
      pending.continuation = continuation as unknown as NonNullable<
        DraftState['pendingDiscover']
      >['continuation']
    } else {
      const queued = [...(pending.queued ?? [])]
      const queuedEntry = queued[targetIndex - 1]
      if (!queuedEntry) return false
      queued[targetIndex - 1] = {
        ...queuedEntry,
        continuation: continuation as unknown as NonNullable<
          DraftState['pendingDiscover']
        >['continuation']
      }
      pending.queued = queued
    }
    return true
  }

  private isFrozen(ref: EntityRef): boolean {
    if (ref.kind === 'minion')
      return (this.currentMinion(ref)?.frozenUntilTurn ?? -1) >= this.draft.turnNumber
    if (ref.kind === 'hero')
      return (
        (this.player(ref.participantId).hero.frozenUntilTurn ?? -1) >=
        this.draft.turnNumber
      )
    return false
  }

  private setHealth(ref: EntityRef, health: number): void {
    if (ref.kind === 'minion') {
      this.updateMinion(ref, (minion) => {
        minion.health = clamp(health, 0, minion.maxHealth)
        minion.damageTaken = Math.max(0, minion.maxHealth - minion.health)
      })
      return
    }
    if (ref.kind === 'hero') {
      const player = this.player(ref.participantId)
      player.hero.health = clamp(health, 0, player.hero.maxHealth)
      player.hero.damageTaken = Math.max(0, player.hero.maxHealth - player.hero.health)
    }
  }

  private readHealth(ref: EntityRef): number {
    if (ref.kind === 'minion') return this.currentMinion(ref)?.health ?? 0
    if (ref.kind === 'hero') return this.player(ref.participantId).hero.health
    if (ref.kind === 'card') {
      const card = this.currentCard(ref)
      const definition = card?.cardId ? cardDefinition(card.cardId) : undefined
      return card?.health ?? (definition?.type === 'Minion' ? definition.health : 0)
    }
    return this.readMaximumHealth(ref)
  }

  private addEnchantment(ref: EntityRef, enchantment: RuntimeEnchantment): void {
    if (enchantment.duration === 'next-turn')
      enchantment = { ...enchantment, startsOnPlayerTurn: ref.participantId }
    if (ref.kind === 'minion') {
      this.updateMinion(ref, (minion) => {
        minion.enchantments = [
          ...(minion.enchantments ?? []),
          enchantment
        ] as unknown as DraftMinion['enchantments']
      })
    } else if (ref.kind === 'hero') {
      const player = this.player(ref.participantId)
      player.hero.enchantments = [
        ...(player.hero.enchantments ?? []),
        enchantment
      ] as unknown as Mutable<PlayerHeroState>['enchantments']
    } else if (ref.kind === 'weapon') {
      const player = this.player(ref.participantId)
      if (player.weapon)
        player.weapon.enchantments = [
          ...(player.weapon.enchantments ?? []),
          enchantment
        ] as unknown as Mutable<BoardWeapon>['enchantments']
    } else if (ref.kind === 'card') {
      const card = this.currentCard(ref)
      if (card)
        card.enchantments = [
          ...(card.enchantments ?? []),
          enchantment
        ] as unknown as DraftCard['enchantments']
    } else if (ref.kind === 'hero-power') {
      const power = this.player(ref.participantId).heroPower
      power.enchantments = [
        ...(power.enchantments ?? []),
        enchantment
      ] as unknown as Mutable<typeof power>['enchantments']
    }
  }

  /** Capture a swap as an ordered stat-setting enchantment, not a live inversion. */
  private setSwappedMinionStats(
    ref: EntityRef,
    stats: { attack?: number; health: number },
    action: Record<string, unknown>,
    frame: EffectFrame
  ): void {
    const minion = this.player(ref.participantId).board.find(
      (candidate) => ref.kind === 'minion' && candidate.instanceId === ref.instanceId
    )
    if (!minion || isPermanentBoardObject(minion)) return
    const duration = stringValue(action.duration) ?? 'permanent'
    const health = Math.max(0, stats.health)
    this.addEnchantment(ref, {
      id: this.allocateId(`${frame.source.instanceId}:swap-stats`),
      sourceInstanceId: frame.source.instanceId,
      sourceCardId: frame.sourceCardId,
      ...(stats.attack === undefined
        ? {}
        : { attackOverride: Math.max(0, stats.attack) }),
      healthOverride: health,
      duration,
      ...(duration === 'this-turn' ? { expiresOnTurn: this.draft.turnNumber } : {}),
      ...(duration === 'next-turn'
        ? {
            startsOnTurn: this.draft.turnNumber + 1,
            expiresOnTurn: this.draft.turnNumber + 1
          }
        : {}),
      ...(duration === 'until-next-turn'
        ? {
            expiresOnTurn: this.draft.turnNumber + 1,
            expiresBeforePlayerTurn: frame.controllerId
          }
        : {})
    })
    if (duration === 'next-turn') return
    if (stats.attack !== undefined) minion.attack = Math.max(0, stats.attack)
    minion.maxHealth = health
    minion.health = health
    minion.damageTaken = 0
  }

  private publishContinuousMultipliers(
    target: DraftMinion | Mutable<PlayerHeroState>,
    enchantment: RuntimeEnchantment
  ): void {
    if (
      !enchantment.continuous ||
      (enchantment.startsOnTurn !== undefined &&
        this.draft.turnNumber < enchantment.startsOnTurn) ||
      (enchantment.expiresOnTurn !== undefined &&
        this.draft.turnNumber > enchantment.expiresOnTurn) ||
      (enchantment.duration === 'while-damaged' && target.health >= target.maxHealth) ||
      (enchantment.duration === 'while-source-in-play' &&
        !this.sourceIsInPlay(enchantment.sourceInstanceId)) ||
      (enchantment.duration === 'while-source-equipped' &&
        !this.sourceIsEquipped(enchantment.sourceInstanceId))
    )
      return

    // Derivation resets these fields from stored modifiers before replaying auras.
    // Publish each new aura factor once so effect resolution and previews see it.
    for (const field of [
      'spellDamageMultiplier',
      'healingMultiplier',
      'heroPowerMultiplier'
    ] as const) {
      const multiplier = enchantment[field]
      if (multiplier !== undefined) target[field] = (target[field] ?? 1) * multiplier
    }
  }

  private modifyEntity(
    ref: EntityRef,
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    if (isPermanentBoardObject(this.currentMinion(ref))) return
    const attackBefore = this.readAttack(ref)
    const maximumHealthBefore = this.readMaximumHealth(ref)
    const healthBefore =
      ref.kind === 'minion'
        ? (this.currentMinion(ref)?.health ?? maximumHealthBefore)
        : ref.kind === 'hero'
          ? this.player(ref.participantId).hero.health
          : ref.kind === 'card'
            ? (this.currentCard(ref)?.health ?? maximumHealthBefore)
            : maximumHealthBefore
    const durabilityBefore = this.readDurability(ref)
    const duration = stringValue(action.duration) ?? 'permanent'
    const enchantmentId = frame.continuous
      ? `${frame.source.instanceId}:continuous-enchantment:${ref.instanceId}:${path}`
      : this.allocateId(`${frame.source.instanceId}:enchantment`)
    const attackValue =
      action.attack === undefined
        ? undefined
        : this.valueForStat(action.attack, this.readAttack(ref), frame)
    const healthValue =
      action.health === undefined
        ? undefined
        : this.valueForStat(action.health, this.readMaximumHealth(ref), frame)
    const durabilityValue =
      action.durability === undefined
        ? undefined
        : this.valueForStat(action.durability, this.readDurability(ref), frame)
    // Positive durability modifiers are maximum-durability buffs. A negative
    // weapon durability modifier, however, represents spending a current
    // durability charge (for example Atiesh or Bloodsail Corsair). It must not
    // become a max-durability enchantment, otherwise a weapon can reach zero
    // without entering the normal weapon-death pipeline.
    const weaponDurabilityLoss =
      ref.kind === 'weapon' &&
      !frame.continuous &&
      durabilityValue !== undefined &&
      durabilityValue < durabilityBefore
        ? durabilityBefore - durabilityValue
        : 0
    const attackMultiplier =
      isRecord(action.attack) &&
      action.attack.operation === 'multiply' &&
      typeof action.attack.value === 'number'
        ? action.attack.value
        : undefined
    const healthMultiplier =
      isRecord(action.health) &&
      action.health.operation === 'multiply' &&
      typeof action.health.value === 'number'
        ? action.health.value
        : undefined
    const setsHealth = isRecord(action.health) && action.health.operation === 'set'
    const multiplierValues = {
      ...(typeof action.spellDamageMultiplier === 'number'
        ? { spellDamageMultiplier: action.spellDamageMultiplier }
        : {}),
      ...(typeof action.healingMultiplier === 'number'
        ? { healingMultiplier: action.healingMultiplier }
        : {}),
      ...(typeof action.heroPowerMultiplier === 'number'
        ? { heroPowerMultiplier: action.heroPowerMultiplier }
        : {}),
      ...(typeof action.maximumDamageTaken === 'number'
        ? { maximumDamageTaken: action.maximumDamageTaken }
        : {}),
      ...(typeof action.damageTakenMultiplier === 'number'
        ? { damageTakenMultiplier: action.damageTakenMultiplier }
        : {})
    }
    const enchantment: RuntimeEnchantment = {
      id: enchantmentId,
      sourceInstanceId: frame.source.instanceId,
      sourceCardId: frame.sourceCardId,
      ...(attackValue === undefined || attackMultiplier !== undefined
        ? {}
        : { attackDelta: attackValue - this.readAttack(ref) }),
      ...(attackMultiplier === undefined ? {} : { attackMultiplier }),
      ...(healthValue === undefined || healthMultiplier !== undefined
        ? {}
        : {
            healthDelta: healthValue - this.readMaximumHealth(ref),
            maximumHealthDelta: healthValue - this.readMaximumHealth(ref)
          }),
      ...(healthMultiplier === undefined ? {} : { healthMultiplier }),
      ...(durabilityValue === undefined || weaponDurabilityLoss > 0
        ? {}
        : { durabilityDelta: durabilityValue - durabilityBefore }),
      ...(typeof action.minimumHealth === 'number'
        ? { minimumHealth: action.minimumHealth }
        : {}),
      ...(typeof action.friendlyMinionMinimumHealth === 'number'
        ? { friendlyMinionMinimumHealth: action.friendlyMinionMinimumHealth }
        : {}),
      ...multiplierValues,
      duration,
      ...(duration === 'this-turn' ? { expiresOnTurn: this.draft.turnNumber } : {}),
      ...(duration === 'next-turn'
        ? {
            startsOnTurn: this.draft.turnNumber + 1,
            expiresOnTurn: this.draft.turnNumber + 1
          }
        : {}),
      ...(duration === 'until-next-turn'
        ? {
            expiresOnTurn: this.draft.turnNumber + 1,
            expiresBeforePlayerTurn: frame.controllerId
          }
        : {}),
      ...(duration === 'this-attack' ? { expiresOnAttack: this.draft.turnNumber } : {}),
      ...(frame.continuous ? { continuous: true } : {})
    }
    this.addEnchantment(ref, enchantment)
    let weaponBroken = false
    if (ref.kind === 'minion') {
      this.updateMinion(ref, (minion) => {
        if (action.attack !== undefined)
          minion.attack = Math.max(0, attackValue ?? minion.attack)
        if (action.health !== undefined) {
          const nextMaximum = Math.max(1, healthValue ?? minion.maxHealth)
          const previousMaximum = minion.maxHealth
          minion.maxHealth = nextMaximum
          minion.health = setsHealth
            ? nextMaximum
            : healthAfterMaximumChange(minion.health, previousMaximum, nextMaximum)
          minion.damageTaken = Math.max(0, minion.maxHealth - minion.health)
        }
        if (action.minimumHealth !== undefined)
          minion.health = Math.max(minion.health, Number(action.minimumHealth))
      })
    } else if (ref.kind === 'hero') {
      const player = this.player(ref.participantId)
      if (action.attack !== undefined)
        player.hero.attack = Math.max(0, attackValue ?? player.hero.attack)
      if (action.health !== undefined) {
        const nextMaximum = Math.max(1, healthValue ?? player.hero.maxHealth)
        const delta = nextMaximum - player.hero.maxHealth
        player.hero.maxHealth = nextMaximum
        player.hero.health = clamp(player.hero.health + delta, 0, nextMaximum)
      }
      if (typeof action.maximumDamageTaken === 'number')
        player.hero.maximumDamageTaken = Math.min(
          player.hero.maximumDamageTaken ?? Number.POSITIVE_INFINITY,
          action.maximumDamageTaken
        )
      if (typeof action.damageTakenMultiplier === 'number')
        player.hero.damageTakenMultiplier =
          (player.hero.damageTakenMultiplier ?? 1) * action.damageTakenMultiplier
    } else if (ref.kind === 'weapon') {
      const weapon = this.player(ref.participantId).weapon
      if (weapon) {
        if (action.attack !== undefined)
          weapon.attack = Math.max(0, attackValue ?? weapon.attack)
      }
      if (weaponDurabilityLoss > 0)
        weaponBroken = this.applyWeaponDurabilityLoss(ref, weaponDurabilityLoss)
    } else if (ref.kind === 'card') {
      const card = this.currentCard(ref)
      const definition = card ? cardDefinition(card.cardId) : undefined
      if (card) {
        const definitionAttack = definition?.type === 'Minion' ? definition.attack : 0
        const definitionHealth = definition?.type === 'Minion' ? definition.health : 1
        if (action.attack !== undefined)
          card.attack = Math.max(0, attackValue ?? card.attack ?? definitionAttack)
        if (action.health !== undefined)
          card.health = Math.max(1, healthValue ?? card.health ?? definitionHealth)
      }
    }
    if (ref.kind === 'weapon' && action.durability !== undefined)
      this.recomputeContinuousEffects()
    const attackAfter = this.readAttack(ref)
    const maximumHealthAfter = this.readMaximumHealth(ref)
    const healthAfter =
      ref.kind === 'minion'
        ? (this.currentMinion(ref)?.health ?? maximumHealthAfter)
        : ref.kind === 'hero'
          ? this.player(ref.participantId).hero.health
          : ref.kind === 'card'
            ? (this.currentCard(ref)?.health ?? maximumHealthAfter)
            : maximumHealthAfter
    const durabilityAfter = this.readDurability(ref)
    this.emit(frame, 'modify', path, {
      target: ref.instanceId,
      duration,
      attackBefore,
      attackAfter,
      healthBefore,
      healthAfter,
      maximumHealthBefore,
      maximumHealthAfter,
      durabilityBefore,
      durabilityAfter
    })
    if (weaponBroken) this.queueWeaponDeath(ref)
  }

  private readAttack(ref: EntityRef): number {
    if (ref.kind === 'minion') return this.currentMinion(ref)?.attack ?? 0
    if (ref.kind === 'weapon') {
      const equipped = this.player(ref.participantId).weapon
      if (equipped?.instanceId === ref.instanceId) return equipped.attack
      return (
        this.pendingWeaponDeaths.get(ref.instanceId)?.weapon.attack ??
        this.deadSources.get(ref.instanceId)?.weapon?.attack ??
        0
      )
    }
    if (ref.kind === 'hero') return this.player(ref.participantId).hero.attack
    if (ref.kind === 'card') {
      const card = this.currentCard(ref)
      // Catalog and event references may have no live zone instance.
      const cardId = card?.cardId ?? ref.cardId
      const definition = cardId ? cardDefinition(cardId) : undefined
      return (
        card?.attack ??
        (definition?.type === 'Minion' || definition?.type === 'Weapon'
          ? definition.attack
          : 0)
      )
    }
    return 0
  }

  private readCost(ref: EntityRef): number {
    if (ref.kind === 'card') {
      const card = this.currentCard(ref)
      return (
        card?.currentCost ??
        card?.baseCost ??
        cardDefinition(ref.cardId ?? ('' as CardId))?.cost ??
        0
      )
    }
    if (ref.kind === 'hero-power') return this.player(ref.participantId).heroPower.cost
    return 0
  }

  private costForEntity(ref: EntityRef | undefined): number | undefined {
    if (!ref) return undefined
    if (ref.kind === 'card') return this.readCost(ref)
    return ref.cardId ? cardDefinition(ref.cardId)?.cost : undefined
  }

  private readMaximumHealth(ref: EntityRef): number {
    if (ref.kind === 'minion') return this.currentMinion(ref)?.maxHealth ?? 0
    if (ref.kind === 'hero') return this.player(ref.participantId).hero.maxHealth
    if (ref.kind === 'card') {
      const card = this.currentCard(ref)
      // Catalog and event references may have no live zone instance.
      const cardId = card?.cardId ?? ref.cardId
      const definition = cardId ? cardDefinition(cardId) : undefined
      return card?.health ?? (definition?.type === 'Minion' ? definition.health : 0)
    }
    return 0
  }

  private readDurability(ref: EntityRef): number {
    if (ref.kind === 'card') {
      const card = this.currentCard(ref)
      const definition = card ? cardDefinition(card.cardId) : undefined
      if (definition?.type !== 'Weapon') return 0
      return (
        definition.durability +
        (card?.enchantments ?? []).reduce(
          (sum, enchantment) => sum + (enchantment.durabilityDelta ?? 0),
          0
        )
      )
    }
    if (ref.kind !== 'weapon') return 0
    const equipped = this.player(ref.participantId).weapon
    if (equipped?.instanceId === ref.instanceId) return equipped.durability
    return (
      this.pendingWeaponDeaths.get(ref.instanceId)?.weapon.durability ??
      this.deadSources.get(ref.instanceId)?.weapon?.durability ??
      0
    )
  }

  private sourceIsSpell(frame: EffectFrame): boolean {
    return Boolean(
      frame.sourceCardId && cardDefinition(frame.sourceCardId)?.type === 'Spell'
    )
  }

  private effectMultiplier(
    participantId: PlayerId,
    field: 'healingMultiplier' | 'heroPowerMultiplier' | 'spellDamageMultiplier'
  ): number {
    const player = this.player(participantId)
    if (field === 'spellDamageMultiplier') return spellDamageMultiplier(player)
    return [
      player.hero[field] ?? 1,
      ...player.board
        .filter((minion) => !minion.dormant)
        .map((minion) => minion[field] ?? 1)
    ].reduce((value, multiplier) => value * Math.max(0, multiplier), 1)
  }

  private spellDamageBonus(participantId: PlayerId): number {
    return spellDamageBonus(this.player(participantId))
  }

  private hasKeyword(ref: EntityRef, keyword: CardKeyword): boolean {
    if (ref.kind === 'card') {
      const card = this.currentCard(ref)
      const cardId = card?.cardId ?? ref.cardId
      const keywords = new Set(cardId ? (cardDefinition(cardId)?.keywords ?? []) : [])
      for (const enchantment of card?.enchantments ?? []) {
        for (const added of enchantment.keywords ?? []) keywords.add(added)
        for (const removed of enchantment.removedKeywords ?? [])
          keywords.delete(removed)
      }
      return keywords.has(keyword)
    }
    if (ref.kind === 'minion') {
      const minion = this.currentMinion(ref)
      if (!minion) return false
      if (
        keyword === 'lifesteal' &&
        hasJainaElementalLifesteal(minion.cardId, this.player(ref.participantId).heroId)
      )
        return true
      const keywords = effectiveBoardMinionKeywords(minion, this.draft.turnNumber)
      if (!keywords.includes(keyword)) return false
      if (keyword === 'divine-shield') return minion.divineShield === true
      if (keyword === 'stealth') return minion.stealth === true
      if (keyword === 'immune') return minion.immune === true
      if (keyword === 'spell-immune') return minion.spellImmune === true
      return true
    }
    if (ref.kind === 'weapon') {
      const weapon = this.player(ref.participantId).weapon
      return (
        weapon?.instanceId === ref.instanceId &&
        effectiveBoardMinionKeywords(
          { ...weapon, keywords: cardDefinition(weapon.cardId)?.keywords },
          this.draft.turnNumber
        ).includes(keyword)
      )
    }
    if (ref.kind === 'hero') {
      const player = this.player(ref.participantId)
      const hero = player.hero
      if (
        keyword === 'lifesteal' &&
        player.weapon !== null &&
        cardDefinition(player.weapon.cardId)?.keywords.includes('lifesteal')
      )
        return true
      const keywords = new Set(hero.keywords ?? [])
      for (const enchantment of hero.enchantments ?? []) {
        if (
          (enchantment.startsOnTurn !== undefined &&
            this.draft.turnNumber < enchantment.startsOnTurn) ||
          (enchantment.duration === 'while-damaged' && hero.health >= hero.maxHealth)
        )
          continue
        for (const granted of enchantment.keywords ?? []) keywords.add(granted)
        for (const removed of enchantment.removedKeywords ?? [])
          keywords.delete(removed)
      }
      if (keyword === 'immune') return keywords.has(keyword) && hero.immune === true
      if (keyword === 'spell-immune')
        return keywords.has(keyword) && hero.spellImmune === true
      return keywords.has(keyword)
    }
    return false
  }

  private setKeyword(
    ref: EntityRef,
    keyword: CardKeyword,
    enabled: boolean,
    frame?: EffectFrame,
    path = 'keyword',
    duration = 'permanent',
    amount = 1
  ): void {
    const lostDivineShield =
      keyword === 'divine-shield' && !enabled && this.hasKeyword(ref, keyword)
    if (frame) {
      const enchantment: RuntimeEnchantment = {
        id: frame.continuous
          ? `${frame.source.instanceId}:continuous-keyword:${ref.instanceId}:${path}`
          : this.allocateId(`${frame.source.instanceId}:keyword`),
        sourceInstanceId: frame.source.instanceId,
        sourceCardId: frame.sourceCardId,
        ...(enabled ? { keywords: [keyword] } : { removedKeywords: [keyword] }),
        ...(keyword === 'spell-damage' && enabled ? { spellDamageDelta: amount } : {}),
        duration: frame.continuous ? 'while-source-in-play' : duration,
        ...(duration === 'this-turn' ? { expiresOnTurn: this.draft.turnNumber } : {}),
        ...(duration === 'next-turn'
          ? {
              startsOnTurn: this.draft.turnNumber + 1,
              expiresOnTurn: this.draft.turnNumber + 1
            }
          : {}),
        ...(duration === 'until-next-turn'
          ? {
              expiresOnTurn: this.draft.turnNumber + 1,
              expiresBeforePlayerTurn: frame.controllerId
            }
          : {}),
        ...(duration === 'this-attack'
          ? { expiresOnAttack: this.draft.turnNumber }
          : {}),
        ...(frame.continuous ? { continuous: true } : {})
      }
      this.addEnchantment(ref, enchantment)
      if (ref.kind === 'hero' && keyword === 'immune') {
        // Continuous auras run after base flags are derived. Publish immunity
        // immediately for damage checks and the renderer, including attack buffs.
        const hero = this.player(ref.participantId).hero
        hero.immune = effectiveBoardMinionKeywords(
          { ...hero, keywords: hero.baseKeywords ?? hero.keywords },
          this.draft.turnNumber
        ).includes('immune')
      }
      if (ref.kind === 'hero' && keyword === 'spell-immune') {
        const hero = this.player(ref.participantId).hero
        hero.spellImmune = effectiveBoardMinionKeywords(
          { ...hero, keywords: hero.baseKeywords ?? hero.keywords },
          this.draft.turnNumber
        ).includes('spell-immune')
      }
      if (ref.kind === 'minion' && keyword === 'spell-immune') {
        // Auras are applied after base flags are derived, so publish Elusive now.
        this.updateMinion(ref, (minion) => {
          minion.spellImmune = effectiveBoardMinionKeywords(
            minion,
            this.draft.turnNumber
          ).includes('spell-immune')
        })
      }
      if (
        ref.kind === 'minion' &&
        (keyword === 'windfury' || keyword === 'mega-windfury')
      ) {
        // Continuous keyword auras run after the base attack limit is derived.
        // Publish the effective limit so legality and AI see the extra attacks.
        this.updateMinion(ref, (minion) => {
          minion.maxAttacksPerTurn = attacksPerTurnForKeywords(
            new Set(effectiveBoardMinionKeywords(minion, this.draft.turnNumber))
          )
        })
      }
      if (ref.kind === 'hero' && keyword === 'spell-damage') {
        const hero = this.player(ref.participantId).hero
        hero.spellDamage = enabled ? (hero.spellDamage ?? 0) + amount : 0
      }
      if (lostDivineShield && !frame.continuous) this.notifyDivineShieldLost(ref)
      if (ref.kind === 'minion' && enabled) {
        this.updateMinion(ref, (minion) => {
          if (keyword === 'divine-shield') minion.divineShieldConsumed = false
          if (keyword === 'stealth') minion.stealthRevealed = false
        })
      }
      return
    }
    if (ref.kind === 'minion') {
      this.updateMinion(ref, (minion) => {
        const keywords = new Set<CardKeyword>(minion.keywords ?? [])
        if (enabled) keywords.add(keyword)
        else keywords.delete(keyword)
        minion.keywords = [...keywords]
        if (keyword === 'divine-shield') {
          minion.divineShield = enabled
          minion.divineShieldConsumed = !enabled
        }
        if (keyword === 'stealth') {
          minion.stealth = enabled
          minion.stealthRevealed = !enabled
        }
        if (keyword === 'immune') minion.immune = enabled
        if (keyword === 'spell-immune') minion.spellImmune = enabled
      })
      if (lostDivineShield) this.notifyDivineShieldLost(ref)
      return
    }
    if (ref.kind === 'hero') {
      const hero = this.player(ref.participantId).hero
      const keywords = new Set<CardKeyword>(hero.keywords ?? [])
      if (enabled) keywords.add(keyword)
      else keywords.delete(keyword)
      hero.keywords = [...keywords]
      if (keyword === 'immune') hero.immune = enabled
      if (keyword === 'spell-immune') hero.spellImmune = enabled
    }
  }

  private notifyDivineShieldLost(ref: EntityRef): void {
    this.emitSemantic({
      type: 'divine-shield-lost',
      source: ref,
      target: ref,
      controllerId: ref.participantId,
      targetControllerId: ref.participantId,
      ...(ref.cardId ? { cardId: ref.cardId } : {})
    })
  }

  private damageAmounts(
    ref: EntityRef,
    amount: number,
    frame: EffectFrame,
    options: {
      readonly skipSpellScaling?: boolean
      readonly spellDamageBonusMultiplier?: number
      readonly skipLifesteal?: boolean
    } = {}
  ): {
    readonly requested: number
    readonly scaledDamage: number
    readonly displayAmount: number
  } {
    const spellBonus =
      !options.skipSpellScaling && this.sourceIsSpell(frame)
        ? this.spellDamageBonus(frame.controllerId) *
          Math.max(0, options.spellDamageBonusMultiplier ?? 1)
        : 0
    const requested = Math.max(0, integer(amount) + spellBonus)
    const damageMultiplier = options.skipSpellScaling
      ? 1
      : frame.isHeroPower
        ? this.effectMultiplier(frame.controllerId, 'heroPowerMultiplier')
        : this.sourceIsSpell(frame)
          ? this.effectMultiplier(frame.controllerId, 'spellDamageMultiplier')
          : 1
    const scaledDamage = scaleSpellDamage(amount, spellBonus, damageMultiplier)
    const displayAmount =
      ref.kind === 'hero'
        ? Math.max(
            0,
            integer(
              Math.min(
                scaledDamage,
                this.player(ref.participantId).hero.maximumDamageTaken ??
                  Number.POSITIVE_INFINITY
              ) * (this.player(ref.participantId).hero.damageTakenMultiplier ?? 1)
            )
          )
        : scaledDamage
    return { requested, scaledDamage, displayAmount }
  }

  private applyDamage(
    ref: EntityRef,
    amount: number,
    frame: EffectFrame,
    path: string,
    options: Parameters<EffectRuntime['applyDamageNow']>[4] = {}
  ): number {
    const apply = (): number => this.applyDamageNow(ref, amount, frame, path, options)
    return this.pendingDamageConsequences ? apply() : this.runDamageStep(apply)
  }

  private applyDamageNow(
    ref: EntityRef,
    amount: number,
    frame: EffectFrame,
    path: string,
    options: {
      readonly skipSpellScaling?: boolean
      readonly spellDamageBonusMultiplier?: number
      readonly skipLifesteal?: boolean
    } = {}
  ): number {
    if (ref.kind === 'minion' && this.currentMinion(ref)?.dormant) {
      this.emit(frame, 'damage', path, {
        target: ref.instanceId,
        amount: Math.max(0, integer(amount)),
        actualDamage: 0,
        prevented: true
      })
      return 0
    }
    if (ref.kind === 'hero') {
      const redirect = this.heroDamageRedirect(ref.participantId)
      if (redirect)
        return this.applyDamage(redirect, amount, frame, `${path}.redirect`, options)
    }
    const { requested, scaledDamage, displayAmount } = this.damageAmounts(
      ref,
      amount,
      frame,
      options
    )
    if (requested === 0) {
      this.emit(frame, 'damage', path, {
        target: ref.instanceId,
        amount: 0,
        displayAmount: 0,
        actualDamage: 0
      })
      return 0
    }
    // Elusive (spell-immune) restricts chosen targets, not damage resolution.
    if (this.hasKeyword(ref, 'immune')) {
      this.emit(frame, 'damage', path, {
        target: ref.instanceId,
        amount: requested,
        displayAmount,
        actualDamage: 0,
        prevented: true
      })
      return 0
    }
    if (ref.kind === 'minion' && this.hasKeyword(ref, 'divine-shield')) {
      this.updateMinion(ref, (minion) => {
        minion.divineShield = false
        minion.divineShieldConsumed = true
      })
      this.emit(frame, 'damage', path, {
        target: ref.instanceId,
        amount: requested,
        displayAmount,
        actualDamage: 0,
        shieldConsumed: true
      })
      this.notifyDivineShieldLost(ref)
      return 0
    }
    let actualDamage = displayAmount
    let effectiveDamage: number
    let minionLifestealDamage: number | undefined
    if (ref.kind === 'hero') {
      const player = this.player(ref.participantId)
      const armorDamage = Math.min(player.hero.armor, actualDamage)
      const healthBefore = player.hero.health
      const armorBefore = player.hero.armor
      player.hero.armor -= armorDamage
      actualDamage -= armorDamage
      const healthAfter = Math.max(0, player.hero.health - actualDamage)
      player.hero.health = healthAfter
      player.hero.damageTaken = Math.max(0, player.hero.maxHealth - healthAfter)
      let totalDamage = armorDamage + actualDamage
      let effectiveArmorDamage = armorDamage
      this.historyUpdate((history) => {
        history.damageDealtThisTurn += totalDamage
        history.damageTakenThisTurn += totalDamage
      })
      if (healthAfter === 0) {
        const lethal: SemanticEvent = {
          sequence: this.semanticSequence++,
          type: 'hero-would-die',
          source: frame.source,
          target: ref,
          controllerId: frame.controllerId,
          targetControllerId: ref.participantId,
          damage: actualDamage,
          amount: actualDamage
        }
        this.resolveEvent(lethal)
        if (lethal.prevented) {
          const rolledBackDamage = totalDamage
          player.hero.health = healthBefore
          player.hero.armor = armorBefore
          player.hero.damageTaken = Math.max(0, player.hero.maxHealth - healthBefore)
          actualDamage = 0
          totalDamage = 0
          effectiveArmorDamage = 0
          this.historyUpdate((history) => {
            history.damageDealtThisTurn = Math.max(
              0,
              history.damageDealtThisTurn - rolledBackDamage
            )
            history.damageTakenThisTurn = Math.max(
              0,
              history.damageTakenThisTurn - rolledBackDamage
            )
          })
          this.recomputeContinuousEffects()
        }
      }
      this.emit(frame, 'damage', path, {
        target: ref.instanceId,
        amount: scaledDamage,
        displayAmount,
        actualDamage,
        armorDamage: effectiveArmorDamage,
        healthBefore,
        healthAfter: player.hero.health,
        armorAfter: player.hero.armor
      })
      effectiveDamage = totalDamage
    } else if (ref.kind === 'minion') {
      const minion = this.currentMinion(ref)
      if (!minion) return 0
      const minimumHealth = (minion.enchantments ?? []).reduce(
        (minimum, enchantment) => {
          const active =
            (enchantment.startsOnTurn === undefined ||
              this.draft.turnNumber >= enchantment.startsOnTurn) &&
            (enchantment.expiresOnTurn === undefined ||
              this.draft.turnNumber <= enchantment.expiresOnTurn) &&
            (enchantment.duration !== 'while-damaged' ||
              minion.health < minion.maxHealth) &&
            (enchantment.duration !== 'while-source-in-play' ||
              this.sourceIsInPlay(enchantment.sourceInstanceId))
          return active ? Math.max(minimum, enchantment.minimumHealth ?? 0) : minimum
        },
        (this.player(ref.participantId).hero.enchantments ?? []).reduce(
          (minimum, enchantment) =>
            (enchantment.startsOnTurn === undefined ||
              enchantment.startsOnTurn <= this.draft.turnNumber) &&
            (enchantment.expiresOnTurn === undefined ||
              enchantment.expiresOnTurn >= this.draft.turnNumber)
              ? Math.max(minimum, enchantment.friendlyMinionMinimumHealth ?? 0)
              : minimum,
          0
        )
      )
      // Lifesteal includes overkill, but cannot include damage prevented by a
      // minimum-health effect. Keep health-loss accounting unchanged.
      minionLifestealDamage =
        minimumHealth > 0
          ? Math.min(actualDamage, Math.max(0, minion.health - minimumHealth))
          : actualDamage
      actualDamage = Math.min(actualDamage, Math.max(0, minion.health - minimumHealth))
      minion.health = Math.max(minimumHealth, minion.health - actualDamage)
      minion.damageTaken = Math.max(0, minion.maxHealth - minion.health)
      this.historyUpdate((history) => {
        history.damageDealtThisTurn += actualDamage
        history.damageTakenThisTurn += actualDamage
      })
      this.emit(frame, 'damage', path, {
        target: ref.instanceId,
        amount: scaledDamage,
        displayAmount,
        actualDamage,
        healthAfter: minion.health
      })
      effectiveDamage = actualDamage
    } else {
      this.emit(frame, 'damage', path, {
        target: ref.instanceId,
        amount: scaledDamage,
        displayAmount,
        actualDamage: 0
      })
      return 0
    }
    if (effectiveDamage <= 0) return 0
    frame.damageDealt += effectiveDamage
    if (ref.kind === 'hero') {
      this.emitSemantic({
        type: 'hero-damaged',
        source: frame.source,
        target: ref,
        controllerId: frame.controllerId,
        targetControllerId: ref.participantId,
        damage: effectiveDamage,
        amount: effectiveDamage,
        kind: 'damage'
      })
    }
    this.emitSemantic({
      type: 'damage-dealt',
      source: frame.source,
      target: ref,
      vfxGroupId: this.actionVfxGroupId(frame, path),
      controllerId: frame.controllerId,
      targetControllerId: ref.participantId,
      damage: effectiveDamage,
      amount: effectiveDamage,
      kind: 'damage'
    })
    if (
      !options.skipLifesteal &&
      !frame.skipLifesteal &&
      (frame.source.kind === 'minion' ||
        frame.source.kind === 'hero' ||
        frame.source.kind === 'weapon' ||
        (frame.source.kind === 'card' && this.sourceIsSpell(frame))) &&
      this.hasKeyword(frame.source, 'lifesteal')
    ) {
      const lifestealFrame = {
        ...cloneFrame(frame, `${path}.lifesteal`),
        skipLifesteal: true
      }
      const restore = (): void => {
        this.applyRestore(
          {
            instanceId: `${frame.controllerId}:hero`,
            kind: 'hero',
            participantId: frame.controllerId,
            zone: 'hero'
          },
          minionLifestealDamage ?? effectiveDamage,
          lifestealFrame,
          `${path}.lifesteal`,
          {
            // This amount already includes the originating damage's spell scaling.
            skipReplacementSpellScaling: true,
            forceHealthReplacement: this.hasHealthReplacement(
              frame.controllerId,
              frame,
              true
            )
          }
        )
      }
      if (this.pendingDamageConsequences) this.pendingDamageConsequences.push(restore)
      else restore()
    }
    return effectiveDamage
  }

  private hasHealthReplacement(
    participantId: PlayerId,
    frame: EffectFrame,
    includeMinionEffects = false
  ): boolean {
    if (!includeMinionEffects && !this.sourceIsSpell(frame) && !frame.isHeroPower)
      return false
    const hero = this.player(participantId).hero
    const activeStoredReplacement = (hero.enchantments ?? []).some(
      (enchantment) =>
        enchantment.replacesEvent === 'health-restored' &&
        enchantment.eventReplacement === 'damage' &&
        (enchantment.startsOnTurn === undefined ||
          enchantment.startsOnTurn <= this.draft.turnNumber) &&
        (enchantment.expiresOnTurn === undefined ||
          enchantment.expiresOnTurn >= this.draft.turnNumber) &&
        (!enchantment.continuous ||
          this.sourceIsInPlay(enchantment.sourceInstanceId) ||
          this.sourceIsEquipped(enchantment.sourceInstanceId))
    )
    if (activeStoredReplacement) return true
    return this.player(participantId).board.some(
      (minion) =>
        !minion.silenced &&
        !minion.dormant &&
        (cardDefinition(minion.cardId)?.effects ?? []).some(
          (effect) =>
            effect.trigger === 'aura' &&
            effect.actions?.some(
              (action) =>
                action.action === 'replace-event' && action.event === 'health-restored'
            )
        )
    )
  }

  private applyRestore(
    ref: EntityRef,
    amount: number,
    frame: EffectFrame,
    path: string,
    options: {
      readonly forceHealthReplacement?: boolean
      readonly skipReplacementSpellScaling?: boolean
      readonly visualHandled?: boolean
    } = {}
  ): number {
    // Lifesteal enters here directly, including copied/granted keywords and Jaina.
    // Its frame must own a separate cue rather than inherit the damage visual.
    if (
      !options.visualHandled &&
      this.activeVfxGroup?.frame !== frame &&
      !this.deriving
    ) {
      let restored = 0
      const replaced =
        options.forceHealthReplacement ||
        this.hasHealthReplacement(frame.controllerId, frame)
      this.withActionVfx(
        frame,
        [
          {
            action: { vfx: replaced ? 'shadow-missile-small' : 'heal-target' },
            path,
            targets: [ref]
          }
        ],
        () => {
          restored = this.applyRestore(ref, amount, frame, path, {
            ...options,
            visualHandled: true
          })
        }
      )
      return restored
    }
    const target =
      ref.kind === 'hero'
        ? this.player(ref.participantId).hero
        : this.currentMinion(ref)
    if (
      !target ||
      (ref.kind === 'minion' && isPermanentBoardObject(this.currentMinion(ref)))
    )
      return 0
    const maximum = ref.kind === 'hero' ? target.maxHealth : target.maxHealth
    const before = target.health
    const fullAmount = Number.isFinite(amount)
      ? Math.max(0, integer(amount))
      : Math.max(0, maximum - before)
    const multiplier = this.sourceIsSpell(frame)
      ? this.effectMultiplier(frame.controllerId, 'healingMultiplier')
      : frame.isHeroPower
        ? this.effectMultiplier(frame.controllerId, 'heroPowerMultiplier')
        : 1
    const displayAmount = Math.max(0, integer(fullAmount * multiplier))
    if (
      (options.forceHealthReplacement ||
        this.hasHealthReplacement(frame.controllerId, frame)) &&
      displayAmount > 0
    ) {
      const replacementFrame = cloneFrame(frame, `${path}.replace-event`)
      const visualGroup = this.activeVfxGroup
      if (visualGroup?.frame === frame)
        this.activeVfxGroup = { ...visualGroup, frame: replacementFrame }
      try {
        this.applyDamage(ref, displayAmount, replacementFrame, `${path}.replacement`, {
          skipSpellScaling: options.skipReplacementSpellScaling
        })
      } finally {
        this.activeVfxGroup = visualGroup
      }
      this.emit(frame, 'restore', path, {
        target: ref.instanceId,
        amount: displayAmount,
        displayAmount,
        replaced: true
      })
      return displayAmount
    }
    const healed = Math.max(0, Math.min(maximum, before + displayAmount) - before)
    if (healed === 0) {
      this.emit(frame, 'restore', path, {
        target: ref.instanceId,
        amount: 0,
        displayAmount,
        healthAfter: before
      })
      if (displayAmount > 0)
        this.emitSemantic({
          type: 'health-restored',
          source: frame.source,
          target: ref,
          controllerId: frame.controllerId,
          targetControllerId: ref.participantId,
          amount: 0,
          kind: 'heal',
          overheal: true
        })
      return 0
    }
    target.health += healed
    if (ref.kind === 'hero')
      target.damageTaken = Math.max(0, target.maxHealth - target.health)
    else target.damageTaken = Math.max(0, target.maxHealth - target.health)
    this.historyUpdate((history) => {
      history.healingThisTurn += healed
    })
    this.emit(frame, 'restore', path, {
      target: ref.instanceId,
      amount: healed,
      displayAmount,
      healthAfter: target.health
    })
    this.emitSemantic({
      type: 'health-restored',
      source: frame.source,
      target: ref,
      controllerId: frame.controllerId,
      targetControllerId: ref.participantId,
      amount: healed,
      damage: healed,
      kind: 'heal',
      overheal: displayAmount > healed
    })
    return healed
  }

  /** A passive hero-power aura; callers choose summon/phase aura-update boundaries. */
  private resolveFourHorsemen(): void {
    if (this.deriving || this.draft.phase !== 'turns') return
    // Capture both sides before applying either destruction, preserving simultaneous lethal.
    const completed = this.draft.players.flatMap((player) => {
      const power = HERO_POWER_CATALOG.get(player.heroPower.id)
      if (
        this.resolvedHorsemenPlayers.has(player.participantId) ||
        player.hero.health <= 0 ||
        this.player(this.queries.otherPlayer(player.participantId)).hero.health <= 0 ||
        power?.effect.kind !== 'summon-horseman-and-destroy-if-complete' ||
        this.heroPowerUseLimit(player.participantId) === 0
      )
        return []
      const horsemen = power.effect.cardIds.flatMap((cardId) => {
        const minion = player.board.find(
          (entry) => entry.cardId === cardId && entry.health > 0 && !entry.dormant
        )
        return minion ? [minion.instanceId] : []
      })
      return horsemen.length === power.effect.cardIds.length
        ? [{ participantId: player.participantId, horsemen, vfx: power.effect.vfx }]
        : []
    })
    for (const { participantId, horsemen, vfx } of completed) {
      this.resolvedHorsemenPlayers.add(participantId)
      const target: EntityRef = {
        instanceId: `${this.queries.otherPlayer(participantId)}:hero`,
        kind: 'hero',
        participantId: this.queries.otherPlayer(participantId),
        zone: 'hero'
      }
      const frame = this.frameFor(
        {
          instanceId: `${participantId}:hero-power`,
          kind: 'hero-power',
          participantId,
          zone: 'hero-power'
        },
        null,
        []
      )
      const path = 'hero-power.four-horsemen.destroy-enemy-hero'
      this.withActionVfx(
        frame,
        [{ action: { action: 'destroy', vfx }, path, targets: [target] }],
        () => this.directDestroy(target, frame, path),
        horsemen
      )
    }
  }

  private processDeaths(force = false): void {
    // Death effects can create new lethal minions, but those deaths are not
    // checked until the current death event has finished resolving.
    // Only explicit intermediate checkpoints may bypass the enclosing phase.
    if (this.deathResolutionDepth > 0 || (!force && this.effectPhaseDepth > 0)) return

    type DeadMinionEntry = {
      readonly player: DraftPlayer
      readonly minion: DraftMinion
      readonly index: number
      readonly playerIndex: number
    }
    type DeathEntry = {
      readonly source: EntityRef
      readonly playOrder?: number
      readonly fallbackOrder: number
    }

    while (true) {
      const dead: DeadMinionEntry[] = []
      for (const [playerIndex, player] of this.draft.players.entries()) {
        player.board.forEach((minion, index) => {
          if (!isPermanentBoardObject(minion) && minion.health <= 0)
            dead.push({
              player,
              minion: minion as DraftMinion,
              index,
              playerIndex
            })
        })
      }
      const weapons = [...this.pendingWeaponDeaths.values()]
      if (dead.length === 0 && weapons.length === 0) {
        this.resolveFourHorsemen()
        return
      }
      this.step('checkpoint.death-batch', 'death-batch')

      // A death batch is captured before any Deathrattle runs. The timestamp
      // records the entity's most recent entry into play; older fixtures fall
      // back to their stable creation ordinal and then board order.
      dead.sort((left, right) => {
        const leftOrdinal = left.minion.playOrder ?? left.minion.creationOrdinal
        const rightOrdinal = right.minion.playOrder ?? right.minion.creationOrdinal
        if (
          leftOrdinal !== undefined &&
          rightOrdinal !== undefined &&
          leftOrdinal !== rightOrdinal
        )
          return leftOrdinal - rightOrdinal
        if (leftOrdinal !== undefined && rightOrdinal === undefined) return -1
        if (leftOrdinal === undefined && rightOrdinal !== undefined) return 1
        return left.playerIndex - right.playerIndex || left.index - right.index
      })
      const deadKeys = new Set(dead.map((entry) => entry.minion.instanceId))
      const deathEntries: DeathEntry[] = []
      const boardOrders = new Map(
        this.draft.players.map((player) => [
          player.participantId,
          player.board.map((minion) => minion.instanceId)
        ])
      )

      for (const entry of dead) {
        this.replaceBoard(
          entry.player,
          entry.player.board.filter((minion) => !deadKeys.has(minion.instanceId))
        )
        const snapshot = clonePlain(entry.minion) as DraftMinion
        const graveyardEntry: Mutable<GraveyardMinion> = {
          minion: snapshot,
          ownerId: entry.minion.ownerId ?? entry.player.participantId,
          controllerId: entry.minion.controllerId ?? entry.player.participantId,
          diedOnTurn: this.draft.turnNumber,
          deathOrdinal: this.nextEntityOrdinal
        }
        this.nextEntityOrdinal += 1
        this.appendGraveyard(entry.player, graveyardEntry)
        const source: EntityRef = {
          instanceId: entry.minion.instanceId,
          kind: 'minion',
          participantId: entry.player.participantId,
          zone: 'graveyard',
          cardId: entry.minion.cardId
        }
        const rememberedPosition = Math.max(
          0,
          entry.index -
            dead
              .slice(0, dead.indexOf(entry))
              .filter(
                (previous) =>
                  previous.playerIndex === entry.playerIndex &&
                  previous.index < entry.index
              ).length
        )
        this.deadSources.set(source.instanceId, {
          source,
          blocks: this.actionBlocksFor(source, 'deathrattle'),
          position: rememberedPosition,
          boardOrder: boardOrders.get(entry.player.participantId),
          playOrder: entry.minion.playOrder ?? entry.minion.creationOrdinal
        })
        deathEntries.push({
          source,
          playOrder: entry.minion.playOrder ?? entry.minion.creationOrdinal,
          fallbackOrder: entry.playerIndex * 1000 + entry.index
        })
        this.historyUpdate((history) => {
          history.minionsDiedThisTurn = [
            ...history.minionsDiedThisTurn,
            entry.minion.cardId
          ]
          history.cardsDiedThisGame = [
            ...history.cardsDiedThisGame,
            entry.minion.cardId
          ]
        })
      }

      for (const weapon of weapons) {
        this.pendingWeaponDeaths.delete(weapon.source.instanceId)
        this.deadSources.set(weapon.source.instanceId, {
          source: weapon.source,
          blocks: weapon.blocks,
          playOrder: weapon.playOrder ?? undefined,
          weapon: weapon.weapon
        })
        deathEntries.push({
          source: weapon.source,
          playOrder: weapon.playOrder,
          fallbackOrder: 2000 + deathEntries.length
        })
      }

      deathEntries.sort((left, right) => {
        if (
          left.playOrder !== undefined &&
          right.playOrder !== undefined &&
          left.playOrder !== right.playOrder
        )
          return left.playOrder - right.playOrder
        if (left.playOrder !== undefined && right.playOrder === undefined) return -1
        if (left.playOrder === undefined && right.playOrder !== undefined) return 1
        return left.fallbackOrder - right.fallbackOrder
      })
      const batchId = `${this.resolutionId}:death-batch:${this.deathBatchSequence++}`
      const batchEvent: DeathBatchStartedEvent = {
        type: 'death-batch-started',
        batchId,
        deaths: deathEntries.map((entry) => {
          const dead = this.deadSources.get(entry.source.instanceId)
          return {
            instanceId: entry.source.instanceId,
            participantId: entry.source.participantId,
            kind: entry.source.kind as DeathBatchStartedEvent['deaths'][number]['kind'],
            cardId: entry.source.cardId!,
            ...(dead?.position === undefined ? {} : { position: dead.position }),
            hasDeathrattle: (dead?.blocks.length ?? 0) > 0
          }
        })
      }
      this.events.push(batchEvent)
      this.resolveFourHorsemen()
      for (const entry of deathEntries) {
        this.deathResolutionDepth += 1
        try {
          this.emitSemantic({
            type: entry.source.kind === 'weapon' ? 'weapon-died' : 'minion-died',
            source: entry.source,
            target: entry.source,
            controllerId: entry.source.participantId,
            targetControllerId: entry.source.participantId,
            cardId: entry.source.cardId
          })
        } finally {
          this.deathResolutionDepth -= 1
        }
        if (
          entry.source.cardId === 'journey_to_ungoro_tortollan_ninja' &&
          this.player(entry.source.participantId).ninjaCycle
        ) {
          this.runAction(
            {
              action: 'shuffle-into-deck',
              player: 'self',
              target: { controller: 'self', type: 'minion', selection: 'source' }
            },
            this.frameFor(entry.source, null, []),
            'quest.ninja-return'
          )
        }
        this.deadSources.delete(entry.source.instanceId)
      }
      const completed: DeathBatchCompletedEvent = {
        type: 'death-batch-completed',
        batchId
      }
      this.events.push(completed)
    }
  }

  private addToDiscardedCards(player: DraftPlayer, card: DraftCard): void {
    this.applyCardZones(
      player,
      insertCardIntoPlayer(
        player as unknown as OpeningPlayerState,
        { ...card, zone: 'discarded', revealed: false },
        'discarded'
      )
    )
  }

  private moveToHand(
    ref: EntityRef,
    frame: EffectFrame,
    path: string
  ): EntityRef | null {
    if (ref.kind === 'minion') {
      const controller = this.player(ref.participantId)
      const taken = this.takeBoardMinion(controller, ref.instanceId)
      if (!taken) {
        if (frame.source.instanceId !== ref.instanceId || !ref.cardId) return null
        const graveyardIndex = (controller.graveyard ?? []).findIndex(
          (entry) => entry.minion.instanceId === ref.instanceId
        )
        if (graveyardIndex < 0) return null
        const entry = this.removeGraveyardAt(controller, graveyardIndex)
        return this.addCardToHand(
          ref.participantId,
          ref.cardId,
          frame,
          path,
          undefined,
          true,
          entry?.minion.baseStatsOverride
        )
      }
      const { minion } = taken
      const definition = cardDefinition(minion.cardId)
      if (!definition) {
        this.insertBoardMinion(controller, minion, taken.index)
        return null
      }
      const previous = { ...ref }
      // A bounced minion returns to its owner's hand, even if it was stolen.
      const ownerId = minion.ownerId ?? controller.participantId
      const owner = this.player(ownerId)
      const card: DraftCard = {
        instanceId: minion.instanceId,
        cardId: minion.cardId,
        startedInDeck: minion.startedInDeck,
        ...(minion.baseStatsOverride
          ? {
              baseStatsOverride: { ...minion.baseStatsOverride },
              attack: minion.baseStatsOverride.attack,
              health: minion.baseStatsOverride.health
            }
          : {}),
        ownerId,
        controllerId: ownerId,
        creationOrdinal: minion.creationOrdinal,
        baseCost: definition.cost,
        currentCost: definition.cost,
        zone: 'hand',
        revealed: true,
        ...(minion.concealedDeathrattleChoice === undefined
          ? {}
          : { concealedDeathrattleChoice: minion.concealedDeathrattleChoice })
      }
      if (owner.hand.length >= MAX_HAND_SIZE) {
        this.addToDiscardedCards(owner, {
          ...card,
          zone: 'discarded',
          revealed: false
        })
        this.emit(
          frame,
          'return-to-hand',
          path,
          {
            target: ref.instanceId,
            burned: true
          },
          {
            sourceInstanceId: minion.instanceId,
            participantId: ownerId,
            destination: 'discarded',
            copy: false,
            cards: [{ ...card, zone: 'discarded', revealed: false }]
          }
        )
        return null
      }
      this.applyCardZones(
        owner,
        insertCardIntoPlayer(owner as unknown as OpeningPlayerState, card, 'hand')
      )
      this.recordCardAddedToHand(ownerId, card.cardId)
      this.advanceQuestForAddedCard(ownerId, card.cardId, frame)
      const returned: EntityRef = {
        ...previous,
        kind: 'card',
        zone: 'hand',
        cardId: card.cardId
      }
      this.replaceEventReference(frame, previous, returned)
      this.emit(
        frame,
        'return-to-hand',
        path,
        {
          target: ref.instanceId,
          cardId: card.cardId
        },
        {
          sourceInstanceId: minion.instanceId,
          participantId: ownerId,
          destination: 'hand',
          copy: false,
          cards: [card]
        }
      )
      return returned
    }
    if (ref.kind === 'card') {
      const card = this.removeCard(ref)
      if (card) {
        const returned = this.addCardToHand(
          ref.participantId,
          card.cardId,
          frame,
          path,
          card.instanceId,
          false
        )
        if (returned) {
          this.replaceEventReference(frame, ref, returned)
          return returned
        }
      }
      return null
    }
    return null
  }

  private applyCardBaseStats(card: DraftCard, player: DraftPlayer): void {
    const stats = player.minionBaseStats
    const definition = cardDefinition(card.cardId)
    if (definition?.type !== 'Minion') return
    if (card.baseStatsOverride) {
      card.attack ??= card.baseStatsOverride.attack
      card.health ??= card.baseStatsOverride.health
      return
    }
    if (!stats) return
    card.baseStatsOverride = { ...stats }
    card.attack = Math.max(
      0,
      (card.attack ?? definition.attack) + stats.attack - definition.attack
    )
    card.health = Math.max(
      1,
      (card.health ?? definition.health) + stats.health - definition.health
    )
  }

  private applyMinionBaseStats(minion: DraftMinion, player: DraftPlayer): void {
    const stats = player.minionBaseStats
    if (
      !stats ||
      isPermanentBoardObject(minion) ||
      minion.baseStatsOverride ||
      cardDefinition(minion.cardId)?.type !== 'Minion'
    )
      return
    const attackDelta = stats.attack - (minion.baseAttack ?? minion.attack)
    const healthDelta = stats.health - (minion.baseHealth ?? minion.maxHealth)
    minion.baseStatsOverride = { ...stats }
    minion.baseAttack = stats.attack
    minion.baseHealth = stats.health
    minion.attack = Math.max(0, minion.attack + attackDelta)
    const oldMaximum = minion.maxHealth
    minion.maxHealth = Math.max(1, oldMaximum + healthDelta)
    minion.health = healthAfterMaximumChange(
      minion.health,
      oldMaximum,
      minion.maxHealth
    )
    minion.damageTaken = Math.max(0, minion.maxHealth - minion.health)
  }

  private createMinion(
    participantId: PlayerId,
    cardId: CardId,
    frame: EffectFrame,
    path: string,
    sourceInstanceId?: string,
    position?: number,
    copyFrom?: DraftMinion,
    cardState?: DraftCard,
    deferSummonTriggers = false,
    initialModifications?: unknown,
    creationSourceInstanceId?: string,
    dormantTurnsOverride?: number
  ): EntityRef | null {
    const player = this.player(participantId)
    if (player.board.length >= MAX_BOARD_SIZE) return null
    const definition = cardDefinition(cardId)
    if (!definition || definition.type !== 'Minion') return null
    const instanceId = sourceInstanceId ?? this.allocateId(`${participantId}:summoned`)
    const sourceZone = cardState?.zone
    if (cardState) this.applyCardBaseStats(cardState, player)
    if (cardId === CTHUN_ID && !copyFrom) {
      cardState = applyCthunToCard(
        cardState ?? {
          instanceId,
          cardId,
          baseCost: definition.cost,
          currentCost: definition.cost,
          zone: 'hand',
          revealed: true
        },
        player
      ) as DraftCard
    }
    const dormantTurns = dormantTurnsOverride ?? definition.dormantTurns
    const minion: DraftMinion = {
      ...(dormantTurns && dormantTurns > 0
        ? {
            dormant: true,
            dormantTurnsRemaining: dormantTurns,
            dormantTurnsTotal: dormantTurns
          }
        : {}),
      instanceId,
      cardId,
      startedInDeck: cardState?.startedInDeck ?? false,
      attack:
        copyFrom?.attack ??
        cardState?.attack ??
        cardState?.baseStatsOverride?.attack ??
        definition.attack,
      health:
        copyFrom?.health ??
        cardState?.health ??
        cardState?.baseStatsOverride?.health ??
        definition.health,
      maxHealth:
        copyFrom?.maxHealth ??
        cardState?.health ??
        cardState?.baseStatsOverride?.health ??
        definition.health,
      summonedOnTurn: this.draft.turnNumber,
      lastAttackedOnTurn: null,
      ownerId: cardState?.ownerId ?? participantId,
      controllerId: participantId,
      creationOrdinal: cardState?.creationOrdinal ?? this.nextEntityOrdinal++,
      playOrder: this.nextEntityOrdinal++,
      ...((copyFrom?.baseStatsOverride ?? cardState?.baseStatsOverride)
        ? {
            baseStatsOverride: {
              ...(copyFrom?.baseStatsOverride ?? cardState!.baseStatsOverride!)
            }
          }
        : {}),
      baseAttack:
        copyFrom?.baseAttack ??
        cardState?.baseStatsOverride?.attack ??
        definition.attack,
      baseHealth:
        copyFrom?.baseHealth ??
        cardState?.baseStatsOverride?.health ??
        definition.health,
      keywords: copyFrom?.keywords
        ? copyPlainArray(copyFrom.keywords)
        : [...definition.keywords],
      enchantments: copyFrom?.enchantments
        ? (this.cloneCopiedEnchantments(
            copyFrom.enchantments
          ) as unknown as DraftMinion['enchantments'])
        : cardState?.enchantments
          ? copyPlainArray(
              cardState.enchantments.filter((enchantment) => !enchantment.continuous)
            )
          : [],
      grantedTriggers: copyFrom?.grantedTriggers
        ? (this.cloneCopiedGrantedTriggers(
            copyFrom.grantedTriggers
          ) as unknown as DraftMinion['grantedTriggers'])
        : [],
      attachedEffects: copyFrom?.attachedEffects
        ? (this.cloneCopiedAttachedEffects(
            copyFrom.attachedEffects
          ) as unknown as DraftMinion['attachedEffects'])
        : [],
      deathrattles: copyFrom?.deathrattles ? copyPlainArray(copyFrom.deathrattles) : [],
      ...(copyFrom?.concealedDeathrattleChoice === undefined &&
      cardState?.concealedDeathrattleChoice === undefined
        ? {}
        : {
            concealedDeathrattleChoice:
              copyFrom?.concealedDeathrattleChoice ??
              cardState?.concealedDeathrattleChoice
          }),
      silenced: copyFrom?.silenced ?? false,
      frozenUntilTurn: copyFrom?.frozenUntilTurn ?? null,
      divineShield:
        copyFrom?.divineShield ?? definition.keywords.includes('divine-shield'),
      divineShieldConsumed: copyFrom?.divineShieldConsumed ?? false,
      stealth: copyFrom?.stealth ?? definition.keywords.includes('stealth'),
      stealthRevealed: copyFrom?.stealthRevealed ?? false,
      immune: copyFrom?.immune ?? definition.keywords.includes('immune'),
      spellImmune:
        copyFrom?.spellImmune ?? definition.keywords.includes('spell-immune'),
      attacksUsedThisTurn: 0,
      extraAttacksThisTurn: 0,
      maxAttacksPerTurn: definition.keywords.includes('mega-windfury')
        ? 4
        : definition.keywords.includes('windfury')
          ? 2
          : 1,
      damageTaken: Math.max(
        0,
        (copyFrom?.maxHealth ?? definition.health) -
          (copyFrom?.health ?? definition.health)
      )
    }
    const ref: EntityRef = {
      instanceId,
      kind: 'minion',
      participantId,
      zone: 'board',
      cardId
    }
    this.applyMinionBaseStats(minion, player)
    const insertion = this.insertBoardMinion(
      player,
      minion,
      position ?? this.summonPosition(frame, participantId, undefined, 0)
    )
    if (player.murlocSummonBonus && cardHasTribe(definition, 'Murloc'))
      this.modifyEntity(
        ref,
        { attack: player.murlocSummonBonus, health: player.murlocSummonBonus },
        frame,
        'quest.golakka-bonus'
      )
    // A copied summon must have its final stats before summon listeners observe it.
    if (isRecord(initialModifications))
      this.modifyEntity(ref, initialModifications, frame, `${path}.modifications`)
    this.historyUpdate((history) => {
      history.minionsSummonedThisTurn = [...history.minionsSummonedThisTurn, cardId]
      if (cardHasTribe(cardDefinition(cardId), 'Beast'))
        history.beastsSummonedByPlayer = {
          ...history.beastsSummonedByPlayer,
          [participantId]: (history.beastsSummonedByPlayer[participantId] ?? 0) + 1
        }
      if (cardHasTribe(cardDefinition(cardId), 'Totem'))
        history.totemsSummonedThisGameByPlayer = {
          ...(history.totemsSummonedThisGameByPlayer ?? {}),
          [participantId]:
            (history.totemsSummonedThisGameByPlayer?.[participantId] ?? 0) + 1
        }
    })
    this.emit(frame, 'summon', path, {
      participantId,
      cardId,
      instanceId,
      creationSourceInstanceId: creationSourceInstanceId ?? frame.source.instanceId,
      position: insertion
    })
    if (!deferSummonTriggers) {
      this.events.push({
        type: 'minion-summoned',
        ...(sourceZone
          ? {
              sourceZone,
              sourceParticipantId: cardState?.controllerId ?? participantId
            }
          : {}),
        ...(frame.summonGroupId ? { summonGroupId: frame.summonGroupId } : {}),
        participantId,
        minion: clonePlain(minion) as BoardMinion,
        position: insertion
      } satisfies MinionSummonedEvent)
      this.resolveFourHorsemen()
      this.emitMinionSummoned(frame, ref, participantId, cardId, instanceId)
    }
    return ref
  }

  private emitMinionSummoned(
    frame: EffectFrame,
    target: EntityRef,
    participantId: PlayerId,
    cardId: CardId,
    instanceId: string
  ): void {
    this.emitSemantic({
      type: 'minion-summoned',
      source: frame.source,
      target,
      controllerId: participantId,
      targetControllerId: participantId,
      cardId,
      cardInstanceId: instanceId
    })
  }

  private equip(
    participantId: PlayerId,
    cardId: CardId,
    frame: EffectFrame,
    path: string,
    preferredInstanceId?: string,
    preferredCreationOrdinal?: number,
    sourceCard?: OpeningCard
  ): void {
    const definition = cardDefinition(cardId)
    if (!definition || definition.type !== 'Weapon') return
    const player = this.player(participantId)
    const replaced = player.weapon
    if (replaced)
      this.queueWeaponDeath({
        instanceId: replaced.instanceId,
        kind: 'weapon',
        participantId,
        zone: 'weapon',
        cardId: replaced.cardId
      })
    player.weapon = {
      instanceId: preferredInstanceId ?? this.allocateId(`${participantId}:weapon`),
      cardId,
      attack: definition.attack,
      durability: definition.durability,
      maxDurability: definition.durability,
      ownerId: participantId,
      controllerId: participantId,
      creationOrdinal: preferredCreationOrdinal ?? this.nextEntityOrdinal++,
      playOrder: this.nextEntityOrdinal++,
      enchantments: copyPlainArray(
        (sourceCard?.enchantments ?? []).filter(
          (enchantment) => !enchantment.continuous
        )
      ) as Mutable<BoardWeapon>['enchantments']
    }
    if (sourceCard) this.recomputeContinuousEffects()
    this.emitSemantic({
      type: 'weapon-equipped',
      source: frame.source,
      target: {
        instanceId: player.weapon.instanceId,
        kind: 'weapon',
        participantId,
        zone: 'weapon',
        cardId
      },
      controllerId: participantId,
      targetControllerId: participantId,
      cardId,
      cardInstanceId: player.weapon.instanceId,
      kind: 'play'
    })
    this.emit(frame, 'equip', path, {
      participantId,
      cardId,
      instanceId: player.weapon.instanceId,
      replacedWeapon: replaced?.cardId ?? null
    })
  }

  private removeSecret(ref: EntityRef): void {
    if (ref.kind !== 'secret') return
    const player = this.player(ref.participantId)
    this.replaceSecrets(
      player,
      (player.secrets ?? []).filter((secret) => secret.instanceId !== ref.instanceId)
    )
  }

  private takeSecret(ref: EntityRef): SecretState | null {
    const secret = this.player(ref.participantId).secrets?.find(
      (candidate) => candidate.instanceId === ref.instanceId
    )
    if (!secret) return null
    this.removeSecret(ref)
    return secret
  }

  private revealConsumedSecret(
    ref: EntityRef,
    secret: SecretState,
    frame: EffectFrame,
    path: string
  ): void {
    this.emit(frame, 'reveal', path, {
      secretId: ref.instanceId,
      cardId: secret.cardId
    })
    this.emitSemantic({
      type: 'secret-revealed',
      source: ref,
      target: ref,
      controllerId: ref.participantId,
      targetControllerId: ref.participantId,
      cardId: secret.cardId,
      cardInstanceId: ref.instanceId
    })
  }

  private actionCardId(
    action: Record<string, unknown>,
    frame?: EffectFrame
  ): CardId | null {
    if (isRecord(action.cardId)) {
      if (
        typeof action.cardId.reference === 'string' &&
        action.cardId.reference === 'source.destroyed-card' &&
        frame
      )
        return this.readSourceStoredCardId(frame)
      return null
    }
    if (typeof action.cardId !== 'string') return null
    const cardId = action.cardId as CardId
    return cardDefinition(cardId) ? cardId : null
  }

  /** Resolves the card id a previous destroy action recorded on the effect source. */
  private readSourceStoredCardId(frame: EffectFrame): CardId | null {
    if (frame.source.kind !== 'minion') return null
    const minion =
      this.currentMinion(frame.source) ??
      (this.player(frame.source.participantId).graveyard ?? []).find(
        (entry) => entry.minion.instanceId === frame.source.instanceId
      )?.minion ??
      null
    if (!minion) return null
    const marker = (minion.enchantments ?? []).find(
      (enchantment) =>
        enchantment.storedCardId !== undefined && enchantment.storedCardId !== null
    )
    const stored = marker?.storedCardId
    return stored && cardDefinition(stored) ? stored : null
  }

  /** Resolves the controller recorded alongside a stored destroyed-card marker. */
  private readSourceStoredControllerId(frame: EffectFrame): PlayerId | null {
    if (frame.source.kind !== 'minion') return null
    const minion =
      this.currentMinion(frame.source) ??
      (this.player(frame.source.participantId).graveyard ?? []).find(
        (entry) => entry.minion.instanceId === frame.source.instanceId
      )?.minion ??
      null
    if (!minion) return null
    const marker = (minion.enchantments ?? []).find(
      (enchantment) =>
        enchantment.storedCardId !== undefined && enchantment.storedCardId !== null
    )
    return marker?.storedControllerId ?? null
  }

  private drawOne(
    participantId: PlayerId,
    frame: EffectFrame,
    path: string,
    requested?: EntityRef,
    reason?: 'turn-start',
    publicReveal = false
  ): EntityRef | null {
    const player = this.player(participantId)
    const top =
      requested ??
      (player.deck[0]
        ? {
            instanceId: player.deck[0].instanceId,
            kind: 'card' as const,
            participantId,
            zone: 'deck' as const,
            cardId: player.deck[0].cardId
          }
        : undefined)
    const card = top ? this.removeCard(top) : null
    if (!card) {
      const heroRef: EntityRef = {
        instanceId: `${participantId}:hero`,
        kind: 'hero',
        participantId,
        zone: 'hero'
      }
      const healthBefore = player.hero.health
      const armorBefore = player.hero.armor
      const attemptedAmount = this.damageAmounts(
        heroRef,
        player.fatigueDamage,
        frame
      ).displayAmount
      this.applyDamage(heroRef, player.fatigueDamage, frame, `${path}.fatigue`)
      player.fatigueDamage += 1
      this.emit(frame, 'draw', path, {
        participantId,
        fatigue: player.fatigueDamage - 1
      })
      this.events.push({
        type: 'fatigue',
        participantId,
        amount: player.fatigueDamage - 1,
        nextDamage: player.fatigueDamage
      })
      this.events.push({
        type: 'character-damaged',
        source: 'fatigue',
        participantId,
        character: { kind: 'hero' },
        amount: player.fatigueDamage - 1,
        attemptedAmount,
        healthBefore,
        healthAfter: player.hero.health,
        armorBefore,
        armorAfter: player.hero.armor,
        destroyed: player.hero.health <= 0
      })
      return null
    }
    if (player.hand.length >= MAX_HAND_SIZE) {
      this.addToDiscardedCards(player, {
        ...card,
        zone: 'discarded',
        revealed: false
      })
      this.emit(frame, 'burn', path, {
        participantId,
        cardId: card.cardId,
        instanceId: card.instanceId
      })
      this.events.push({
        type: 'card-burned',
        origin: 'deck',
        participantId,
        card: clonePlain({
          ...card,
          zone: 'discarded',
          revealed: false
        }) as OpeningCard
      })
      return null
    }
    if (publicReveal) {
      card.revealed = true
      card.knownTo = this.players().map((entry) => entry.participantId)
    }
    if (card.cardId === 'journey_to_ungoro_tortollan_ninja') {
      // Its draw is presented before the automatic summon; it has already left the deck.
      card.zone = 'revealed'
      const drawnRef: EntityRef = {
        instanceId: card.instanceId,
        cardId: card.cardId,
        kind: 'card',
        participantId,
        zone: 'revealed'
      }
      frame.drawnCards.push(drawnRef)
      this.historyUpdate((history) => {
        history.cardsDrawnThisTurn = [...history.cardsDrawnThisTurn, card.cardId]
      })
      this.events.push({
        type: 'card-drawn',
        origin: 'deck',
        participantId,
        card: clonePlain(card) as OpeningCard
      })
      this.emitSemantic({
        type: 'card-played',
        source: drawnRef,
        target: drawnRef,
        controllerId: participantId,
        cardId: card.cardId,
        cardInstanceId: card.instanceId,
        card,
        kind: 'draw'
      })
      this.createMinion(
        participantId,
        card.cardId,
        frame,
        `${path}.ninja`,
        undefined,
        undefined,
        undefined,
        card
      )
      return this.drawOne(participantId, frame, `${path}.replacement`)
    }
    if (card.scalingCounter)
      player.counters = applyDrawScalingBuff(card, player.counters)
    card.ownerId = card.ownerId ?? participantId
    const updatedPlayer = insertCardIntoPlayer(
      player as unknown as OpeningPlayerState,
      card,
      'hand'
    ) as DraftPlayer
    this.applyCardZones(player, updatedPlayer)
    this.recordCardAddedToHand(participantId, card.cardId)
    this.advanceQuestForAddedCard(participantId, card.cardId, frame)
    const ref: EntityRef = {
      instanceId: card.instanceId,
      kind: 'card',
      participantId,
      zone: 'hand',
      cardId: card.cardId
    }
    frame.drawnCards.push(ref)
    this.historyUpdate((history) => {
      history.cardsDrawnThisTurn = [...history.cardsDrawnThisTurn, card.cardId]
    })
    this.emit(frame, 'draw', path, {
      participantId,
      cardId: card.cardId,
      instanceId: card.instanceId
    })
    this.events.push({
      type: 'card-drawn',
      origin: 'deck',
      ...(publicReveal ? { publicReveal: true } : {}),
      ...(reason ? { reason } : {}),
      participantId,
      card: clonePlain(card) as OpeningCard
    })
    this.emitSemantic({
      type: 'card-played',
      source: ref,
      target: ref,
      controllerId: participantId,
      targetControllerId: participantId,
      cardId: card.cardId,
      cardInstanceId: card.instanceId,
      card,
      kind: 'draw'
    })
    // Burrowing Mine is a generated deck trap rather than a playable hand
    // card.  Its authored on-draw block resolves while the card is in hand;
    // after that event it is consumed and remains only in discarded history.
    if (card.cardId === 'goblins_vs_gnomes_burrowing_mine') {
      const drawnPlayer = this.player(participantId)
      const handIndex = drawnPlayer.hand.findIndex(
        (candidate) => candidate.instanceId === card.instanceId
      )
      if (handIndex >= 0) {
        const mine = this.removeCard({
          instanceId: card.instanceId,
          kind: 'card',
          participantId,
          zone: 'hand',
          cardId: card.cardId
        })
        if (mine)
          this.addToDiscardedCards(drawnPlayer, {
            ...mine,
            zone: 'discarded',
            revealed: false
          })
      }
    }
    return ref
  }

  private updateDrawnCardEvent(ref: EntityRef): void {
    const card = this.currentCard(ref)
    if (!card) return
    for (let index = this.events.length - 1; index >= 0; index -= 1) {
      const event = this.events[index]
      if (
        event?.type !== 'card-drawn' ||
        event.card.instanceId !== ref.instanceId ||
        event.participantId !== ref.participantId
      )
        continue
      this.events[index] = {
        ...event,
        card: clonePlain(card) as OpeningCard
      }
      return
    }
  }

  private sourceEntities(
    action: Record<string, unknown>,
    frame: EffectFrame,
    eligible?: (candidate: EntityRef) => boolean
  ): EntityRef[] {
    if (action.source === undefined) return []
    if (
      action.selection === 'source' &&
      frame.source.kind === 'card' &&
      (action.source === 'deck' ||
        action.source === 'hand' ||
        action.source === 'deck-top')
    )
      return eligible?.(frame.source) !== false ? [frame.source] : []
    // A `selection: 'source'` effect anchored to a zone must never resolve to
    // the whole zone. When the effect source is not itself a card in that
    // zone (for example a board minion re-firing a deck trigger), resolve the
    // single matching card — or nothing — instead of dumping every card.
    if (
      action.selection === 'source' &&
      (action.source === 'deck' ||
        action.source === 'hand' ||
        action.source === 'deck-top')
    ) {
      const zoneCards =
        action.source === 'hand'
          ? this.player(frame.controllerId).hand
          : this.player(frame.controllerId).deck
      const match = zoneCards.find((card) =>
        frame.source.kind === 'card'
          ? card.instanceId === frame.source.instanceId
          : card.cardId === frame.source.cardId
      )
      return match
        ? [
            {
              instanceId: match.instanceId,
              kind: 'card' as const,
              participantId: frame.controllerId,
              zone: action.source === 'hand' ? ('hand' as const) : ('deck' as const),
              cardId: match.cardId
            }
          ]
        : []
    }
    const sourceSelector = isRecord(action.source) ? action.source : null
    if (action.source === 'random-card') {
      const randomCardIds = Array.isArray(action.pool)
        ? action.pool.filter((entry): entry is string => typeof entry === 'string')
        : [
            ...CARD_CATALOG.all
              .filter((card) => card.collectible && isGeneratableCard(card))
              .map((card) => card.id),
            ...GENERATED_CARD_DEFINITIONS.map((card) => card.id)
          ]
      const candidates = randomCardIds
        .filter((cardId) => {
          const definition = cardDefinition(asCardId(cardId))
          return definition === undefined || isGeneratableCard(definition)
        })
        .map((cardId) => ({
          instanceId: `${frame.controllerId}:pool:${cardId}`,
          kind: 'card' as const,
          participantId: frame.controllerId,
          zone: 'revealed' as const,
          cardId: cardId as CardId
        }))
        .filter(
          (candidate) =>
            eligible?.(candidate) !== false &&
            this.queries.matchesFilter(candidate, action.filter, frame)
        )
      const count =
        action.count === undefined
          ? 1
          : Math.max(0, Math.floor(this.queries.evaluate(action.count, frame)))
      const pool = [...candidates]
      const selected: EntityRef[] = []
      while (selected.length < count && pool.length > 0) {
        const index = Math.floor(this.rng.next() * pool.length)
        selected.push(...pool.splice(index, 1))
      }
      return selected
    }
    let source =
      sourceSelector?.selection === 'random' &&
      (action.count !== undefined || eligible !== undefined)
        ? this.queries.selectorCandidates(
            {
              ...sourceSelector,
              selection: 'all',
              count: action.count === undefined ? sourceSelector.count : undefined
            },
            frame
          )
        : this.cardRefsFromSource(action.source, frame)
    const filter = action.filter
    source = source.filter(
      (candidate) =>
        eligible?.(candidate) !== false &&
        this.queries.matchesFilter(candidate, filter, frame)
    )
    if (action.source === 'deck-top') {
      const count =
        action.count === undefined
          ? 1
          : Math.max(0, Math.floor(this.queries.evaluate(action.count, frame)))
      return source.slice(0, count)
    }
    if (action.selection === 'random' || sourceSelector?.selection === 'random') {
      const count =
        action.count === undefined
          ? 1
          : Math.max(0, Math.floor(this.queries.evaluate(action.count, frame)))
      const pool = [...source]
      const selected: EntityRef[] = []
      while (selected.length < count && pool.length > 0) {
        const index = Math.floor(this.rng.next() * pool.length)
        selected.push(...pool.splice(index, 1))
      }
      return selected
    }
    if (action.count !== undefined && action.source !== 'random-card') {
      return source.slice(
        0,
        Math.max(0, Math.floor(this.queries.evaluate(action.count, frame)))
      )
    }
    return source
  }

  /** Resolves a zone source relative to the participant receiving the effect. */
  private sourceEntitiesForParticipant(
    action: Record<string, unknown>,
    frame: EffectFrame,
    participantId: PlayerId,
    eligible?: (candidate: EntityRef) => boolean
  ): EntityRef[] {
    return this.sourceEntities(
      action,
      {
        ...frame,
        controllerId: participantId
      },
      eligible
    )
  }

  private shuffle<T>(items: readonly T[]): T[] {
    const result = [...items]
    for (let index = result.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(this.rng.next() * (index + 1))
      const current = result[index]
      const replacement = result[swapIndex]
      if (current === undefined || replacement === undefined) continue
      result[index] = replacement
      result[swapIndex] = current
    }
    return result
  }

  private changeCost(
    ref: EntityRef,
    amount: number,
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    if (ref.kind === 'hero-power') {
      const power = this.player(ref.participantId).heroPower
      const adjustment: RuntimeEnchantment = {
        id: frame.continuous
          ? `${frame.source.instanceId}:continuous-power-cost:${ref.instanceId}:${path}`
          : this.allocateId(`${frame.source.instanceId}:power-cost`),
        sourceInstanceId: frame.source.instanceId,
        sourceCardId: frame.sourceCardId,
        costDelta: amount,
        ...(action.deferUntil === 'next-hero-power-used'
          ? { consumeOnHeroPowerUse: true }
          : {}),
        duration: stringValue(action.duration) ?? 'permanent',
        ...(action.duration === 'until-next-turn'
          ? {
              expiresOnTurn: this.draft.turnNumber + 1,
              expiresBeforePlayerTurn: frame.controllerId
            }
          : {}),
        ...(action.duration === 'next-turn'
          ? {
              startsOnTurn: this.draft.turnNumber + 1,
              expiresOnTurn: this.draft.turnNumber + 1
            }
          : {}),
        ...(frame.continuous ? { continuous: true } : {})
      }
      this.addEnchantment(ref, adjustment)
      power.cost = Math.max(0, power.cost + amount)
      this.emit(frame, 'change-cost', path, {
        target: ref.instanceId,
        amount,
        currentCost: power.cost
      })
      return
    }
    const card = this.updateCard(ref, (draftCard) => {
      const definition = cardDefinition(draftCard.cardId)
      const baseCost = draftCard.baseCost ?? definition?.cost ?? 0
      draftCard.baseCost = baseCost
      const duration = stringValue(action.duration) ?? 'permanent'
      const adjustment: RuntimeCostAdjustment = {
        id: frame.continuous
          ? `${frame.source.instanceId}:continuous-cost:${ref.instanceId}:${path}`
          : this.allocateId(`${frame.source.instanceId}:cost`),
        sourceInstanceId: frame.source.instanceId,
        amount,
        duration,
        continuous: frame.continuous,
        ...(duration === 'this-turn' ? { expiresOnTurn: this.draft.turnNumber } : {}),
        ...(duration === 'until-next-turn'
          ? {
              expiresOnTurn: this.draft.turnNumber + 1,
              expiresBeforePlayerTurn: frame.controllerId
            }
          : {}),
        ...(duration === 'next-turn'
          ? {
              startsOnTurn: this.draft.turnNumber + 1,
              startsOnPlayerTurn: ref.participantId,
              expiresOnTurn: this.draft.turnNumber + 1
            }
          : {})
      }
      draftCard.costAdjustments = [...(draftCard.costAdjustments ?? []), adjustment]
      const total = draftCard.costAdjustments.reduce(
        (sum, entry) => sum + entry.amount,
        0
      )
      const minimum = typeof action.minimum === 'number' ? action.minimum : 0
      draftCard.currentCost = Math.max(minimum, baseCost + total)
    })
    if (card)
      this.emit(frame, 'change-cost', path, {
        target: ref.instanceId,
        amount,
        currentCost: card.currentCost ?? 0
      })
  }

  private removeBoardMinion(ref: EntityRef): DraftMinion | null {
    if (ref.kind !== 'minion') return null
    return (
      this.takeBoardMinion(this.player(ref.participantId), ref.instanceId)?.minion ??
      null
    )
  }

  private queueWeaponDeath(ref: EntityRef): boolean {
    if (ref.kind !== 'weapon' || this.pendingWeaponDeaths.has(ref.instanceId))
      return false
    const player = this.player(ref.participantId)
    const weapon = player.weapon
    if (!weapon || weapon.instanceId !== ref.instanceId) return false
    this.historyRecorder?.remember(
      this.draft as unknown as OpeningMatchState,
      player.participantId,
      weapon.instanceId
    )
    const source: EntityRef = {
      instanceId: weapon.instanceId,
      kind: 'weapon',
      participantId: player.participantId,
      zone: 'graveyard',
      cardId: weapon.cardId
    }
    this.pendingWeaponDeaths.set(source.instanceId, {
      source,
      blocks:
        cardDefinition(weapon.cardId)?.effects.filter(
          (effect) => effect.trigger === 'deathrattle'
        ) ?? [],
      playOrder: weapon.playOrder ?? weapon.creationOrdinal,
      weapon: clonePlain(weapon) as BoardWeapon
    })
    this.destroyedWeaponSnapshots.set(
      ref.participantId,
      clonePlain(weapon) as BoardWeapon
    )
    player.weapon = null
    return true
  }

  private applyWeaponDurabilityLoss(ref: EntityRef, amount: number): boolean {
    if (ref.kind !== 'weapon' || amount <= 0) return false
    const weapon = this.player(ref.participantId).weapon
    if (!weapon || weapon.instanceId !== ref.instanceId) return false
    if (
      this.draft.activePlayerId === ref.participantId &&
      this.player(ref.participantId).board.some(
        (minion) =>
          !minion.silenced &&
          !minion.dormant &&
          (cardDefinition(minion.cardId)?.effects ?? []).some(
            (block) =>
              block.trigger === 'aura' &&
              (block.actions ?? []).some(
                (action) => action.action === 'prevent-weapon-durability-loss'
              )
          )
      )
    )
      return false
    weapon.durability = Math.max(0, weapon.durability - amount)
    return weapon.durability === 0
  }

  private directDestroy(ref: EntityRef, frame: EffectFrame, path: string): void {
    if (ref.kind === 'minion') {
      const minion = this.currentMinion(ref)
      if (!minion || minion.dormant || isPermanentBoardObject(minion)) return
      minion.health = 0
      if (!frame.destroyedMinions.some((entry) => entry.instanceId === ref.instanceId))
        frame.destroyedMinions.push(ref)
      this.emit(frame, 'destroy', path, {
        target: ref.instanceId,
        cardId: minion.cardId
      })
      this.emitSemantic({
        type: 'minion-destroyed',
        source: frame.source,
        target: ref,
        controllerId: frame.controllerId,
        targetControllerId: ref.participantId,
        cardId: minion.cardId,
        cardInstanceId: minion.instanceId
      })
    } else if (ref.kind === 'hero') {
      this.setHealth(ref, 0)
      this.emit(frame, 'destroy', path, { target: ref.instanceId })
    } else if (ref.kind === 'weapon') {
      this.queueWeaponDeath(ref)
      this.emit(frame, 'destroy', path, { target: ref.instanceId })
    } else if (ref.kind === 'secret') {
      this.removeSecret(ref)
      this.emit(frame, 'destroy', path, { target: ref.instanceId })
    }
  }

  private setEntityController(
    ref: EntityRef,
    controllerId: PlayerId,
    frame: EffectFrame,
    path: string
  ): boolean {
    if (ref.kind !== 'minion' && ref.kind !== 'secret') return false
    if (ref.kind === 'secret') {
      const sourcePlayer = this.player(ref.participantId)
      const secret = sourcePlayer.secrets?.find(
        (candidate) => candidate.instanceId === ref.instanceId
      )
      if (!secret) return false
      if (sourcePlayer.participantId === controllerId) return true
      this.removeSecret(ref)
      this.appendSecret(this.player(controllerId), {
        ...secret,
        controllerId
      })
      this.emit(frame, 'take-control', path, {
        target: ref.instanceId,
        controllerId
      })
      return true
    }
    const sourcePlayer = this.player(ref.participantId)
    const minion = sourcePlayer.board.find(
      (candidate) => candidate.instanceId === ref.instanceId
    ) as DraftMinion | undefined
    if (!minion || isPermanentBoardObject(minion)) return false
    const targetPlayer = this.player(controllerId)
    if (sourcePlayer.participantId === controllerId) return true
    if (targetPlayer.board.length >= MAX_BOARD_SIZE) {
      this.directDestroy(ref, frame, `${path}.board-full`)
      return false
    }
    const taken = this.takeBoardMinion(sourcePlayer, ref.instanceId)
    if (!taken) return false
    this.applyMinionBaseStats(taken.minion, targetPlayer)
    taken.minion.controllerId = controllerId
    taken.minion.controllerChangedOnTurn = this.draft.turnNumber
    this.insertBoardMinion(targetPlayer, taken.minion)
    this.emit(frame, 'take-control', path, {
      target: ref.instanceId,
      controllerId
    })
    return true
  }

  private transformMinion(
    ref: EntityRef,
    cardId: CardId,
    frame: EffectFrame,
    path: string
  ): void {
    if (ref.kind !== 'minion') return
    const minion = this.currentMinion(ref)
    const definition = cardDefinition(cardId)
    if (
      !minion ||
      isPermanentBoardObject(minion) ||
      !definition ||
      definition.type !== 'Minion'
    )
      return
    minion.cardId = cardId
    minion.baseStatsOverride = undefined
    minion.baseAttack = definition.attack
    minion.baseHealth = definition.health
    minion.attack = definition.attack
    minion.maxHealth = definition.health
    minion.health = definition.health
    minion.keywords = [...definition.keywords]
    minion.enchantments = []
    minion.grantedTriggers = []
    minion.attachedEffects = []
    minion.deathrattles = []
    minion.silenced = false
    minion.divineShield = definition.keywords.includes('divine-shield')
    minion.divineShieldConsumed = false
    minion.stealth = definition.keywords.includes('stealth')
    minion.stealthRevealed = false
    minion.immune = definition.keywords.includes('immune')
    minion.spellImmune = definition.keywords.includes('spell-immune')
    minion.frozenUntilTurn = null
    minion.damageTaken = 0
    if (cardId === CTHUN_ID) {
      const ritual = cthunEnchantment(
        this.allocateId('cthun-transform'),
        this.player(ref.participantId).cthun ?? EMPTY_CTHUN
      )
      minion.enchantments = [ritual] as DraftMinion['enchantments']
      minion.attack += ritual.attackDelta ?? 0
      minion.maxHealth += ritual.healthDelta ?? 0
      minion.health = minion.maxHealth
    }
    this.applyMinionBaseStats(minion, this.player(ref.participantId))
    this.emit(frame, 'transform', path, { target: ref.instanceId, cardId })
  }

  private cloneCopiedEnchantments(
    enchantments: readonly RuntimeEnchantment[]
  ): RuntimeEnchantment[] {
    return enchantments
      .filter((enchantment) => !enchantment.continuous)
      .map((enchantment) => ({
        ...clonePlain(enchantment),
        id: this.allocateId(`${enchantment.sourceInstanceId}:copied-enchantment`)
      }))
  }

  private cloneCopiedGrantedTriggers(
    triggers: readonly RuntimeGrantedTrigger[]
  ): RuntimeGrantedTrigger[] {
    return triggers.map((trigger) => ({
      ...clonePlain(trigger),
      id: this.allocateId(`${trigger.sourceInstanceId}:copied-trigger`)
    }))
  }

  private cloneCopiedAttachedEffects(
    effects: readonly RuntimeAttachedEffect[]
  ): RuntimeAttachedEffect[] {
    return effects.map((effect) => ({
      ...clonePlain(effect),
      id: this.allocateId(`${effect.sourceInstanceId}:copied-attached-effect`)
    }))
  }

  /**
   * Replaces an existing board minion's visible form and attached state with
   * an exact snapshot of another live minion. Runtime identity and entry/attack
   * history belong to the destination and are deliberately not copied.
   */
  private transformMinionIntoCopy(
    destinationRef: EntityRef,
    sourceRef: EntityRef,
    frame: EffectFrame,
    path: string
  ): void {
    if (destinationRef.kind !== 'minion' || sourceRef.kind !== 'minion') return
    const destination = this.currentMinion(destinationRef)
    const source = this.currentMinion(sourceRef)
    if (
      !destination ||
      !source ||
      isPermanentBoardObject(destination) ||
      isPermanentBoardObject(source)
    )
      return

    const sourceSnapshot = clonePlain(source) as DraftMinion
    const destinationIdentity = {
      instanceId: destination.instanceId,
      startedInDeck: destination.startedInDeck,
      ownerId: destination.ownerId,
      controllerId: destination.controllerId,
      creationOrdinal: destination.creationOrdinal,
      playOrder: destination.playOrder,
      summonedOnTurn: destination.summonedOnTurn,
      controllerChangedOnTurn: destination.controllerChangedOnTurn,
      lastAttackedOnTurn: destination.lastAttackedOnTurn,
      attacksUsedThisTurn: destination.attacksUsedThisTurn
    }

    Object.assign(destination, sourceSnapshot, destinationIdentity, {
      baseStatsOverride: sourceSnapshot.baseStatsOverride,
      enchantments: this.cloneCopiedEnchantments(sourceSnapshot.enchantments ?? []),
      grantedTriggers: this.cloneCopiedGrantedTriggers(
        sourceSnapshot.grantedTriggers ?? []
      ),
      attachedEffects: this.cloneCopiedAttachedEffects(
        sourceSnapshot.attachedEffects ?? []
      )
    })

    this.recomputeContinuousEffects()
    this.emit(frame, 'transform', path, {
      target: destination.instanceId,
      cardId: destination.cardId,
      copiedFrom: source.instanceId
    })
  }

  /**
   * Exchanges the actual board and hand instances.  This is deliberately not a
   * transform: the bounced minion keeps its identity in hand and the hand card
   * keeps its identity when it enters play.  All capacity checks happen before
   * either zone is changed, so a rejected cross-owner swap cannot half-resolve.
   */
  private swapBoardMinionWithHandCard(
    source: EntityRef,
    target: EntityRef,
    frame: EffectFrame,
    path: string
  ): boolean {
    if (source.kind !== 'minion' || target.kind !== 'card') return false
    const boardPlayer = this.player(source.participantId)
    const handPlayer = this.player(target.participantId)
    const boardIndex = boardPlayer.board.findIndex(
      (minion) => minion.instanceId === source.instanceId
    )
    const handIndex = handPlayer.hand.findIndex(
      (card) => card.instanceId === target.instanceId
    )
    const minion = boardIndex < 0 ? undefined : boardPlayer.board[boardIndex]
    const card = handIndex < 0 ? undefined : handPlayer.hand[handIndex]
    const definition = card ? cardDefinition(card.cardId) : undefined
    if (
      !minion ||
      isPermanentBoardObject(minion) ||
      !card ||
      !definition ||
      definition.type !== 'Minion'
    )
      return false

    const ownerId = minion.ownerId ?? boardPlayer.participantId
    const owner = this.player(ownerId)
    if (
      owner.participantId !== handPlayer.participantId &&
      owner.hand.length >= MAX_HAND_SIZE
    )
      return false

    const returned: DraftCard = {
      instanceId: minion.instanceId,
      cardId: minion.cardId,
      startedInDeck: minion.startedInDeck,
      ...(minion.baseStatsOverride
        ? {
            baseStatsOverride: { ...minion.baseStatsOverride },
            attack: minion.baseStatsOverride.attack,
            health: minion.baseStatsOverride.health
          }
        : {}),
      ownerId,
      controllerId: ownerId,
      creationOrdinal: minion.creationOrdinal,
      baseCost: cardDefinition(minion.cardId)?.cost ?? 0,
      currentCost: cardDefinition(minion.cardId)?.cost ?? 0,
      zone: 'hand',
      revealed: true
    }
    const incoming: DraftMinion = {
      instanceId: card.instanceId,
      cardId: card.cardId,
      startedInDeck: card.startedInDeck,
      attack: card.attack ?? definition.attack,
      health: card.health ?? definition.health,
      maxHealth: card.health ?? definition.health,
      summonedOnTurn: this.draft.turnNumber,
      lastAttackedOnTurn: null,
      ownerId: card.ownerId ?? handPlayer.participantId,
      controllerId: boardPlayer.participantId,
      creationOrdinal: card.creationOrdinal ?? this.nextEntityOrdinal++,
      ...(card.baseStatsOverride
        ? { baseStatsOverride: { ...card.baseStatsOverride } }
        : {}),
      baseAttack: card.baseStatsOverride?.attack ?? definition.attack,
      baseHealth: card.baseStatsOverride?.health ?? definition.health,
      keywords: [...definition.keywords],
      enchantments: copyPlainArray(
        (card.enchantments ?? []).filter((enchantment) => !enchantment.continuous)
      ),
      grantedTriggers: [],
      deathrattles: [],
      silenced: false,
      frozenUntilTurn: null,
      divineShield: definition.keywords.includes('divine-shield'),
      divineShieldConsumed: false,
      stealth: definition.keywords.includes('stealth'),
      stealthRevealed: false,
      immune: definition.keywords.includes('immune'),
      spellImmune: definition.keywords.includes('spell-immune'),
      attacksUsedThisTurn: 0,
      extraAttacksThisTurn: 0,
      maxAttacksPerTurn: definition.keywords.includes('mega-windfury')
        ? 4
        : definition.keywords.includes('windfury')
          ? 2
          : 1,
      damageTaken: Math.max(0, definition.health - (card.health ?? definition.health))
    }

    this.replaceBoard(
      boardPlayer,
      boardPlayer.board.map((entry, index) => (index === boardIndex ? incoming : entry))
    )
    if (owner.participantId === handPlayer.participantId) {
      this.applyCardZones(owner, {
        ...owner,
        hand: owner.hand.map((entry, index) => (index === handIndex ? returned : entry))
      } as DraftPlayer)
    } else {
      this.applyCardZones(handPlayer, {
        ...handPlayer,
        hand: handPlayer.hand.filter((_, index) => index !== handIndex)
      } as DraftPlayer)
      this.applyCardZones(owner, {
        ...owner,
        hand: [...owner.hand, returned]
      } as DraftPlayer)
    }
    this.emit(
      frame,
      'swap',
      path,
      {
        source: source.instanceId,
        target: target.instanceId,
        movement: 'board-hand',
        boardParticipantId: boardPlayer.participantId,
        handParticipantId: owner.participantId,
        position: boardIndex
      },
      {
        sourceInstanceId: minion.instanceId,
        participantId: ownerId,
        destination: 'hand',
        copy: false,
        cards: [returned],
        replacedHandCard: {
          participantId: handPlayer.participantId,
          instanceId: card.instanceId
        },
        handIndex: owner.hand.findIndex(
          (entry) => entry.instanceId === returned.instanceId
        )
      }
    )
    return true
  }

  private swapBoardMinionWithDeckCard(
    source: EntityRef,
    target: EntityRef,
    frame: EffectFrame,
    path: string
  ): boolean {
    if (source.kind !== 'minion' || target.kind !== 'card') return false
    const boardPlayer = this.player(source.participantId)
    const deckPlayer = this.player(target.participantId)
    const boardIndex = boardPlayer.board.findIndex(
      (minion) => minion.instanceId === source.instanceId
    )
    const deckIndex = deckPlayer.deck.findIndex(
      (card) => card.instanceId === target.instanceId
    )
    const minion = boardIndex < 0 ? undefined : boardPlayer.board[boardIndex]
    const card = deckIndex < 0 ? undefined : deckPlayer.deck[deckIndex]
    const definition = card ? cardDefinition(card.cardId) : undefined
    if (
      !minion ||
      isPermanentBoardObject(minion) ||
      !card ||
      !definition ||
      definition.type !== 'Minion'
    )
      return false

    const ownerId = minion.ownerId ?? boardPlayer.participantId
    const owner = this.player(ownerId)
    const returned: DraftCard = {
      instanceId: minion.instanceId,
      cardId: minion.cardId,
      startedInDeck: minion.startedInDeck,
      ...(minion.baseStatsOverride
        ? {
            baseStatsOverride: { ...minion.baseStatsOverride },
            attack: minion.baseStatsOverride.attack,
            health: minion.baseStatsOverride.health
          }
        : {}),
      ownerId,
      controllerId: ownerId,
      creationOrdinal: minion.creationOrdinal,
      baseCost: cardDefinition(minion.cardId)?.cost ?? 0,
      currentCost: cardDefinition(minion.cardId)?.cost ?? 0,
      zone: 'deck',
      revealed: false
    }
    const incoming: DraftMinion = {
      instanceId: card.instanceId,
      cardId: card.cardId,
      startedInDeck: card.startedInDeck,
      attack: card.attack ?? definition.attack,
      health: card.health ?? definition.health,
      maxHealth: card.health ?? definition.health,
      summonedOnTurn: this.draft.turnNumber,
      lastAttackedOnTurn: null,
      ownerId: card.ownerId ?? deckPlayer.participantId,
      controllerId: boardPlayer.participantId,
      creationOrdinal: card.creationOrdinal ?? this.nextEntityOrdinal++,
      ...(card.baseStatsOverride
        ? { baseStatsOverride: { ...card.baseStatsOverride } }
        : {}),
      baseAttack: card.baseStatsOverride?.attack ?? definition.attack,
      baseHealth: card.baseStatsOverride?.health ?? definition.health,
      keywords: [...definition.keywords],
      enchantments: copyPlainArray(
        (card.enchantments ?? []).filter((enchantment) => !enchantment.continuous)
      ),
      grantedTriggers: [],
      deathrattles: [],
      silenced: false,
      frozenUntilTurn: null,
      divineShield: definition.keywords.includes('divine-shield'),
      divineShieldConsumed: false,
      stealth: definition.keywords.includes('stealth'),
      stealthRevealed: false,
      immune: definition.keywords.includes('immune'),
      spellImmune: definition.keywords.includes('spell-immune'),
      attacksUsedThisTurn: 0,
      extraAttacksThisTurn: 0,
      maxAttacksPerTurn: definition.keywords.includes('mega-windfury')
        ? 4
        : definition.keywords.includes('windfury')
          ? 2
          : 1,
      damageTaken: Math.max(0, definition.health - (card.health ?? definition.health))
    }

    this.replaceBoard(
      boardPlayer,
      boardPlayer.board.map((entry, index) => (index === boardIndex ? incoming : entry))
    )
    if (owner.participantId === deckPlayer.participantId) {
      this.applyCardZones(deckPlayer, {
        ...deckPlayer,
        deck: deckPlayer.deck.map((entry, index) =>
          index === deckIndex ? returned : entry
        )
      } as DraftPlayer)
    } else {
      this.applyCardZones(deckPlayer, {
        ...deckPlayer,
        deck: deckPlayer.deck.filter((_, index) => index !== deckIndex)
      } as DraftPlayer)
      this.applyCardZones(owner, {
        ...owner,
        deck: [...owner.deck, returned]
      } as DraftPlayer)
    }
    this.emit(
      frame,
      'swap',
      path,
      {
        source: source.instanceId,
        target: target.instanceId,
        movement: 'board-deck',
        boardParticipantId: boardPlayer.participantId,
        deckParticipantId: deckPlayer.participantId,
        position: boardIndex
      },
      {
        sourceInstanceId: minion.instanceId,
        participantId: ownerId,
        destination: 'deck',
        copy: false,
        cards: [returned],
        replacedDeckCard: {
          participantId: deckPlayer.participantId,
          instanceId: card.instanceId,
          boardParticipantId: boardPlayer.participantId,
          minion: clonePlain(incoming) as BoardMinion,
          position: boardIndex
        }
      }
    )
    return true
  }

  private resurrect(
    ref: EntityRef,
    frame: EffectFrame,
    path: string,
    healthValue?: unknown,
    placement?: { policy: CardSummonPlacement | undefined; index: number }
  ): EntityRef | null {
    const entryPlayer = this.player(ref.participantId)
    let index = (entryPlayer.graveyard ?? []).findIndex(
      (entry) => entry.minion.instanceId === ref.instanceId
    )
    // An action sequence such as Reincarnate destroys and immediately
    // resurrects its target. Commit that death boundary before looking up the
    // snapshot: otherwise the dead minion still consumes a board slot and has
    // not yet entered resurrection history.
    const current = this.currentMinion(ref)
    if (index < 0 && current && current.health <= 0) {
      this.processDeaths(true)
      index = (entryPlayer.graveyard ?? []).findIndex(
        (entry) => entry.minion.instanceId === ref.instanceId
      )
    }
    const entry = index >= 0 ? entryPlayer.graveyard?.[index] : undefined
    const snapshot = entry?.minion ?? this.currentMinion(ref)
    if (!snapshot) return null
    const definition = cardDefinition(snapshot.cardId)
    if (!definition || definition.type !== 'Minion') return null
    const controllerId =
      entry?.controllerId ?? snapshot.controllerId ?? ref.participantId
    const baseStats =
      snapshot.baseStatsOverride ?? this.player(controllerId).minionBaseStats
    const baseAttack = baseStats?.attack ?? definition.attack
    const baseHealth = baseStats?.health ?? definition.health
    const health =
      healthValue === 'full' || healthValue === undefined
        ? baseHealth
        : this.queries.evaluate(healthValue, frame)
    const ritual =
      snapshot.cardId === CTHUN_ID
        ? cthunEnchantment(
            this.allocateId('cthun-resurrect'),
            this.player(controllerId).cthun ?? EMPTY_CTHUN
          )
        : undefined
    const maximumHealth = baseHealth + (ritual?.healthDelta ?? 0)
    const summoned = this.createMinion(
      controllerId,
      snapshot.cardId,
      frame,
      path,
      undefined,
      placement
        ? this.summonPosition(frame, controllerId, placement.policy, placement.index)
        : this.player(controllerId).board.length,
      {
        ...snapshot,
        health:
          healthValue === undefined || healthValue === 'full' ? maximumHealth : health,
        maxHealth: maximumHealth,
        attack: baseAttack + (ritual?.attackDelta ?? 0),
        baseStatsOverride: baseStats,
        baseAttack,
        baseHealth,
        keywords: [...definition.keywords],
        enchantments: ritual ? [ritual] : [],
        grantedTriggers: [],
        deathrattles: [],
        silenced: false,
        frozenUntilTurn: null,
        divineShield: definition.keywords.includes('divine-shield'),
        divineShieldConsumed: false,
        stealth: definition.keywords.includes('stealth'),
        stealthRevealed: false,
        immune: definition.keywords.includes('immune'),
        spellImmune: definition.keywords.includes('spell-immune')
      } as DraftMinion,
      undefined,
      false,
      undefined,
      snapshot.instanceId
    )
    if (summoned && index >= 0) this.removeGraveyardAt(entryPlayer, index)
    return summoned
  }

  /** Typed block actions narrow here; runtime-created blocks keep the record guard. */
  private runValidatedAction(
    action: CardAction,
    frame: EffectFrame,
    path: string
  ): void {
    if (!isRecord(action)) return
    switch (action.action) {
      case 'destroy-mana-crystal':
      case 'gain-mana':
      case 'overload':
      case 'unlock-overload':
        return runManaAction(action, frame, path, this.manaContext)
      default:
        return this.runAction(action, frame, path)
    }
  }

  private spendAllMana(
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    for (const participantId of this.targetPlayers(action, frame)) {
      const player = this.player(participantId)
      const spent = Math.max(0, player.mana.available)
      player.mana = { ...player.mana, available: 0, temporary: 0 }
      if (typeof action.storeAs === 'string')
        frame.storedValues.set(action.storeAs, spent)
      this.emit(frame, 'spend-all-mana', path, { participantId, spent })
    }
  }

  private buffCthun(
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    if (action.cardId !== CTHUN_ID) return
    const attack = Math.floor(this.queries.evaluate(action.attack ?? 0, frame))
    const health = Math.floor(this.queries.evaluate(action.health ?? 0, frame))
    const taunt = Array.isArray(action.keywords) && action.keywords.includes('taunt')
    for (const participantId of this.targetPlayers(action, frame)) {
      const player = this.player(participantId)
      const before = cthunSnapshot(player)
      const previous = player.cthun ?? EMPTY_CTHUN
      player.cthun = {
        attack: previous.attack + attack,
        health: previous.health + health,
        taunt: previous.taunt || taunt
      }
      for (const card of [
        ...player.deck,
        ...player.hand,
        ...(player.revealedCards ?? [])
      ]) {
        Object.assign(card, applyCthunToCard(card, player))
      }
      for (const minion of player.board) {
        if (minion.cardId !== CTHUN_ID) continue
        const enchantment = cthunEnchantment(this.allocateId('cthun-buff'), {
          attack,
          health,
          taunt
        })
        minion.enchantments = [
          ...(minion.enchantments ?? []),
          enchantment
        ] as DraftMinion['enchantments']
        minion.attack += attack
        minion.maxHealth += health
        minion.health += health
        minion.damageTaken = Math.max(0, minion.maxHealth - minion.health)
      }
      this.emit(frame, 'buff-cthun', path, {
        participantId,
        cardId: CTHUN_ID,
        attack,
        health,
        target: before.id,
        before,
        snapshot: cthunSnapshot(player)
      })
    }
  }

  private summonJade(
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    const counter =
      typeof action.counter === 'string' ? action.counter : 'jade-golem-size'
    const initialSize =
      typeof action.initialSize === 'number'
        ? Math.max(1, Math.floor(action.initialSize))
        : 1
    const maximumSize =
      typeof action.maximumSize === 'number'
        ? Math.max(initialSize, Math.floor(action.maximumSize))
        : initialSize
    const pool = Array.isArray(action.pool)
      ? action.pool.filter((entry): entry is string => typeof entry === 'string')
      : []
    for (const participantId of this.targetPlayers(action, frame)) {
      const player = this.player(participantId)
      const currentSize = Math.min(
        maximumSize,
        Math.max(initialSize, player.counters?.[counter] ?? initialSize)
      )
      const cardId = pool[currentSize - 1] as CardId | undefined
      const summoned = cardId
        ? this.createMinion(participantId, cardId, frame, path)
        : null
      const nextSize = Math.min(maximumSize, currentSize + 1)
      player.counters = { ...(player.counters ?? {}), [counter]: nextSize }
      if (summoned && typeof action.storeAs === 'string')
        frame.stored.set(action.storeAs, [summoned])
      this.emit(frame, 'summon-jade-golem', path, {
        participantId,
        cardId: cardId ?? null,
        instanceId: summoned?.instanceId ?? null,
        size: currentSize,
        nextSize
      })
    }
  }

  private copyStats(
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    const source = this.sourceEntities(action, frame)[0]
    if (!source) return
    const stats = Array.isArray(action.stats)
      ? action.stats.filter((entry): entry is string => typeof entry === 'string')
      : ['attack', 'health']
    const sourceAttack = this.readAttack(source)
    const sourceHealth = this.readMaximumHealth(source)
    for (const target of this.actionTargets(action, frame)) {
      if (target.kind !== 'minion' || source.kind !== 'minion') continue
      const update: Record<string, unknown> = { action: 'modify' }
      if (stats.includes('attack'))
        update.attack = { operation: 'set', value: sourceAttack }
      if (stats.includes('health'))
        update.health = { operation: 'set', value: sourceHealth }
      if (Object.keys(update).length === 1) continue
      this.modifyEntity(target, update, frame, path)
      frame.lastActionTarget = target
    }
  }

  private refreshMana(
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    for (const participantId of this.targetPlayers(action, frame)) {
      const player = this.player(participantId)
      const amount = action.amount
      const available =
        amount === 'all'
          ? player.mana.maximum + (player.mana.temporary ?? 0)
          : Math.min(
              player.mana.maximum + (player.mana.temporary ?? 0),
              player.mana.available +
                (typeof amount === 'number' ? Math.max(0, Math.floor(amount)) : 0)
            )
      player.mana = { ...player.mana, available }
      this.emit(frame, 'refresh-mana', path, { participantId, available })
    }
  }

  private refreshHeroPower(
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    for (const participantId of this.targetPlayers(action, frame)) {
      const player = this.player(participantId)
      player.heroPower.available = true
      this.emit(frame, 'refresh-hero-power', path, { participantId })
    }
  }

  private setHeroPowerCost(
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    if (typeof action.cost !== 'number') return
    const cost = Math.max(0, Math.floor(action.cost))
    for (const participantId of this.targetPlayers(action, frame)) {
      const player = this.player(participantId)
      player.heroPower.cost = cost
      if (action.appliesToFutureHeroPowers === true) player.heroPowerCostOverride = cost
      this.emit(frame, 'set-hero-power-cost', path, { participantId, cost })
    }
  }

  private shuffleDeadCthun(
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    if (action.cardId !== CTHUN_ID) return
    for (const participantId of this.targetPlayers(action, frame)) {
      const player = this.player(participantId)
      if (
        !player.cthunDied &&
        !(player.graveyard ?? []).some((entry) => entry.minion.cardId === CTHUN_ID)
      )
        continue
      const definition = cardDefinition(CTHUN_ID)!
      const card = applyCthunToCard(
        {
          instanceId: this.allocateId(participantId + ':cthun'),
          cardId: CTHUN_ID,
          ownerId: participantId,
          controllerId: participantId,
          creationOrdinal: this.nextEntityOrdinal++,
          baseCost: definition.cost,
          currentCost: definition.cost,
          zone: 'deck',
          revealed: false
        },
        player
      )
      this.applyCardZones(
        player,
        insertCardIntoPlayer(player, card, 'deck') as DraftPlayer
      )
      this.applyCardZones(player, { ...player, deck: this.shuffle(player.deck) })
      this.recordShuffleIntoDeck(participantId, frame.controllerId)
      this.emit(frame, 'shuffle-dead-cthun', path, {
        participantId,
        cardId: CTHUN_ID,
        instanceId: card.instanceId
      })
      this.annotateDeckAddition(frame, path, participantId, [
        { card, visibleTo: 'all' }
      ])
    }
  }

  private castRandomSpells(
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    if (
      action.onlyIfElementalLastTurn === true &&
      !this.player(frame.controllerId).elementalPlayedLastTurn
    )
      return
    const manaBudget =
      typeof action.manaBudget === 'number'
        ? Math.max(0, Math.floor(action.manaBudget))
        : undefined
    // Budgeted casts have a defensive ceiling for pathological zero-cost RNG.
    const count =
      manaBudget === undefined
        ? Math.max(0, Math.floor(this.queries.evaluate(action.count ?? 0, frame)))
        : 100
    let remainingMana = manaBudget ?? 0
    if (count === 0 || manaBudget === 0) return
    const authoredPool = Array.isArray(action.pool)
      ? action.pool
          .filter((entry): entry is string => typeof entry === 'string')
          .map((cardId) => CARD_CATALOG.get(cardId))
          .filter(
            (definition): definition is CardDefinition => definition !== undefined
          )
      : CARD_CATALOG.all.filter(isGeneratableCard)
    const pool = authoredPool.filter((definition) => {
      if (!isGeneratableCard(definition)) return false
      if (
        definition.type !== 'Spell' ||
        (definition.collectible !== true && action.includeUncollectible !== true)
      )
        return false
      const candidate: EntityRef = {
        instanceId: `${frame.controllerId}:random-spell:${definition.id}`,
        kind: 'card',
        participantId: frame.controllerId,
        zone: 'revealed',
        cardId: definition.id
      }
      return this.queries.matchesFilter(candidate, action.filter, frame)
    })
    // Snapshot the cast count and controller: pre-nerf Yogg keeps resolving
    // after destruction, transformation, silence, or removal from the board.
    this.automaticChoiceDepth += 1
    try {
      for (let index = 0; index < count && pool.length > 0; index += 1) {
        if (
          manaBudget !== undefined &&
          this.draft.players.some((player) => player.hero.health <= 0)
        )
          break
        const eligible =
          manaBudget === undefined
            ? pool
            : pool.filter((card) => card.cost <= remainingMana)
        if (
          manaBudget !== undefined &&
          (remainingMana <= 0 || !eligible.some((card) => card.cost > 0))
        )
          break
        const definition = eligible[Math.floor(this.rng.next() * eligible.length)]
        if (!definition || definition.type !== 'Spell') continue
        if (manaBudget !== undefined) remainingMana -= definition.cost
        const source: EntityRef = {
          instanceId: this.allocateId(`${frame.controllerId}:random-spell`),
          kind: 'card',
          participantId: frame.controllerId,
          zone: 'revealed',
          cardId: definition.id
        }
        const card: DraftCard = {
          instanceId: source.instanceId,
          cardId: definition.id,
          ownerId: frame.controllerId,
          controllerId: frame.controllerId,
          creationOrdinal: this.nextEntityOrdinal++,
          baseCost: definition.cost,
          currentCost: definition.cost,
          zone: 'discarded',
          revealed: true,
          knownTo: [frame.controllerId]
        }
        const choices = collectChoiceOptions(definition.effects)
        const choiceIndex =
          choices && choices.length > 0
            ? this.combinedChooseOneActive(frame.controllerId)
              ? -1
              : Math.floor(this.rng.next() * choices.length)
            : undefined
        const targetFrame = {
          ...this.frameFor(source, null, []),
          choiceIndex
        }
        const selectors = this.targetSelectorsFor(definition, targetFrame, choiceIndex)
        const chosenTargets: EntityRef[] = []
        const usedTargets = new Set<string>()
        for (const selector of selectors) {
          const candidates = this.legalInputCandidates(selector, targetFrame).filter(
            (candidate) => !usedTargets.has(entityKey(candidate))
          )
          const enemies = candidates.filter(
            (candidate) => candidate.participantId !== frame.controllerId
          )
          const preferred =
            action.preferEnemies === true && enemies.length > 0 ? enemies : candidates
          const selected =
            preferred[Math.floor(this.rng.next() * preferred.length)] ?? null
          if (!selected) continue
          chosenTargets.push(selected)
          usedTargets.add(entityKey(selected))
        }
        const presentCast = (
          type: 'random-spell-started' | 'random-spell-completed'
        ): void => {
          this.events.push({
            type,
            castId: source.instanceId,
            participantId: frame.controllerId,
            cardId: definition.id,
            // Playback needs live zones, not a duplicate of accumulated history/trace.
            // Cloning never advances RNG, derives auras, or runs rule checkpoints.
            state: clonePlain({
              ...this.draft,
              history: undefined,
              effectTrace: undefined
            }) as unknown as OpeningMatchState
          })
        }
        presentCast('random-spell-started')
        const resolvedTargets = [...chosenTargets]
        for (
          let targetIndex = 0;
          targetIndex < resolvedTargets.length;
          targetIndex += 1
        ) {
          const target = resolvedTargets[targetIndex]
          if (target.kind !== 'minion') continue
          const targeted = this.emitCardPlayedSemantic(
            source,
            target,
            card,
            'spell-targeted-minion'
          )
          if (targeted.redirectTarget)
            resolvedTargets[targetIndex] = targeted.redirectTarget
        }
        const castEvent = this.emitCardPlayedSemantic(
          source,
          resolvedTargets[0] ?? source,
          card,
          'spell-cast',
          'cast',
          { spellTargets: resolvedTargets }
        )
        this.emit(frame, 'cast-spell', `${path}[${index}]`, {
          participantId: frame.controllerId,
          instanceId: source.instanceId,
          cardId: definition.id
        })
        if (castEvent.cancelled) {
          presentCast('random-spell-completed')
          continue
        }
        this.runCardBlocks(
          definition,
          'cast',
          {
            ...this.frameFor(source, null, resolvedTargets),
            choiceIndex
          },
          `${path}[${index}]`
        )
        // Each automatically cast spell is a complete resolution, even inside
        // another effect's phase (for example a multi-spell Battlecry).
        this.processDeaths(true)
        this.emitCardPlayedSemantic(
          source,
          resolvedTargets[0] ?? source,
          card,
          'spell-resolved',
          'cast'
        )
        presentCast('random-spell-completed')
      }
    } finally {
      this.automaticChoiceDepth -= 1
    }
  }

  private createKazakusPotion(
    action: Record<string, unknown>,
    frame: EffectFrame,
    path: string
  ): void {
    const sourceCardId = frame.sourceCardId
    if (!sourceCardId) return
    const costOptions = kazakusCostOptions(action)
    if (costOptions.length === 0) return
    for (const participantId of this.targetPlayers(action, frame)) {
      const pending: Omit<PendingCardChoice, 'queued'> = {
        participantId,
        sourceCardInstanceId: frame.source.instanceId,
        sourceCardId,
        options: costOptions.map((option, choice) => ({
          choice,
          label:
            cardDefinition(option.presentationCardId)?.name ??
            option.presentationCardId,
          presentationCardId: option.presentationCardId,
          presentationCost: option.cost
        })),
        resolution: {
          type: 'kazakus-potion',
          stage: 'cost',
          costOptions
        }
      }
      const queued = Boolean(this.draft.pendingCardChoice)
      if (this.draft.pendingCardChoice) {
        this.draft.pendingCardChoice.queued = [
          ...(this.draft.pendingCardChoice.queued ?? []),
          pending as unknown as NonNullable<
            DraftState['pendingCardChoice']
          >['queued'] extends readonly (infer Entry)[]
            ? Entry
            : never
        ]
      } else
        this.draft.pendingCardChoice =
          pending as unknown as DraftState['pendingCardChoice']
      if (!queued)
        this.events.push({
          type: 'card-choice-started',
          participantId,
          sourceCardInstanceId: frame.source.instanceId,
          sourceCardId,
          options: pending.options
        })
      this.emit(frame, 'create-kazakus-potion', path, {
        participantId,
        costs: costOptions.map((option) => option.cost)
      })
    }
  }

  private damageTargets(
    action: Record<string, unknown>,
    frame: EffectFrame
  ): EntityRef[] {
    if (isRecord(action.target) && action.target.selection === 'random') {
      for (const player of this.draft.players)
        for (const minion of player.board)
          if (minion.health <= 0)
            frame.randomDamageExcluded.add(
              entityKey({
                kind: 'minion',
                participantId: player.participantId,
                instanceId: minion.instanceId,
                zone: 'board'
              })
            )
    }
    const targets = [...this.actionTargets(action, frame)]
    if (!isRecord(action.target) || action.target.selection !== 'random') {
      targets.sort(
        (left, right) =>
          (this.playOrderFor(left) ?? -1) - (this.playOrderFor(right) ?? -1)
      )
      if (action.damageOrder === 'reverse-play-order') targets.reverse()
    }
    return targets
  }

  private prepareDamage(
    action: Record<string, unknown>,
    target: EntityRef,
    frame: EffectFrame,
    path: string,
    skipSpellScaling = false
  ): () => void {
    const amount = this.queries.withTarget(frame, target, () => {
      const minimum =
        typeof action.minimum === 'number' ? Math.floor(action.minimum) : null
      const maximum =
        typeof action.maximum === 'number' ? Math.floor(action.maximum) : null
      return minimum !== null && maximum !== null && maximum >= minimum
        ? minimum + Math.floor(this.rng.next() * (maximum - minimum + 1))
        : this.queries.evaluate(action.amount, frame)
    })
    return () => {
      this.queries.withTarget(frame, target, () => {
        frame.lastDamageAmount = amount
        this.applyDamage(target, amount, frame, path, {
          skipSpellScaling,
          ...(typeof action.spellDamageBonusMultiplier === 'number'
            ? { spellDamageBonusMultiplier: action.spellDamageBonusMultiplier }
            : {})
        })
      })
      frame.lastActionTarget = target
    }
  }

  private summonGroupSequence = 0

  private runAction(actionValue: unknown, frame: EffectFrame, path: string): void {
    const previous = frame.summonGroupId
    frame.summonGroupId = `${this.resolutionId}:summons:${this.summonGroupSequence++}`
    try {
      this.runActionBody(actionValue, frame, path)
    } finally {
      frame.summonGroupId = previous
    }
  }

  private runActionBody(actionValue: unknown, frame: EffectFrame, path: string): void {
    if (!isRecord(actionValue) || typeof actionValue.action !== 'string') return
    const action = actionValue
    const name = action.action as string
    switch (name) {
      case 'draw-until-full':
        this.runAction(
          {
            action: 'draw-until',
            player: action.player ?? 'self',
            handSize: MAX_HAND_SIZE
          },
          frame,
          path
        )
        return
      case 'empty-hand':
        this.runAction(
          {
            action: 'discard',
            target: {
              type: 'card',
              zone: 'hand',
              controller: action.player ?? 'opponent',
              selection: 'all'
            }
          },
          frame,
          path
        )
        return
      case 'enable-ninja-cycle':
        this.player(frame.controllerId).ninjaCycle = true
        return
      case 'discover-shokk-beasts':
        for (const attack of [8, 6, 4]) {
          const pool = CARD_CATALOG.all
            .filter(
              (card) =>
                card.collectible &&
                card.type === 'Minion' &&
                cardHasTribe(card, 'Beast') &&
                card.attack === attack
            )
            .map((card) => card.id)
          this.runAction(
            { action: 'discover', player: 'self', count: 3, pool, setChosenCost: 2 },
            frame,
            `${path}.${attack}`
          )
        }
        return
      case 'adapt-future-minions':
        this.runAction(
          { action: 'adapt', count: 2, appliesToFutureMinions: true },
          frame,
          path
        )
        return
      case 'distribute-original-quest-rewards': {
        const ids = [
          'barnabus_the_stomper',
          'queen_carnassa',
          'time_warp',
          'galvadon',
          'amara_warden_of_hope',
          'crystal_core',
          'megafin',
          'nether_portal',
          'sulfuras'
        ].map((id) => asCardId(`journey_to_ungoro_${id}`))
        const shuffled = this.shuffle(ids)
        for (const cardId of shuffled.slice(0, 1))
          this.addCardToHand(frame.controllerId, cardId, frame, path)
        // One shuffle operation distributes the eight distinct remaining rewards.
        const player = this.player(frame.controllerId)
        const additions: DeckAddition['cards'][number][] = []
        for (const cardId of shuffled.slice(1)) {
          const definition = CARD_CATALOG.require(cardId)
          player.deck.push({
            instanceId: this.allocateId(`${frame.controllerId}:quest-reward`),
            cardId,
            ownerId: frame.controllerId,
            controllerId: frame.controllerId,
            baseCost: definition.cost,
            currentCost: definition.cost,
            zone: 'deck',
            revealed: false
          })
          additions.push({ card: player.deck.at(-1)!, visibleTo: [] })
        }
        player.deck = this.shuffle(player.deck)
        this.recordShuffleIntoDeck(frame.controllerId, frame.controllerId)
        this.emit(frame, name, path, {
          participantId: frame.controllerId,
          count: additions.length
        })
        this.annotateDeckAddition(frame, path, frame.controllerId, additions)
        return
      }
      case 'grant-extra-turn-once':
      case 'grant-extra-turn': {
        const amount = integer(this.queries.evaluate(action.amount ?? 1, frame))
        for (const participantId of this.targetPlayers(action, frame)) {
          const player = this.player(participantId)
          const onceKey =
            name === 'grant-extra-turn-once'
              ? `extra-turn:${String(action.counter)}`
              : null
          if (onceKey && (player.counters?.[onceKey] ?? 0) > 0) continue
          if (onceKey && amount > 0)
            player.counters = { ...(player.counters ?? {}), [onceKey]: 1 }
          for (let index = 0; index < amount; index++) {
            this.step(path, 'action')
            this.draft.extraTurnQueue = [
              ...(this.draft.extraTurnQueue ?? []),
              participantId
            ]
          }
          if (amount > 0) this.emit(frame, name, path, { participantId, amount })
        }
        return
      }
      case 'open-nether-portal':
      case 'open-underfel-rift': {
        const player = this.player(frame.controllerId)
        if (player.board.length >= MAX_BOARD_SIZE) return
        const boardObject =
          name === 'open-underfel-rift' ? 'underfel-rift' : 'nether-portal'
        const portal: DraftMinion = {
          instanceId: this.allocateId(`${frame.controllerId}:${boardObject}`),
          cardId: asCardId(
            boardObject === 'underfel-rift'
              ? 'journey_to_ungoro_underfel_rift'
              : 'journey_to_ungoro_nether_portal'
          ),
          boardObject,
          dormant: true,
          attack: 0,
          health: 0,
          maxHealth: 0,
          baseAttack: 0,
          baseHealth: 0,
          summonedOnTurn: this.draft.turnNumber,
          lastAttackedOnTurn: null,
          ownerId: frame.controllerId,
          controllerId: frame.controllerId,
          creationOrdinal: this.nextEntityOrdinal++,
          playOrder: this.nextEntityOrdinal++
        }
        const position = this.insertBoardMinion(player, portal)
        this.emit(frame, name, path, {
          participantId: frame.controllerId,
          instanceId: portal.instanceId,
          cardId: portal.cardId,
          position
        })
        // Reuse only the board-entry presentation event, never summon semantics.
        this.events.push({
          type: 'minion-summoned',
          participantId: frame.controllerId,
          minion: clonePlain(portal) as BoardMinion,
          position
        })
        return
      }
      case 'refill-original-decks': {
        for (const participantId of this.targetPlayers(action, frame)) {
          const player = this.player(participantId)
          const cards = (player.originalDeckCardIds ?? []).flatMap((cardId) => {
            const definition = cardDefinition(cardId)
            return definition
              ? [
                  {
                    instanceId: this.allocateId(`${player.participantId}:refill`),
                    cardId,
                    startedInDeck: true,
                    ownerId: player.participantId,
                    controllerId: player.participantId,
                    creationOrdinal: this.nextEntityOrdinal++,
                    baseCost: definition.cost,
                    currentCost: definition.cost,
                    zone: 'deck' as const,
                    revealed: false
                  }
                ]
              : []
          })
          player.deck = this.shuffle(cards)
          this.emit(frame, name, path, {
            participantId: player.participantId,
            count: cards.length
          })
        }
        return
      }
      case 'mark-draw-scaling': {
        const counterKey = stringValue(action.counter) ?? 'draw-scaling'
        let marked = 0
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind !== 'card') continue
          const card = this.currentCard(target)
          if (!card) continue
          card.scalingCounter = counterKey
          marked += 1
        }
        if (marked > 0)
          this.emit(frame, name, path, { counter: counterKey, count: marked })
        return
      }
      case 'set-minion-base-stats': {
        const stats = {
          attack: Math.max(0, Math.floor(this.queries.evaluate(action.attack, frame))),
          health: Math.max(1, Math.floor(this.queries.evaluate(action.health, frame)))
        }
        for (const participantId of this.targetPlayers(action, frame)) {
          const player = this.player(participantId)
          player.minionBaseStats = { ...stats }
          for (const card of [...player.hand, ...player.deck])
            this.applyCardBaseStats(card, player)
          for (const minion of player.board) {
            if (cardDefinition(minion.cardId)?.type !== 'Minion' || minion.dormant)
              continue
            this.applyMinionBaseStats(minion, player)
            const ref: EntityRef = {
              instanceId: minion.instanceId,
              kind: 'minion',
              participantId,
              zone: 'board',
              cardId: minion.cardId
            }
            this.setSwappedMinionStats(ref, stats, {}, frame)
          }
          this.emit(frame, name, path, { participantId, ...stats })
        }
        return
      }
      case 'shuffle-cards':
      case 'shuffle-random-minions': {
        const subtype = stringValue(action.tribe)
        const fixedCardId = this.actionCardId(action)
        const fixedCard = fixedCardId ? cardDefinition(fixedCardId) : undefined
        const count = Math.max(
          0,
          Math.floor(this.queries.evaluate(action.count, frame))
        )
        const pool =
          name === 'shuffle-cards'
            ? fixedCard
              ? [fixedCard]
              : []
            : CARD_CATALOG.all.filter(
                (card) =>
                  card.type === 'Minion' &&
                  subtype !== null &&
                  cardHasTribe(card, subtype) &&
                  (action.includeUncollectible === true || card.collectible === true)
              )
        if (pool.length === 0) return
        for (const participantId of this.targetPlayers(action, frame)) {
          const player = this.player(participantId)
          const added: DraftCard[] = []
          for (let index = 0; index < count; index += 1) {
            const selected =
              name === 'shuffle-cards'
                ? pool[0]!
                : pool[Math.floor(this.rng.next() * pool.length)]!
            added.push({
              instanceId: this.allocateId(`${participantId}:shuffled`),
              cardId: selected.id,
              ownerId: participantId,
              controllerId: participantId,
              creationOrdinal: this.nextEntityOrdinal++,
              baseCost: selected.cost,
              currentCost: selected.cost,
              zone: 'deck',
              revealed: false
            })
          }
          player.deck = this.shuffle([...player.deck, ...added])
          if (added.length)
            this.recordShuffleIntoDeck(participantId, frame.controllerId)
          this.emit(frame, name, path, { participantId, count: added.length })
          this.annotateDeckAddition(
            frame,
            path,
            participantId,
            added.map((card) => ({
              card,
              visibleTo: name === 'shuffle-cards' ? 'all' : []
            }))
          )
        }
        return
      }
      case 'steal-minion-from-deck': {
        const opponentId = this.queries.otherPlayer(frame.controllerId)
        const opponent = this.player(opponentId)
        const candidates = opponent.deck.filter(
          (card) => cardDefinition(card.cardId)?.type === 'Minion'
        )
        const selected = candidates[Math.floor(this.rng.next() * candidates.length)]
        if (!selected) return
        opponent.deck = opponent.deck.filter(
          (card) => card.instanceId !== selected.instanceId
        )
        const owner = this.player(frame.controllerId)
        const burned = owner.hand.length >= MAX_HAND_SIZE
        const moved: DraftCard = {
          ...selected,
          controllerId: frame.controllerId,
          zone: burned ? 'discarded' : 'hand',
          revealed: !burned,
          knownTo: burned ? [] : [frame.controllerId]
        }
        this.applyCardZones(
          owner,
          insertCardIntoPlayer(
            owner as unknown as OpeningPlayerState,
            moved,
            moved.zone!
          )
        )
        if (!burned) this.recordCardAddedToHand(frame.controllerId, selected.cardId)
        this.events.push(
          burned
            ? {
                type: 'card-burned',
                origin: 'deck',
                sourceParticipantId: opponentId,
                participantId: frame.controllerId,
                card: clonePlain(moved) as OpeningCard
              }
            : {
                type: 'card-generated',
                participantId: frame.controllerId,
                card: clonePlain(moved) as OpeningCard,
                origin: { kind: 'deck', participantId: opponentId }
              }
        )
        this.emit(frame, name, path, {
          from: opponentId,
          to: frame.controllerId,
          cardId: selected.cardId,
          instanceId: selected.instanceId,
          burned
        })
        return
      }
      case 'adapt': {
        if (this.draft.players.some((player) => player.hero.health <= 0)) return
        const targets = (
          action.target === undefined
            ? [frame.source]
            : this.actionTargets(action, frame)
        ).filter(
          (target) =>
            target.kind === 'minion' &&
            target.zone === 'board' &&
            (this.currentMinion(target)?.health ?? 0) > 0
        )
        if (!targets.length) return
        const targetInstanceIds = [
          ...new Set(targets.map((target) => target.instanceId))
        ]
        const source = this.currentMinion(targets[0]!)!
        const picks = Math.max(1, Math.floor(Number(action.count ?? 1)))
        if (this.automaticChoiceDepth > 0) {
          // One random selection per round applies to the whole captured group.
          for (let pick = 0; pick < picks; pick += 1) {
            const liveTargets = this.liveAdaptTargets(
              targetInstanceIds,
              frame.controllerId
            )
            if (!liveTargets.length) break
            const pending = this.createAdaptChoice(
              frame.controllerId,
              targetInstanceIds,
              source.cardId,
              1
            )
            const selected =
              pending.options[Math.floor(this.rng.next() * pending.options.length)]
            const definition = selected?.presentationCardId
              ? CARD_CATALOG.get(selected.presentationCardId)
              : undefined
            if (!definition) break
            for (const target of liveTargets) {
              this.runCardBlocks(
                definition,
                'cast',
                this.frameFor(target, null, [target]),
                'automatic-choice.adapt'
              )
              this.emit(frame, name, path, {
                participantId: frame.controllerId,
                targetInstanceId: target.instanceId,
                cardIds: [definition.id]
              })
            }
            if (action.appliesToFutureMinions === true)
              this.player(frame.controllerId).futureAdaptations = [
                ...(this.player(frame.controllerId).futureAdaptations ?? []),
                definition.id
              ]
            this.processDeaths()
          }
          return
        }
        const pending = this.createAdaptChoice(
          frame.controllerId,
          targetInstanceIds,
          source.cardId,
          picks,
          { instanceId: frame.source.instanceId, cardId: frame.source.cardId! }
        )
        if (this.draft.pendingCardChoice) {
          this.draft.pendingCardChoice.queued = [
            ...(this.draft.pendingCardChoice.queued ?? []),
            clonePlain(pending) as Mutable<Omit<PendingCardChoice, 'queued'>>
          ]
        } else {
          this.draft.pendingCardChoice = clonePlain(
            pending
          ) as DraftState['pendingCardChoice']
          this.announcePendingCardChoice()
        }
        return
      }
      case 'resurrect-discovered-minion': {
        const reference = stringValue(action.reference)
        const selected = reference ? frame.stored.get(reference)?.[0] : undefined
        if (!selected?.cardId) return
        for (const owner of this.draft.players) {
          const index = (owner.graveyard ?? []).findIndex(
            (entry) =>
              entry.controllerId === frame.controllerId &&
              entry.minion.cardId === selected.cardId
          )
          if (index < 0) continue
          const entry = owner.graveyard?.[index]
          if (!entry) return
          this.resurrect(
            {
              instanceId: entry.minion.instanceId,
              kind: 'minion',
              participantId: owner.participantId,
              zone: 'graveyard',
              cardId: entry.minion.cardId
            },
            frame,
            path
          )
          return
        }
        return
      }
      case 'attack-target': {
        if (frame.source.kind !== 'minion' || frame.source.zone !== 'board') return
        const target = frame.event?.target
        if (!target || target.kind !== 'minion') return
        if (
          frame.source.participantId === target.participantId ||
          !this.combatCanMakeForcedMinionAttack(frame.source) ||
          !this.liveCombatTarget(target)
        )
          return
        this.resolveForcedMinionAttack(frame.source, target)
        return
      }
      case 'prevent-weapon-durability-loss':
        return
      case 'discard-weapons-and-gain-stats': {
        if (frame.source.kind !== 'minion') return
        const player = this.player(frame.controllerId)
        let attack = 0
        let health = 0
        const weapons = [...player.hand].filter(
          (card) => cardDefinition(card.cardId)?.type === 'Weapon'
        )
        for (const card of weapons) {
          const ref: EntityRef = {
            instanceId: card.instanceId,
            kind: 'card',
            participantId: player.participantId,
            zone: 'hand',
            cardId: card.cardId
          }
          const removed = this.removeCard(ref)
          const definition = removed ? cardDefinition(removed.cardId) : undefined
          if (!removed || definition?.type !== 'Weapon') continue
          attack += definition.attack
          health += definition.durability
          this.addToDiscardedCards(player, removed)
          const discardedRef: EntityRef = { ...ref, zone: 'discarded' }
          this.emitSemantic({
            type: 'card-discarded',
            source: frame.source,
            target: discardedRef,
            controllerId: player.participantId,
            targetControllerId: player.participantId,
            cardId: removed.cardId,
            cardInstanceId: removed.instanceId,
            kind: 'discard'
          })
        }
        if (attack !== 0 || health !== 0)
          this.modifyEntity(
            frame.source,
            { action: 'modify', attack, health },
            frame,
            path + '.gain-stats'
          )
        this.emit(frame, name, path, { count: weapons.length, attack, health })
        return
      }
      case 'renounce-darkness':
        this.renounceDarkness(frame, path)
        return
      case 'replace-hand-spells-with-opponent-class-spells': {
        const opponentClass = HERO_CATALOG.get(
          this.player(this.queries.otherPlayer(frame.controllerId)).heroId
        )?.classId
        if (!opponentClass) return
        const pool = CARD_CATALOG.all.filter(
          (card) =>
            card.type === 'Spell' &&
            cardHasClass(card, opponentClass ?? '') &&
            card.collectible &&
            isGeneratableCard(card)
        )
        if (pool.length === 0) return
        const player = this.player(frame.controllerId)
        for (const card of [...player.hand]) {
          if (cardDefinition(card.cardId)?.type !== 'Spell') continue
          const replacement = pool[Math.floor(this.rng.next() * pool.length)]
          if (!replacement) continue
          this.updateCard(
            {
              instanceId: card.instanceId,
              kind: 'card',
              participantId: player.participantId,
              zone: 'hand',
              cardId: card.cardId
            },
            (current) => {
              current.cardId = replacement.id
              current.baseCost = replacement.cost
              current.currentCost = replacement.cost
              current.costAdjustments = []
              current.enchantments = []
            }
          )
        }
        this.recomputeContinuousEffects()
        this.emit(frame, name, path, { class: opponentClass })
        return
      }
      case 'record-spell-cast-on-source': {
        if (frame.source.kind !== 'minion' || !frame.event?.cardId) return
        if (cardDefinition(frame.event.cardId)?.type !== 'Spell') return
        this.updateMinion(frame.source, (minion) => {
          minion.rememberedSpellIds = [
            ...(minion.rememberedSpellIds ?? []),
            frame.event!.cardId!
          ]
        })
        return
      }
      case 'return-recorded-spells': {
        const source = this.currentMinion(frame.source)
        if (!source) return
        for (const cardId of source.rememberedSpellIds ?? [])
          this.addCardToHand(frame.controllerId, cardId, frame, path)
        return
      }
      case 'living-mana': {
        const player = this.player(frame.controllerId)
        const count = Math.min(
          Math.max(0, player.mana.maximum),
          Math.max(0, MAX_BOARD_SIZE - player.board.length)
        )
        player.mana.maximum = Math.max(0, player.mana.maximum - count)
        player.mana.available = Math.min(player.mana.available, player.mana.maximum)
        for (let index = 0; index < count; index += 1)
          this.createMinion(
            frame.controllerId,
            asCardId('journey_to_ungoro_living_mana_treant'),
            frame,
            `${path}.${index}`
          )
        this.emit(frame, name, path, { participantId: frame.controllerId, count })
        return
      }
      case 'replace-deck-with-copies': {
        const cardId = this.actionCardId(action)
        const definition = cardId ? cardDefinition(cardId) : undefined
        if (!cardId || !definition) return
        for (const participantId of this.targetPlayers(action, frame)) {
          const player = this.player(participantId)
          const count = player.deck.length
          player.deck = []
          this.applyCardZones(player, { ...player, deck: [] })
          const replacements: DraftCard[] = Array.from({ length: count }, () => ({
            instanceId: this.allocateId(`${participantId}:deck-replacement`),
            cardId,
            ownerId: participantId,
            controllerId: participantId,
            creationOrdinal: this.nextEntityOrdinal++,
            baseCost: definition.cost,
            currentCost: definition.cost,
            zone: 'deck',
            revealed: false
          }))
          this.applyCardZones(player, {
            ...player,
            deck: this.shuffle(replacements)
          })
          this.emit(frame, name, path, { participantId, count })
        }
        return
      }
      case 'go-dormant': {
        if (typeof action.turns === 'number' && action.turns > 0) {
          for (const target of this.actionTargets(action, frame)) {
            if (target.kind !== 'minion') continue
            const minion = this.currentMinion(target)
            if (!minion || minion.dormant || isPermanentBoardObject(minion)) continue
            this.updateMinion(target, (current) => {
              current.dormant = true
              current.dormantTurnsRemaining = action.turns as number
              current.dormantTurnsTotal = action.turns as number
            })
            this.emit(frame, name, path, {
              participantId: target.participantId,
              instanceId: target.instanceId,
              turns: action.turns
            })
          }
          return
        }
        if (frame.source.kind !== 'minion') return
        const player = this.player(frame.source.participantId)
        let minion = player.board.find(
          (entry) => entry.instanceId === frame.source.instanceId
        )
        if (minion?.dormant) return
        if (!minion) {
          const index = (player.graveyard ?? []).findIndex(
            (entry) => entry.minion.instanceId === frame.source.instanceId
          )
          const entry = player.graveyard?.[index]
          if (!entry || player.board.length >= MAX_BOARD_SIZE) return
          minion = clonePlain(entry.minion) as DraftMinion
          this.removeGraveyardAt(player, index)
          // Restore between the original neighbors, including other dormant
          // forms already restored by this death batch.
          const dead = this.deadSources.get(frame.source.instanceId)
          const order = dead?.boardOrder ?? []
          const originalIndex = order.indexOf(minion.instanceId)
          const next = order
            .slice(originalIndex + 1)
            .find((id) => player.board.some((entry) => entry.instanceId === id))
          const previous = order
            .slice(0, originalIndex)
            .findLast((id) => player.board.some((entry) => entry.instanceId === id))
          const position = next
            ? player.board.findIndex((entry) => entry.instanceId === next)
            : previous
              ? player.board.findIndex((entry) => entry.instanceId === previous) + 1
              : (dead?.position ?? player.board.length)
          this.insertBoardMinion(player, minion, position)
        }
        const ref = { ...frame.source, zone: 'board' as const }
        const cardId = asCardId(stringValue(action.cardId) ?? minion.cardId)
        this.transformMinion(ref, cardId, frame, path)
        minion.dormant = true
        minion.dormantProgress = 0
        minion.dormantProgressTurn = this.draft.turnNumber
        this.events.push({
          type: 'minion-went-dormant',
          participantId: player.participantId,
          minion: clonePlain(minion) as BoardMinion,
          position: player.board.findIndex(
            (entry) => entry.instanceId === minion.instanceId
          )
        })
        return
      }
      case 'revive-dormant': {
        if (frame.source.kind !== 'minion') return
        const minion = this.currentMinion(frame.source)
        if (!minion?.dormant || isPermanentBoardObject(minion)) return
        const progress =
          minion.dormantProgressTurn === this.draft.turnNumber
            ? (minion.dormantProgress ?? 0) + 1
            : 1
        const definition = cardDefinition(minion.cardId)
        if (progress < 4) {
          this.updateMinion(frame.source, (current) => {
            current.dormantProgress = progress
            current.dormantProgressTurn = this.draft.turnNumber
          })
          this.emit(frame, name, path, {
            current: progress,
            total: 4,
            turnNumber: this.draft.turnNumber
          })
          return
        }
        if (definition?.type !== 'Minion') return
        this.updateMinion(frame.source, (current) => {
          current.dormant = false
          current.dormantProgress = progress
          current.dormantProgressTurn = this.draft.turnNumber
          current.attack = definition.attack
          current.maxHealth = definition.health
          current.health = definition.health
          current.damageTaken = 0
          current.summonedOnTurn = this.draft.turnNumber
          current.lastAttackedOnTurn = null
        })
        this.emit(frame, name, path, {
          current: progress,
          total: 4,
          turnNumber: this.draft.turnNumber
        })
        return
      }
      case 'summon-weapon-kills': {
        const weapon = this.deadSources.get(frame.source.instanceId)?.weapon
        for (const cardId of weapon?.killedMinionCardIds ?? []) {
          if (this.player(frame.controllerId).board.length >= MAX_BOARD_SIZE) break
          this.createMinion(frame.controllerId, cardId, frame, path)
        }
        return
      }
      case 'destroy-mana-crystal':
      case 'gain-mana':
      case 'overload':
      case 'unlock-overload':
        return runManaAction(
          {
            action: name,
            amount: action.amount,
            player: stringValue(action.player) ?? undefined,
            duration: action.duration === 'this-turn' ? 'this-turn' : undefined,
            crystal:
              action.crystal === 'empty' || action.crystal === 'full'
                ? action.crystal
                : undefined
          },
          frame,
          path,
          this.manaContext
        )
      case 'summon':
      case 'summon-copy':
      case 'summon-for-each':
      case 'summon-random':
        return runSummonAction(name, action, frame, path, this.summonContext)
      case 'add-dream-cards': {
        const pool = asArray(action.pool).filter(
          (id): id is string => typeof id === 'string'
        )
        for (const cardId of this.shuffle(pool))
          this.addCardToHand(frame.controllerId, asCardId(cardId), frame, path)
        return
      }
      case 'summon-fresh-copy': {
        const source = this.currentMinion(frame.source)
        const cardId = source?.cardId ?? frame.source.cardId
        if (!cardId) return
        const count = Math.max(
          0,
          Math.floor(this.queries.evaluate(action.count ?? 1, frame))
        )
        // The granted Deathrattle is never inherited by its own copies.
        for (let i = 0; i < count; i += 1) {
          this.createMinion(
            frame.controllerId,
            cardId,
            frame,
            `${path}.${i}`,
            undefined,
            undefined,
            undefined,
            undefined,
            false,
            undefined,
            frame.source.instanceId,
            typeof action.dormantTurns === 'number' ? action.dormantTurns : undefined
          )
        }
        return
      }
      case 'domino-effect': {
        const target = this.actionTargets(action, frame)[0]
        if (!target || target.kind !== 'minion') return
        const board = this.player(target.participantId).board
        const index = board.findIndex(
          (minion) => minion.instanceId === target.instanceId
        )
        if (index < 0) return
        const direction =
          index === 0
            ? 1
            : index === board.length - 1
              ? -1
              : this.rng.next() < 0.5
                ? -1
                : 1
        // Capture the adjacent chain before damage/deathrattles can move bodies.
        const chain: EntityRef[] = []
        for (let i = index; i >= 0 && i < board.length; i += direction) {
          const minion = board[i]!
          if (minion.dormant || isPermanentBoardObject(minion)) break
          chain.push({
            instanceId: minion.instanceId,
            kind: 'minion',
            participantId: target.participantId,
            zone: 'board',
            cardId: minion.cardId
          })
        }
        for (let i = 0; i < chain.length; i += 1) {
          const ref = chain[i]!
          if (
            !this.player(ref.participantId).board.some(
              (minion) => minion.instanceId === ref.instanceId && !minion.dormant
            )
          )
            break
          this.runAction(
            {
              action: 'damage',
              target: { type: 'minion', selection: 'event-target' },
              amount: 2 + i,
              ...(typeof action.vfx === 'string' ? { vfx: action.vfx } : {})
            },
            {
              ...frame,
              event: {
                sequence: this.semanticSequence++,
                type: 'spell-targeted-minion',
                source: frame.source,
                target: ref,
                controllerId: frame.controllerId
              }
            },
            `${path}.${i}`
          )
          this.processDeaths(true)
        }
        return
      }
      case 'add-to-hand': {
        const players = this.targetPlayers(action, frame)
        const count =
          action.count === undefined
            ? 1
            : Math.max(0, Math.floor(this.queries.evaluate(action.count, frame)))
        for (const participantId of players) {
          const sources =
            action.source === undefined
              ? []
              : this.sourceEntitiesForParticipant(action, frame, participantId)
          const selectedSources =
            action.withoutReplacement === true ? this.shuffle([...sources]) : sources
          const additions =
            action.withoutReplacement === true
              ? Math.min(count, selectedSources.length)
              : count
          for (let index = 0; index < additions; index += 1) {
            const selected =
              selectedSources[index % Math.max(1, selectedSources.length)]
            const cardId = this.actionCardId(action) ?? selected?.cardId
            if (cardId)
              this.addCardToHand(
                participantId,
                cardId,
                frame,
                `${path}.${participantId}`
              )
          }
        }
        return
      }
      case 'joust': {
        const minionInDeck = (participantId: PlayerId): DraftCard | null => {
          const candidates = this.player(participantId).deck.filter(
            (card) => cardDefinition(card.cardId)?.type === 'Minion'
          )
          if (candidates.length === 0) return null
          return candidates[Math.floor(this.rng.next() * candidates.length)] ?? null
        }
        const opponentId = this.queries.otherPlayer(frame.controllerId)
        const own = minionInDeck(frame.controllerId)
        const opponent = minionInDeck(opponentId)
        const ownCost = own ? (cardDefinition(own.cardId)?.cost ?? 0) : null
        const opponentCost = opponent
          ? (cardDefinition(opponent.cardId)?.cost ?? 0)
          : null
        const won =
          ownCost !== null && (opponentCost === null || ownCost > opponentCost)
        this.emit(
          frame,
          name,
          path,
          {
            ownCardId: own?.cardId ?? null,
            opponentCardId: opponent?.cardId ?? null,
            ownCost,
            opponentCost,
            won
          },
          undefined,
          {
            id: `${this.resolutionId}:${path}:${this.events.length}`,
            cards: [
              ...(own
                ? [this.publicRevealCard(own, frame.controllerId, 'deck', ownCost!)]
                : []),
              ...(opponent
                ? [this.publicRevealCard(opponent, opponentId, 'deck', opponentCost!)]
                : [])
            ],
            comparison: {
              winnerId: won
                ? frame.controllerId
                : opponentCost !== null && (ownCost === null || opponentCost > ownCost)
                  ? opponentId
                  : null
            }
          }
        )
        if (won && action.drawWonCard === true && own)
          this.drawOne(frame.controllerId, frame, `${path}.won-card`, {
            instanceId: own.instanceId,
            kind: 'card',
            participantId: frame.controllerId,
            zone: 'deck',
            cardId: own.cardId
          })
        if (won && action.returnSourceFromGraveyard === true && frame.source.cardId) {
          const owner = this.player(frame.controllerId)
          const index = (owner.graveyard ?? []).findIndex(
            (entry) => entry.minion.instanceId === frame.source.instanceId
          )
          if (index >= 0) {
            const returned = this.removeGraveyardAt(owner, index)
            this.addCardToHand(
              frame.controllerId,
              frame.source.cardId,
              frame,
              `${path}.return-source`,
              undefined,
              true,
              returned?.minion.baseStatsOverride
            )
          }
        }
        if (won && Array.isArray(action.winActions))
          this.runActions(action.winActions, frame, `${path}.winActions`)
        if (!won && Array.isArray(action.loseActions))
          this.runActions(action.loseActions, frame, `${path}.loseActions`)
        return
      }
      case 'combine-choose-one':
        // Fandral's aura is queried when a Choose One card is played. The
        // action itself only declares that continuous capability.
        return
      case 'spend-all-mana':
        this.spendAllMana(action, frame, path)
        return
      case 'buff-cthun':
        this.buffCthun(action, frame, path)
        return
      case 'copy-stats':
        this.copyStats(action, frame, path)
        return
      case 'summon-jade-golem':
        this.summonJade(action, frame, path)
        return
      case 'refresh-mana':
        this.refreshMana(action, frame, path)
        return
      case 'refresh-hero-power':
        this.refreshHeroPower(action, frame, path)
        return
      case 'set-hero-power-cost':
        this.setHeroPowerCost(action, frame, path)
        return
      case 'shuffle-dead-cthun':
        this.shuffleDeadCthun(action, frame, path)
        return
      case 'cast-random-spells':
        this.castRandomSpells(action, frame, path)
        return
      case 'cast-discovered-spell': {
        const selected = frame.stored.get('discoveredCard')?.[0]
        const card = selected?.kind === 'card' ? this.currentCard(selected) : null
        const definition = card ? cardDefinition(card.cardId) : undefined
        if (!selected || !card || definition?.type !== 'Spell') return
        if (definition.keywords.includes('secret')) {
          this.runAction(
            {
              action: 'put-into-play',
              source: {
                type: 'spell',
                zone: 'hand',
                selection: 'stored',
                reference: 'discoveredCard'
              }
            },
            frame,
            `${path}.secret`
          )
          return
        }
        const removed = this.removeCard(selected)
        if (removed)
          this.addToDiscardedCards(this.player(selected.participantId), removed)
        this.castRandomSpells(
          { count: 1, pool: [card.cardId], includeUncollectible: true },
          frame,
          path
        )
        return
      }
      case 'choose-effect': {
        const authored = asArray(action.options).filter(isRecord)
        const pending: Omit<PendingCardChoice, 'queued'> = {
          participantId: frame.controllerId,
          sourceCardInstanceId: frame.source.instanceId,
          sourceCardId: frame.sourceCardId!,
          options: authored.map((option, choice) => ({
            choice,
            label:
              cardDefinition(option.presentationCardId as CardId)?.name ??
              String(choice + 1),
            presentationCardId: option.presentationCardId as CardId
          })),
          resolution: {
            type: 'effect-actions',
            ...(frame.battlecryRepetition &&
            frame.battlecryRepetition.repetition > 0 &&
            frame.source.kind === 'minion'
              ? {
                  battlecry: {
                    type: 'battlecry-repetition-started',
                    participantId: frame.controllerId,
                    minion: clonePlain(
                      this.currentMinion(frame.source)!
                    ) as BoardMinion,
                    ...frame.battlecryRepetition
                  }
                }
              : {}),
            source: { ...frame.source },
            actions: authored.map((option) => asArray(option.actions).filter(isRecord)),
            actionPath: path
          }
        }
        if (this.automaticChoiceDepth > 0) {
          const option = authored[Math.floor(this.rng.next() * authored.length)]!
          const actions = asArray(option.actions).filter(isRecord)
          const targets = this.effectChoiceSelectors(actions).flatMap((selector) => {
            const candidates = this.legalInputCandidates(selector, frame)
            return candidates.length
              ? [candidates[Math.floor(this.rng.next() * candidates.length)]!]
              : []
          })
          if (targets.length === this.effectChoiceSelectors(actions).length)
            this.runActions(
              actions,
              this.frameFor(frame.source, frame.event, targets),
              path + '.automatic'
            )
        } else if (this.draft.pendingCardChoice) {
          this.draft.pendingCardChoice.queued = [
            ...(this.draft.pendingCardChoice.queued ?? []),
            pending as Mutable<Omit<PendingCardChoice, 'queued'>>
          ]
        } else {
          this.draft.pendingCardChoice = pending as DraftState['pendingCardChoice']
          this.announcePendingCardChoice()
        }
        return
      }
      case 'create-kazakus-potion':
        this.createKazakusPotion(action, frame, path)
        return
      case 'change-cost': {
        if (
          action.deferUntil === 'next-matching-card-played' ||
          action.deferUntil === 'matching-cards-until-expiry'
        ) {
          const target = isRecord(action.target) ? action.target : null
          const filter = target && isRecord(target.filter) ? target.filter : {}
          const participantId =
            this.queries.relativeController(target?.controller, frame) ??
            frame.controllerId
          const amount = this.queries.evaluate(action.amount, frame)
          const duration = stringValue(action.duration)
          const player = this.player(participantId)
          player.pendingCostModifiers = [
            ...(player.pendingCostModifiers ?? []),
            {
              id: this.allocateId(`${frame.source.instanceId}:pending-cost`),
              sourceInstanceId: frame.source.instanceId,
              amount,
              filter,
              ...(isRecord(action.amount) && action.amount.operation === 'set'
                ? { operation: 'set' as const }
                : {}),
              ...(duration ? { duration } : {}),
              ...(duration === 'next-turn'
                ? {
                    startsOnTurn: this.draft.turnNumber + 1,
                    startsOnPlayerTurn: participantId,
                    expiresOnTurn: this.draft.turnNumber + 1
                  }
                : {}),
              ...(duration === 'this-turn'
                ? { expiresOnTurn: this.draft.turnNumber }
                : {}),
              ...(action.deferUntil === 'next-matching-card-played'
                ? { consumeOnMatch: true }
                : {})
            }
          ]
          this.emit(frame, name, path, {
            participantId,
            amount,
            deferUntil: action.deferUntil
          })
          return
        }
        const targets = this.actionTargets(action, frame)
        const minimum = typeof action.minimum === 'number' ? action.minimum : 0
        for (const target of targets) {
          const evaluated = this.queries.withTarget(frame, target, () =>
            this.queries.evaluate(action.amount, frame)
          )
          const amount =
            isRecord(action.amount) && action.amount.operation === 'set'
              ? evaluated - this.readCost(target)
              : Math.max(minimum - this.readCost(target), evaluated)
          this.changeCost(target, amount, action, frame, path)
          frame.lastActionTarget = target
        }
        return
      }
      case 'copy': {
        const targets = this.actionTargets(action, frame)
        const destination = action.destination
        if (destination === 'cast-on-source' || destination === 'cast-on-target') {
          const castTarget =
            destination === 'cast-on-source'
              ? frame.source
              : this.queries.select(action.castTarget, frame)[0]
          if (!castTarget) return
          for (const target of targets) {
            if (target.kind !== 'card' || !target.cardId) continue
            const definition = cardDefinition(target.cardId)
            if (!definition || definition.type !== 'Spell') continue
            const copiedSource: EntityRef = {
              ...target,
              participantId: frame.controllerId,
              zone: 'revealed'
            }
            const targetEvent = this.emitSemantic({
              type: 'spell-targeted-minion',
              source: copiedSource,
              target: castTarget,
              controllerId: frame.controllerId,
              targetControllerId: castTarget.participantId,
              cardId: target.cardId,
              cardInstanceId: target.instanceId,
              kind: 'play',
              spellCopy: true
            })
            const copiedTarget = targetEvent.redirectTarget ?? castTarget
            const castEvent = this.emitSemantic({
              type: 'spell-cast',
              source: copiedSource,
              target: copiedTarget,
              controllerId: frame.controllerId,
              targetControllerId: copiedTarget.participantId,
              cardId: target.cardId,
              cardInstanceId: target.instanceId,
              card: frame.event?.card,
              kind: 'cast',
              spellTargets: [copiedTarget],
              spellCopy: true
            })
            if (!castEvent.cancelled) {
              this.runCardBlocks(
                definition,
                'cast',
                this.frameFor(copiedSource, null, [copiedTarget]),
                `${path}.cast-copy`
              )
              this.processDeaths(true)
              this.emitSemantic({ ...castEvent, type: 'spell-resolved' })
            }
          }
          return
        }
        const count =
          action.count === undefined
            ? 1
            : Math.max(0, Math.floor(this.queries.evaluate(action.count, frame)))
        if (destination === 'deck') {
          const destinationPlayer = this.player(frame.controllerId)
          let generated = false
          const additions: DeckAddition['cards'][number][] = []
          for (const target of targets) {
            if (!target.cardId) continue
            const definition = cardDefinition(target.cardId)
            if (!definition) continue
            const copies: OpeningCard[] = []
            const boardSource =
              target.kind === 'minion' &&
              this.player(target.participantId).board.some(
                (minion) => minion.instanceId === target.instanceId
              )
            for (let index = 0; index < count; index += 1) {
              const card: DraftCard = {
                instanceId: this.allocateId(`${frame.controllerId}:generated-deck`),
                cardId: target.cardId,
                ownerId: frame.controllerId,
                controllerId: frame.controllerId,
                creationOrdinal: this.nextEntityOrdinal++,
                baseCost: definition.cost,
                currentCost: definition.cost,
                zone: 'deck',
                revealed: false
              }
              const updated = insertCardIntoPlayer(
                destinationPlayer as unknown as OpeningPlayerState,
                card,
                'deck'
              ) as DraftPlayer
              this.applyCardZones(destinationPlayer, updated)
              copies.push(card)
              if (!boardSource) {
                const sourceCard = this.currentCard(target)
                additions.push({
                  card,
                  visibleTo:
                    target.kind === 'card' && sourceCard?.zone === 'hand'
                      ? [target.participantId, ...(sourceCard.knownTo ?? [])]
                      : []
                })
              }
              this.emit(
                frame,
                name,
                `${path}.deck.${index}`,
                {
                  participantId: frame.controllerId,
                  cardId: card.cardId,
                  instanceId: card.instanceId,
                  ...(!boardSource
                    ? { copySourceZone: this.currentCard(target)?.zone }
                    : {})
                },
                boardSource && index === count - 1
                  ? {
                      sourceInstanceId: target.instanceId,
                      participantId: frame.controllerId,
                      destination: 'deck',
                      copy: true,
                      cards: copies
                    }
                  : undefined
              )
              generated = true
            }
          }
          if (generated) {
            this.applyCardZones(destinationPlayer, {
              ...destinationPlayer,
              deck: this.shuffle(destinationPlayer.deck)
            })
            this.recordShuffleIntoDeck(frame.controllerId, frame.controllerId)
            this.annotateDeckAddition(frame, path, frame.controllerId, additions)
          }
          return
        }
        for (const target of targets) {
          for (let index = 0; index < count; index += 1) {
            if (target.kind === 'minion' && isRecord(destination)) {
              const destinationTarget = this.queries.select(destination, frame)[0]
              if (destinationTarget?.kind === 'minion') {
                this.transformMinionIntoCopy(destinationTarget, target, frame, path)
                const stats = isRecord(action.stats) ? action.stats : null
                const copied = this.currentMinion(destinationTarget)
                if (copied && stats) {
                  if (typeof stats.attack === 'number') {
                    copied.attack = stats.attack
                    copied.baseAttack = stats.attack
                  }
                  if (typeof stats.health === 'number') {
                    copied.maxHealth = stats.health
                    copied.health = stats.health
                    copied.baseHealth = stats.health
                    copied.damageTaken = 0
                  }
                  this.recomputeContinuousEffects()
                }
              }
            } else if (target.cardId) {
              let destinationPlayer = frame.controllerId
              if (isRecord(destination)) {
                const destinationTargets = this.queries.select(destination, frame)
                destinationPlayer =
                  destinationTargets[0]?.participantId ??
                  (destination.selection === 'other-player-hand'
                    ? this.queries.otherPlayer(frame.controllerId)
                    : (this.queries.relativeController(destination.controller, frame) ??
                      frame.controllerId))
              }
              const stats =
                isRecord(action.stats) &&
                typeof action.stats.attack === 'number' &&
                typeof action.stats.health === 'number'
                  ? { attack: action.stats.attack, health: action.stats.health }
                  : undefined
              const added = this.addCardToHand(
                destinationPlayer,
                target.cardId,
                frame,
                path,
                undefined,
                true,
                stats
              )
              if (added && typeof action.cost === 'number') {
                this.changeCost(
                  added,
                  action.cost - this.readCost(added),
                  { duration: 'permanent' },
                  frame,
                  path + '.cost'
                )
                const copied = this.currentCard(added)
                const presentation = this.events.findLast(
                  (event) =>
                    event.type === 'card-generated' &&
                    event.card.instanceId === added.instanceId
                )
                if (copied && presentation?.type === 'card-generated')
                  Object.assign(presentation, { card: clonePlain(copied) })
              }
            }
          }
        }
        return
      }
      case 'counter-event':
        if (frame.event) frame.event.cancelled = true
        this.emit(frame, name, path, { eventType: frame.event?.type ?? null })
        return
      case 'damage-group': {
        const entries: {
          action: Record<string, unknown>
          path: string
          targets: EntityRef[]
        }[] = []
        const packets = asArray(action.actions).flatMap((value, index) => {
          const damage = asRecord(value)
          const targets = this.damageTargets(damage, frame)
          const hitPath = path + '.actions[' + index + '].hit0'
          entries.push({ action: damage, path: hitPath, targets })
          return targets.map((target) =>
            this.prepareDamage(damage, target, frame, hitPath)
          )
        })
        this.withActionVfx(frame, entries, () =>
          this.runDamageStep(() => {
            for (const apply of packets) apply()
          })
        )
        return
      }
      case 'damage': {
        const baseHits =
          action.hits === undefined
            ? 1
            : Math.max(0, Math.floor(this.queries.evaluate(action.hits, frame)))
        const randomTarget =
          isRecord(action.target) && action.target.selection === 'random'
        const targets = randomTarget ? [] : this.damageTargets(action, frame)
        const randomSplitSpell =
          this.sourceIsSpell(frame) && randomTarget && action.amount === 1
        const hits = randomSplitSpell
          ? Math.max(
              1,
              Math.floor(
                scaleSpellDamage(
                  baseHits,
                  this.spellDamageBonus(frame.controllerId),
                  this.effectMultiplier(frame.controllerId, 'spellDamageMultiplier')
                )
              )
            )
          : baseHits
        const tracksMortallyWoundedRandomTargets = randomTarget
        const previousRandomDamageExcluded = frame.randomDamageExcluded
        if (tracksMortallyWoundedRandomTargets) frame.randomDamageExcluded = new Set()
        try {
          for (let hit = 0; hit < hits; hit += 1) {
            const selectedTargets = randomTarget
              ? this.damageTargets(action, frame)
              : targets
            const hitPath = path + '.hit' + hit
            if (action.damageResolution === 'per-target') {
              for (const target of selectedTargets) {
                const apply = this.prepareDamage(
                  action,
                  target,
                  frame,
                  hitPath,
                  randomSplitSpell
                )
                this.withActionVfx(
                  frame,
                  [{ action, path: hitPath, targets: [target] }],
                  () => this.runDamageStep(apply)
                )
              }
            } else {
              const packets = selectedTargets.map((target) =>
                this.prepareDamage(action, target, frame, hitPath, randomSplitSpell)
              )
              this.withActionVfx(
                frame,
                [{ action, path: hitPath, targets: selectedTargets }],
                () =>
                  this.runDamageStep(() => {
                    for (const apply of packets) apply()
                  })
              )
            }
            for (const target of selectedTargets) {
              const minion =
                target.kind === 'minion' ? this.currentMinion(target) : null
              if (tracksMortallyWoundedRandomTargets && minion && minion.health <= 0)
                frame.randomDamageExcluded.add(entityKey(target))
              frame.lastActionTarget = target
            }
          }
        } finally {
          if (tracksMortallyWoundedRandomTargets)
            frame.randomDamageExcluded = previousRandomDamageExcluded
        }
        return
      }
      case 'destroy': {
        const targets = this.actionTargets(action, frame)
        this.withActionVfx(frame, [{ action, path, targets }], () => {
          for (const target of targets) {
            if (action.storeCardId === true && frame.source.kind === 'minion') {
              const victim = this.currentMinion(target)
              if (victim) {
                const storedControllerId = victim.controllerId ?? target.participantId
                this.updateMinion(frame.source, (sourceMinion) => {
                  sourceMinion.enchantments = (sourceMinion.enchantments ?? []).filter(
                    (enchantment) => enchantment.storedCardId === undefined
                  )
                })
                this.addEnchantment(frame.source, {
                  id: this.allocateId(`${frame.source.instanceId}:stored-card`),
                  sourceInstanceId: frame.source.instanceId,
                  sourceCardId: frame.sourceCardId,
                  costDelta: 0,
                  storedCardId: victim.cardId,
                  storedControllerId
                })
              }
            }
            if (
              action.storeStats === true &&
              !frame.storedValues.has('destroyed-target.attack')
            ) {
              const victim = this.currentMinion(target)
              if (victim) {
                frame.storedValues.set('destroyed-target.attack', victim.attack)
                frame.storedValues.set('destroyed-target.health', victim.health)
              }
            }
            this.queries.withTarget(frame, target, () =>
              this.directDestroy(target, frame, path)
            )
            frame.lastActionTarget = target
          }
        })
        return
      }
      case 'destroy-all-but-highest-attack': {
        // Coverage is known now; preserve survivor selection/destruction order.
        // withActionVfx records the actual victims after the action resolves.
        const targets: EntityRef[] = this.draft.players.flatMap((player) =>
          player.board
            .filter((minion) => !minion.dormant && !isPermanentBoardObject(minion))
            .map((minion) => ({
              instanceId: minion.instanceId,
              kind: 'minion' as const,
              participantId: player.participantId,
              zone: 'board' as const,
              cardId: minion.cardId
            }))
        )
        this.withActionVfx(frame, [{ action, path, targets }], () => {
          for (const player of this.draft.players) {
            const minions = player.board.filter(
              (minion) => !minion.dormant && !isPermanentBoardObject(minion)
            )
            if (minions.length === 0) continue
            const highest = Math.max(
              ...minions.map((minion) => minion.attack),
              Number.NEGATIVE_INFINITY
            )
            const contenders = minions.filter((minion) => minion.attack === highest)
            const survivor =
              contenders[Math.floor(this.rng.next() * contenders.length)] ?? null
            for (const minion of minions) {
              if (minion.instanceId === survivor?.instanceId) continue
              this.directDestroy(
                {
                  instanceId: minion.instanceId,
                  kind: 'minion',
                  participantId: player.participantId,
                  zone: 'board',
                  cardId: minion.cardId
                },
                frame,
                path
              )
            }
          }
        })
        return
      }
      case 'destroy-and-gain-stats': {
        const targets = this.actionTargets(action, frame)
        const destination = isRecord(action.destination)
          ? this.queries.select(action.destination, frame)
          : [frame.source]
        this.withActionVfx(frame, [{ action, path, targets }], () => {
          for (const target of targets) {
            const attack = this.readAttack(target)
            const health = this.readMaximumHealth(target)
            this.directDestroy(target, frame, path)
            for (const targetDestination of destination) {
              this.modifyEntity(
                targetDestination,
                { action: 'modify', attack, health },
                frame,
                path + '.destination'
              )
            }
          }
        })
        return
      }
      case 'destroy-secrets':
        for (const participantId of this.targetPlayers(action, frame)) {
          const player = this.player(participantId)
          const count = (player.secrets ?? []).length
          this.replaceSecrets(player, [])
          this.emit(frame, name, path, { participantId, count })
        }
        return
      case 'discard': {
        const targets =
          action.target !== undefined
            ? this.actionTargets(action, frame)
            : this.sourceEntities(action, frame)
        for (const target of targets) {
          const fromZone = target.zone
          const participantId = target.participantId
          const card = this.removeCard(target)
          if (card) {
            this.addToDiscardedCards(this.player(target.participantId), card)
            if (fromZone === 'deck')
              this.events.push({
                type: 'card-burned',
                origin: 'deck-destruction',
                participantId,
                card: clonePlain({ ...card, zone: 'discarded' }) as OpeningCard
              })
            const discarded: EntityRef = {
              instanceId: card.instanceId,
              kind: 'card',
              participantId: target.participantId,
              zone: 'discarded',
              cardId: card.cardId
            }
            this.emit(frame, name, path, {
              target: card.instanceId,
              cardId: card.cardId,
              fromZone,
              participantId
            })
            this.emitSemantic({
              type: 'card-discarded',
              source: frame.source,
              target: discarded,
              controllerId: target.participantId,
              targetControllerId: target.participantId,
              cardId: card.cardId,
              cardInstanceId: card.instanceId,
              kind: 'discard'
            })
          }
        }
        return
      }
      case 'discover': {
        const count = Math.max(
          0,
          Math.floor(this.queries.evaluate(action.count, frame))
        )
        for (const participantId of this.targetPlayers(action, frame)) {
          const fromDeck =
            action.source === 'deck' ||
            action.source === 'deck-top' ||
            (isRecord(action.source) && action.source.zone === 'deck')
          const fromOpponentDeck = action.source === 'opponent-deck'
          const fromDeckCopy = fromDeck && action.copy === true
          const fromDeadMinions = action.source === 'friendly-minions-died-this-game'
          let candidates: DraftCard[] = []
          if (fromDeck && action.drawChosen === true) {
            // A tutor offers actual deck instances without removing the unchosen
            // cards or changing their order. Selection goes through drawOne.
            const deckCandidates = this.player(participantId).deck.filter((card) =>
              this.queries.matchesFilter(
                {
                  instanceId: card.instanceId,
                  kind: 'card',
                  participantId,
                  zone: 'deck',
                  cardId: card.cardId
                },
                action.filter,
                frame
              )
            )
            const offeredCardIds = new Set<string>()
            candidates = this.shuffle([...deckCandidates])
              .filter((card) => {
                // Discover offers distinct card names, while extra deck copies
                // still weight which physical instance is encountered first.
                if (offeredCardIds.has(card.cardId)) return false
                offeredCardIds.add(card.cardId)
                return true
              })
              .slice(0, count)
              .map((card) => ({ ...clonePlain(card), revealed: true }))
          } else if (fromDeckCopy) {
            const player = this.player(participantId)
            const deckCandidates = player.deck.filter((card) =>
              this.queries.matchesFilter(
                {
                  instanceId: card.instanceId,
                  kind: 'card',
                  participantId,
                  zone: 'deck',
                  cardId: card.cardId
                },
                action.filter,
                { ...frame, controllerId: participantId }
              )
            )
            for (const card of this.shuffle(deckCandidates).slice(0, count)) {
              const generated: DraftCard = {
                ...clonePlain(card),
                instanceId: this.allocateId(`${participantId}:discover-copy`),
                startedInDeck: false,
                ownerId: participantId,
                controllerId: participantId,
                creationOrdinal: this.nextEntityOrdinal++,
                zone: 'revealed',
                revealed: true,
                knownTo: [participantId]
              }
              const updated = insertCardIntoPlayer(
                player as unknown as OpeningPlayerState,
                generated,
                'revealed'
              ) as DraftPlayer
              this.applyCardZones(player, updated)
              candidates.push(clonePlain(generated) as DraftCard)
            }
          } else if (fromDeck) {
            candidates = this.revealDeckTop(
              participantId,
              count,
              frame,
              `${path}.reveal`
            )
              .map((ref) => this.currentCard(ref))
              .filter((card): card is DraftCard => card !== null)
              .map((card) => clonePlain(card) as DraftCard)
          } else if (fromOpponentDeck) {
            const opponent = this.queries.otherPlayer(participantId)
            const opponentDeck = this.player(opponent).deck.filter((card) =>
              this.queries.matchesFilter(
                {
                  instanceId: card.instanceId,
                  kind: 'card',
                  participantId: opponent,
                  zone: 'deck',
                  cardId: card.cardId
                },
                action.filter,
                { ...frame, controllerId: participantId }
              )
            )
            for (const card of this.shuffle([...opponentDeck]).slice(0, count)) {
              const definition = cardDefinition(card.cardId)
              if (!definition) continue
              const generated: DraftCard = {
                ...clonePlain(card),
                instanceId: this.allocateId(`${participantId}:discover`),
                startedInDeck: false,
                ownerId: participantId,
                controllerId: participantId,
                creationOrdinal: this.nextEntityOrdinal++,
                zone: 'revealed',
                revealed: true,
                knownTo: [participantId]
              }
              const updated = insertCardIntoPlayer(
                this.player(participantId) as unknown as OpeningPlayerState,
                generated,
                'revealed'
              ) as DraftPlayer
              this.applyCardZones(this.player(participantId), updated)
              candidates.push(clonePlain(generated) as DraftCard)
            }
          } else if (fromDeadMinions) {
            const deadByCardId = new Map<string, GraveyardMinion>()
            for (const owner of this.draft.players) {
              for (const entry of owner.graveyard ?? []) {
                if (entry.controllerId !== participantId) continue
                if (cardDefinition(entry.minion.cardId)?.type !== 'Minion') continue
                const candidate: EntityRef = {
                  instanceId: entry.minion.instanceId,
                  kind: 'minion',
                  participantId: owner.participantId,
                  zone: 'graveyard',
                  cardId: entry.minion.cardId
                }
                if (!this.queries.matchesFilter(candidate, action.filter, frame))
                  continue
                if (!deadByCardId.has(entry.minion.cardId))
                  deadByCardId.set(entry.minion.cardId, entry)
              }
            }
            const selectedDead = this.shuffle([...deadByCardId.values()]).slice(
              0,
              count
            )
            const player = this.player(participantId)
            for (const entry of selectedDead) {
              const definition = cardDefinition(entry.minion.cardId)
              if (!definition) continue
              const generated: DraftCard = {
                instanceId: this.allocateId(`${participantId}:dead-discover`),
                cardId: entry.minion.cardId,
                ownerId: participantId,
                controllerId: participantId,
                creationOrdinal: this.nextEntityOrdinal++,
                baseCost: definition.cost,
                currentCost: definition.cost,
                zone: 'revealed',
                revealed: true,
                knownTo: [participantId]
              }
              this.applyCardZones(
                player,
                insertCardIntoPlayer(
                  player as unknown as OpeningPlayerState,
                  generated,
                  'revealed'
                ) as DraftPlayer
              )
              candidates.push(clonePlain(generated) as DraftCard)
            }
          } else {
            const player = this.player(participantId)
            const discoverFrame = { ...frame, controllerId: participantId }
            const selfClass = HERO_CATALOG.get(player.heroId)?.classId
            const authoredPool = Array.isArray(action.pool)
              ? action.pool
                  .filter((entry): entry is string => typeof entry === 'string')
                  .map((cardId) => CARD_CATALOG.get(cardId))
                  .filter((definition): definition is CardDefinition =>
                    Boolean(definition)
                  )
              : CARD_CATALOG.all.filter((definition) => definition.collectible)
            const pool = authoredPool.filter((definition) => {
              if (!isGeneratableCard(definition)) return false
              const candidate: EntityRef = {
                instanceId: `${participantId}:discover-pool:${definition.id}`,
                kind: 'card',
                participantId,
                zone: 'revealed',
                cardId: definition.id
              }
              return this.queries.matchesFilter(candidate, action.filter, discoverFrame)
            })
            const weighted =
              action.oneOptionPerClass === true
                ? [
                    ...[...new Set(pool.map((definition) => definition.cardClass))]
                      .map((cardClass) => {
                        const classPool = pool.filter(
                          (definition) => definition.cardClass === cardClass
                        )
                        return classPool[Math.floor(this.rng.next() * classPool.length)]
                      })
                      .filter(
                        (definition): definition is CardDefinition =>
                          definition !== undefined
                      )
                  ]
                : [...pool]
            const selected: CardDefinition[] = []
            const classBonus = Math.max(
              1,
              Math.floor(typeof action.classBonus === 'number' ? action.classBonus : 1)
            )
            while (selected.length < count && weighted.length > 0) {
              const totalWeight = weighted.reduce(
                (sum, definition) =>
                  sum + (cardHasClass(definition, selfClass ?? '') ? classBonus : 1),
                0
              )
              let roll = this.rng.next() * totalWeight
              let selectedIndex = 0
              for (let index = 0; index < weighted.length; index += 1) {
                const definition = weighted[index]!
                roll -= cardHasClass(definition, selfClass ?? '') ? classBonus : 1
                if (roll < 0) {
                  selectedIndex = index
                  break
                }
              }
              selected.push(...weighted.splice(selectedIndex, 1))
            }
            for (const definition of selected) {
              const generated: DraftCard = {
                instanceId: this.allocateId(`${participantId}:discover`),
                cardId: definition.id,
                ownerId: participantId,
                controllerId: participantId,
                creationOrdinal: this.nextEntityOrdinal++,
                baseCost: definition.cost,
                currentCost: definition.cost,
                zone: 'revealed',
                revealed: true,
                knownTo: [participantId]
              }
              const updated = insertCardIntoPlayer(
                player as unknown as OpeningPlayerState,
                generated,
                'revealed'
              ) as DraftPlayer
              this.applyCardZones(player, updated)
              candidates.push(clonePlain(generated) as DraftCard)
            }
          }
          if (candidates.length === 0) continue
          const pending = {
            participantId,
            sourceCardInstanceId: frame.source.instanceId,
            ...(frame.source.cardId ? { publicSourceCardId: frame.source.cardId } : {}),
            fromHeroPower: frame.source.kind === 'hero-power',
            ...(typeof action.setChosenCost === 'number'
              ? { setChosenCost: action.setChosenCost }
              : {}),
            candidates,
            ...(action.drawChosen === true
              ? { drawChosen: true, temporary: action.temporary === true }
              : {}),
            ...(action.destination === 'board'
              ? { destination: 'board' as const }
              : {}),
            origin: fromDeckCopy
              ? ('deck-copy' as const)
              : fromDeadMinions
                ? ('dead-minions' as const)
                : fromDeck
                  ? ('deck' as const)
                  : fromOpponentDeck
                    ? ('opponent-deck' as const)
                    : ('generated' as const)
          }
          if (this.automaticChoiceDepth > 0) {
            const selected =
              candidates[Math.floor(this.rng.next() * candidates.length)]!
            const selectedRef = this.selectDiscoverCandidate(pending, {
              participantId,
              cardInstanceId: selected.instanceId
            })
            if (typeof action.storeAs === 'string' && selectedRef)
              frame.stored.set(action.storeAs, [selectedRef])
            this.emit(frame, name, path, {
              participantId,
              cardIds: [selected.cardId],
              instanceIds: [selected.instanceId]
            })
            continue
          }
          const queued = Boolean(this.draft.pendingDiscover)
          if (this.draft.pendingDiscover) {
            this.draft.pendingDiscover.queued = [
              ...(this.draft.pendingDiscover.queued ?? []),
              pending
            ]
          } else this.draft.pendingDiscover = pending
          if (!queued)
            this.events.push({
              type: 'discover-started',
              participantId,
              sourceCardInstanceId: frame.source.instanceId,
              candidates: clonePlain(candidates) as unknown as OpeningCard[]
            })
          this.emit(frame, name, path, {
            participantId,
            cardIds: candidates.map((card) => card.cardId),
            instanceIds: candidates.map((card) => card.instanceId)
          })
        }
        return
      }
      case 'discover-opponent-deck-guess': {
        const opponent = this.player(this.queries.otherPlayer(frame.controllerId))
        const originalDeckCardIds =
          opponent.originalDeckCardIds ?? opponent.deck.map((card) => card.cardId)
        const originalCards = originalDeckCardIds
          .map((cardId) => cardDefinition(cardId))
          .filter(
            (definition): definition is CardDefinition =>
              definition !== undefined && isGeneratableCard(definition)
          )
        const correct =
          originalCards[Math.floor(this.rng.next() * originalCards.length)]
        if (!correct) return
        const opponentClass = HERO_CATALOG.get(opponent.heroId)?.classId
        if (!opponentClass) return
        const originalIds = new Set(originalDeckCardIds)
        const wrongPool = CARD_CATALOG.all.filter(
          (definition) =>
            cardHasClass(definition, opponentClass ?? '') &&
            definition.collectible &&
            isGeneratableCard(definition) &&
            !originalIds.has(definition.id)
        )
        const selectedWrong: CardDefinition[] = []
        while (selectedWrong.length < 2 && wrongPool.length > 0) {
          const index = Math.floor(this.rng.next() * wrongPool.length)
          const [wrong] = wrongPool.splice(index, 1)
          if (wrong) selectedWrong.push(wrong)
        }
        if (selectedWrong.length < 2) return
        const participantId = frame.controllerId
        const player = this.player(participantId)
        const candidates = this.shuffle([correct, ...selectedWrong]).map(
          (definition): DraftCard => ({
            instanceId: this.allocateId(`${participantId}:glimmerroot`),
            cardId: definition.id,
            ownerId: participantId,
            controllerId: participantId,
            creationOrdinal: this.nextEntityOrdinal++,
            baseCost: definition.cost,
            currentCost: definition.cost,
            zone: 'revealed',
            revealed: true,
            knownTo: [participantId]
          })
        )
        for (const candidate of candidates) {
          this.applyCardZones(
            player,
            insertCardIntoPlayer(
              player as unknown as OpeningPlayerState,
              candidate,
              'revealed'
            ) as DraftPlayer
          )
        }
        const pending: Mutable<PendingDiscoverChoice> = {
          participantId,
          sourceCardInstanceId: frame.source.instanceId,
          candidates,
          origin: 'opponent-deck-guess',
          correctCandidateInstanceId: candidates.find(
            (candidate) => candidate.cardId === correct.id
          )!.instanceId
        }
        if (this.automaticChoiceDepth > 0) {
          const selected = candidates.find(
            (candidate) => candidate.instanceId === pending.correctCandidateInstanceId
          )!
          this.selectDiscoverCandidate(pending, {
            participantId,
            cardInstanceId: selected.instanceId
          })
          this.emit(frame, name, path, {
            participantId,
            cardIds: [selected.cardId],
            instanceIds: [selected.instanceId],
            guessedCorrectly: true
          })
          return
        }
        const queued = Boolean(this.draft.pendingDiscover)
        if (this.draft.pendingDiscover) {
          this.draft.pendingDiscover.queued = [
            ...(this.draft.pendingDiscover.queued ?? []),
            pending
          ]
        } else this.draft.pendingDiscover = pending as DraftState['pendingDiscover']
        if (!queued)
          this.events.push({
            type: 'discover-started',
            participantId,
            sourceCardInstanceId: frame.source.instanceId,
            candidates: clonePlain(candidates) as unknown as OpeningCard[]
          })
        this.emit(frame, name, path, {
          participantId,
          cardIds: candidates.map((candidate) => candidate.cardId),
          instanceIds: candidates.map((candidate) => candidate.instanceId)
        })
        return
      }
      case 'sort-deck': {
        const direction = action.order === 'ascending' ? 1 : -1
        for (const participantId of this.targetPlayers(action, frame)) {
          const player = this.player(participantId)
          player.deck.sort(
            (left, right) =>
              direction *
              ((left.currentCost ??
                left.baseCost ??
                cardDefinition(left.cardId)?.cost ??
                0) -
                (right.currentCost ??
                  right.baseCost ??
                  cardDefinition(right.cardId)?.cost ??
                  0))
          )
          this.emit(frame, name, path, { participantId, order: action.order })
        }
        return
      }
      case 'draw': {
        if (typeof action.chance === 'number' && this.rng.next() >= action.chance)
          return
        const count =
          action.count === undefined
            ? 1
            : Math.max(0, Math.floor(this.queries.evaluate(action.count, frame)))
        for (const participantId of this.targetPlayers(action, frame)) {
          let selected: EntityRef[] = []
          if (action.source !== undefined) {
            selected = this.sourceEntitiesForParticipant(action, frame, participantId)
            const source = isRecord(action.source) ? action.source : null
            if (source?.position === 'top' && source.zone === 'deck') {
              const revealCount =
                typeof source.count === 'number'
                  ? Math.max(0, Math.floor(source.count))
                  : selected.length
              this.revealDeckTop(participantId, revealCount, frame, path + '.reveal')
              selected = selected
                .map((candidate) =>
                  this.findEntity(candidate.instanceId, participantId)
                )
                .filter((candidate): candidate is EntityRef => candidate !== null)
            }
          }
          const draws =
            action.source === undefined
              ? Array.from({ length: count }, () => undefined)
              : selected.slice(0, count)
          for (let index = 0; index < draws.length; index += 1) {
            const drawn = this.drawOne(
              participantId,
              frame,
              path + '.' + index,
              draws[index],
              undefined,
              action.reveal === true
            )
            if (!drawn) continue
            if (
              isRecord(action.modifyDrawnCard) &&
              typeof action.modifyDrawnCard.cost === 'number'
            )
              this.changeCost(
                drawn,
                action.modifyDrawnCard.cost,
                { duration: 'permanent' },
                frame,
                path + '.' + index + '.modify'
              )
            else if (
              isRecord(action.modifyDrawnCard) &&
              typeof action.modifyDrawnCard.setCost === 'number'
            ) {
              const desiredCost = Math.max(
                0,
                Math.floor(action.modifyDrawnCard.setCost)
              )
              this.changeCost(
                drawn,
                desiredCost - this.readCost(drawn),
                { duration: 'permanent' },
                frame,
                path + '.' + index + '.set-cost'
              )
            }
            if (action.reveal === true) {
              const card = this.currentCard(drawn)
              if (card) card.revealed = true
            }
            this.updateDrawnCardEvent(drawn)
          }
        }
        return
      }
      case 'draw-until': {
        const handSize = Math.max(
          0,
          Math.floor(this.queries.evaluate(action.handSize, frame))
        )
        const stopWhen =
          action.stopWhen === 'matching' || action.stopWhen === 'non-matching'
            ? action.stopWhen
            : null
        for (const participantId of this.targetPlayers(action, frame)) {
          const drawCount = Math.max(
            0,
            handSize - this.player(participantId).hand.length
          )
          for (let index = 0; index < drawCount; index += 1) {
            const drawn = this.drawOne(participantId, frame, path + '.' + index)
            if (!drawn || !stopWhen || action.filter === undefined) continue
            const matching = this.queries.matchesFilter(drawn, action.filter, frame)
            if (
              (stopWhen === 'matching' && matching) ||
              (stopWhen === 'non-matching' && !matching)
            )
              break
          }
        }
        return
      }
      case 'equip': {
        const cardId = this.actionCardId(action)
        if (cardId) this.equip(frame.controllerId, cardId, frame, path)
        return
      }
      case 'equip-random': {
        const pool = CARD_CATALOG.all.filter(
          (card) =>
            card.type === 'Weapon' &&
            this.queries.matchesFilter(
              {
                instanceId: frame.controllerId + ':pool:' + card.id,
                kind: 'card',
                participantId: frame.controllerId,
                zone: 'revealed',
                cardId: card.id
              },
              action.filter,
              frame
            )
        )
        if (pool.length === 0) return
        for (const participantId of this.targetPlayers(action, frame)) {
          const selected = pool[Math.floor(this.rng.next() * pool.length)]
          if (selected) this.equip(participantId, selected.id, frame, path)
        }
        return
      }
      case 'freeze': {
        const targets = this.actionTargets(action, frame)
        this.withActionVfx(frame, [{ action, path, targets }], () => {
          for (const target of targets) {
            if (target.kind === 'minion') {
              const wasFrozen = this.isFrozen(target)
              this.updateMinion(target, (minion) => {
                minion.frozenUntilTurn = this.draft.turnNumber + 1
              })
              if (!wasFrozen)
                this.emitSemantic({
                  type: 'minion-frozen',
                  source: frame.source,
                  target,
                  controllerId: frame.controllerId,
                  targetControllerId: target.participantId
                })
            }
            if (target.kind === 'hero')
              this.player(target.participantId).hero.frozenUntilTurn =
                this.draft.turnNumber + 1
            this.emit(frame, name, path, { target: target.instanceId })
          }
        })
        return
      }
      case 'gain-armor':
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind !== 'hero') continue
          this.queries.withTarget(frame, target, () => {
            const hero = this.player(target.participantId).hero
            const amount = Math.max(
              0,
              Math.floor(this.queries.evaluate(action.amount, frame))
            )
            hero.armor += amount
            this.historyUpdate((history) => {
              history.armorGainedThisTurn += amount
            })
            this.emit(frame, name, path, {
              target: target.instanceId,
              amount,
              armor: hero.armor
            })
            this.emitSemantic({
              type: 'hero-damaged',
              source: frame.source,
              target,
              controllerId: frame.controllerId,
              targetControllerId: target.participantId,
              amount,
              kind: 'armor'
            })
          })
          frame.lastActionTarget = target
        }
        return
      case 'grant-deathrattle':
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind !== 'minion') continue
          const minion = this.currentMinion(target)
          if (!minion) continue
          const copied =
            action.source === undefined
              ? []
              : this.sourceEntities(action, frame).flatMap((source) => {
                  if (source.kind !== 'minion') return []
                  const sourceMinion = this.currentMinion(source)
                  const authored = (
                    source.cardId ? (cardDefinition(source.cardId)?.effects ?? []) : []
                  ).filter((block) => block.trigger === 'deathrattle')
                  const authoredKeys = new Set(
                    authored.map((block) => JSON.stringify(block))
                  )
                  const runtime = (sourceMinion?.deathrattles ?? []).filter(
                    (block) => !authoredKeys.has(JSON.stringify(block))
                  )
                  return [...authored, ...runtime]
                })
          const grantedBlocks: readonly CardEffectBlock[] =
            copied.length > 0
              ? copied
              : [
                  {
                    trigger: 'deathrattle',
                    actions: asArray(
                      action.actions
                    ) as unknown as readonly CardAction[],
                    ...(action.concealed === true ? { concealed: true } : {})
                  }
                ]
          minion.deathrattles = [
            ...(minion.deathrattles ?? []),
            ...grantedBlocks
          ] as unknown as DraftMinion['deathrattles']
          if (action.concealed === true && frame.choiceIndex !== undefined)
            minion.concealedDeathrattleChoice = frame.choiceIndex
          this.emit(frame, name, path, {
            target: target.instanceId,
            copiedBlocks: grantedBlocks.length
          })
        }
        return
      case 'trigger-deathrattle': {
        const targets =
          action.target === undefined
            ? [frame.source]
            : this.actionTargets(action, frame)
        for (const target of targets) {
          const blocks = this.actionBlocksFor(target, 'deathrattle')
          const deathEvent: SemanticEvent = {
            sequence: this.semanticSequence++,
            type: target.kind === 'weapon' ? 'weapon-died' : 'minion-died',
            source: target,
            target,
            controllerId: target.participantId,
            targetControllerId: target.participantId
          }
          const triggerFrame = {
            ...this.frameFor(target, deathEvent, frame.chosenTargets),
            choiceIndex: frame.choiceIndex
          }
          for (const block of blocks)
            this.runBlock(block, triggerFrame, path + '.deathrattle', true)
        }
        return
      }
      case 'lock-and-load': {
        const player = this.player(frame.controllerId)
        const existing =
          player.lockAndLoadTurn === this.draft.turnNumber
            ? (player.lockAndLoadCount ?? 0)
            : 0
        player.lockAndLoadTurn = this.draft.turnNumber
        player.lockAndLoadCount = existing + 1
        this.emit(frame, name, path, { count: player.lockAndLoadCount })
        return
      }
      case 'set-next-card-costs-opponent-health':
        this.player(frame.controllerId).nextCardCostsOpponentHealth = true
        return
      case 'set-next-spell-costs-health':
        this.player(frame.controllerId).nextSpellCostsHealth = true
        return
      case 'set-next-murloc-costs-health':
        this.player(frame.controllerId).nextMurlocCostsHealth = true
        return
      case 'grant-keyword': {
        const keyword = stringValue(action.keyword) as CardKeyword | null
        if (!keyword || !CARD_KEYWORDS.includes(keyword)) return
        const duration = stringValue(action.duration) ?? 'permanent'
        const amount = Math.max(
          1,
          Math.floor(
            typeof action.amount === 'number'
              ? action.amount
              : this.queries.evaluate(action.amount ?? 1, frame)
          )
        )
        for (const target of this.actionTargets(action, frame)) {
          this.setKeyword(target, keyword, true, frame, path, duration, amount)
          this.emit(frame, name, path, {
            target: target.instanceId,
            keyword,
            duration
          })
        }
        return
      }
      case 'grant-keywords': {
        const keywords = asArray(action.keywords).filter(
          (entry): entry is CardKeyword =>
            typeof entry === 'string' && CARD_KEYWORDS.includes(entry as CardKeyword)
        )
        const duration = stringValue(action.duration) ?? 'permanent'
        for (const target of this.actionTargets(action, frame)) {
          for (const keyword of keywords)
            this.setKeyword(target, keyword, true, frame, path, duration)
          this.emit(frame, name, path, {
            target: target.instanceId,
            keywords,
            duration
          })
        }
        return
      }
      case 'grant-random-keyword': {
        const keywords = asArray(action.keywords).filter(
          (entry): entry is CardKeyword =>
            typeof entry === 'string' && CARD_KEYWORDS.includes(entry as CardKeyword)
        )
        if (keywords.length === 0) return
        const duration = stringValue(action.duration) ?? 'permanent'
        for (const target of this.actionTargets(action, frame)) {
          const keyword = keywords[Math.floor(this.rng.next() * keywords.length)]
          if (!keyword) continue
          this.setKeyword(target, keyword, true, frame, path, duration)
          this.emit(frame, name, path, {
            target: target.instanceId,
            keyword,
            duration
          })
        }
        return
      }
      case 'grant-targeting': {
        const targetType = stringValue(action.targetType)
        if (!targetType) return
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind !== 'hero-power') continue
          const powerId = this.player(target.participantId).heroPower.id
          if (
            frame.sourceCardId === 'goblins_vs_gnomes_steamwheedle_sniper' &&
            powerId !== 'hunter-steady-shot' &&
            powerId !== 'hunter-ballista-shot'
          ) {
            continue
          }
          const duration = stringValue(action.duration) ?? 'permanent'
          const enchantment: RuntimeEnchantment = {
            id: frame.continuous
              ? frame.source.instanceId +
                ':continuous-targeting:' +
                target.instanceId +
                ':' +
                path
              : this.allocateId(frame.source.instanceId + ':targeting'),
            sourceInstanceId: frame.source.instanceId,
            sourceCardId: frame.sourceCardId,
            targetingGranted: targetType,
            duration,
            ...(duration === 'this-turn'
              ? { expiresOnTurn: this.draft.turnNumber }
              : {}),
            ...(duration === 'next-turn'
              ? {
                  startsOnTurn: this.draft.turnNumber + 1,
                  expiresOnTurn: this.draft.turnNumber + 1
                }
              : {}),
            ...(duration === 'until-next-turn'
              ? {
                  expiresOnTurn: this.draft.turnNumber + 1,
                  expiresBeforePlayerTurn: frame.controllerId
                }
              : {}),
            ...(frame.continuous ? { continuous: true } : {})
          }
          this.addEnchantment(target, enchantment)
          this.player(target.participantId).heroPower.targetingGranted = targetType
          this.emit(frame, name, path, {
            target: target.instanceId,
            targetType
          })
        }
        return
      }
      case 'grant-trigger': {
        const trigger = stringValue(action.trigger) as CardTrigger | null
        if (!trigger || !CARD_TRIGGERS.includes(trigger)) return
        const duration = stringValue(action.duration) ?? 'permanent'
        const actions = asArray(action.actions).filter(isRecord) as Record<
          string,
          unknown
        >[]
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind !== 'minion') continue
          const granted: RuntimeGrantedTrigger = {
            id: this.allocateId(frame.source.instanceId + ':trigger'),
            trigger,
            actions,
            sourceInstanceId: frame.source.instanceId,
            duration,
            ...(duration === 'this-turn'
              ? { expiresOnTurn: this.draft.turnNumber }
              : {}),
            ...(duration === 'next-turn'
              ? {
                  startsOnTurn: this.draft.turnNumber + 1,
                  startsOnPlayerTurn: target.participantId,
                  expiresOnTurn: this.draft.turnNumber + 1
                }
              : {}),
            ...(duration === 'until-next-turn'
              ? {
                  expiresOnTurn: this.draft.turnNumber + 1,
                  expiresBeforePlayerTurn: frame.controllerId
                }
              : {})
          }
          const minion = this.currentMinion(target)
          if (minion)
            minion.grantedTriggers = [
              ...(minion.grantedTriggers ?? []),
              granted
            ] as unknown as DraftMinion['grantedTriggers']
          this.emit(frame, name, path, { target: target.instanceId, trigger })
        }
        return
      }
      case 'modify':
        for (const target of this.actionTargets(action, frame, path)) {
          this.queries.withTarget(frame, target, () =>
            this.modifyEntity(target, action, frame, path)
          )
          frame.lastActionTarget = target
        }
        return
      case 'modify-hero-attacks': {
        const duration = stringValue(action.duration) ?? 'permanent'
        const limit =
          action.unlimited === true
            ? 99
            : typeof action.maxAttacksPerTurn === 'number'
              ? Math.max(1, Math.floor(action.maxAttacksPerTurn))
              : undefined
        if (limit === undefined) return
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind !== 'hero') continue
          this.addEnchantment(target, {
            id: frame.continuous
              ? `${frame.source.instanceId}:continuous-hero-attacks:${target.instanceId}:${path}`
              : this.allocateId(`${frame.source.instanceId}:hero-attacks`),
            sourceInstanceId: frame.source.instanceId,
            sourceCardId: frame.sourceCardId,
            maxAttacksPerTurn: limit,
            ...(action.unlimited === true ? { unlimitedAttacks: true } : {}),
            duration,
            ...(frame.continuous ? { continuous: true } : {})
          })
          if (frame.continuous) {
            const hero = this.player(target.participantId).hero
            hero.maxAttacksPerTurn = Math.max(hero.maxAttacksPerTurn ?? 1, limit)
          }
          this.emit(frame, name, path, {
            target: target.instanceId,
            maxAttacksPerTurn: limit,
            unlimited: action.unlimited === true
          })
        }
        this.recomputeContinuousEffects()
        return
      }
      case 'grant-extra-attack': {
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind !== 'minion') continue
          const minion = this.currentMinion(target)
          if (!minion) continue
          minion.extraAttacksThisTurn = (minion.extraAttacksThisTurn ?? 0) + 1
          this.emit(frame, name, path, {
            target: target.instanceId,
            extraAttacksThisTurn: minion.extraAttacksThisTurn
          })
        }
        return
      }
      case 'modify-hero-power-uses':
        // This is a declarative aura read by heroPowerUseLimit().
        return
      case 'repeat-hero-power-effect':
        // This is a declarative aura read once when a hero power is activated.
        return
      case 'randomize-targets':
        // Mayor Noggenfogger's aura is read when player-selected targets are resolved.
        return
      case 'modify-hero-power-damage':
        // This is a declarative aura read by heroPowerDamageBonus().
        return
      case 'modify-weapon-on-hero-power':
        // This is a declarative aura read by heroPowerEquipAttackBonus().
        return
      case 'redirect-hero-damage':
        // This is a declarative aura read by heroDamageRedirect().
        return
      case 'set-hero-power-drawn-card-cost':
        // This is a declarative aura read by heroPowerDrawCost().
        return
      case 'multiply-trigger': {
        const trigger = stringValue(action.trigger) as CardTrigger | null
        if (!trigger || !CARD_TRIGGERS.includes(trigger)) return
        const multiplier = Math.max(
          1,
          Math.floor(this.queries.evaluate(action.multiplier, frame))
        )
        const duration = stringValue(action.duration) ?? 'permanent'
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind !== 'minion' && target.kind !== 'hero') continue
          const minion = target.kind === 'minion' ? this.currentMinion(target) : null
          if (target.kind === 'minion' && !minion) continue
          const enchantment: RuntimeEnchantment = {
            id: frame.continuous
              ? frame.source.instanceId +
                ':continuous-trigger:' +
                target.instanceId +
                ':' +
                path
              : this.allocateId(frame.source.instanceId + ':trigger-multiplier'),
            sourceInstanceId: frame.source.instanceId,
            sourceCardId: frame.sourceCardId,
            triggerMultipliers: { [trigger]: multiplier },
            duration,
            ...(duration === 'this-turn'
              ? { expiresOnTurn: this.draft.turnNumber }
              : {}),
            ...(duration === 'next-turn'
              ? {
                  startsOnTurn: this.draft.turnNumber + 1,
                  expiresOnTurn: this.draft.turnNumber + 1
                }
              : {}),
            ...(duration === 'until-next-turn'
              ? {
                  expiresOnTurn: this.draft.turnNumber + 1,
                  expiresBeforePlayerTurn: frame.controllerId
                }
              : {}),
            ...(frame.continuous ? { continuous: true } : {})
          }
          this.addEnchantment(target, enchantment)
          if (minion)
            minion.triggerMultipliers = {
              ...(minion.triggerMultipliers ?? {}),
              [trigger]: multiplier
            }
          this.emit(frame, name, path, {
            target: target.instanceId,
            trigger,
            multiplier
          })
        }
        return
      }
      case 'prevent-lethal':
        if (frame.event) frame.event.prevented = true
        for (const target of this.actionTargets(action, frame))
          this.emit(frame, name, path, { target: target.instanceId })
        return
      case 'put-into-play': {
        const participants = this.targetPlayers(action, frame)
        for (const participantId of participants) {
          const sources = this.sourceEntitiesForParticipant(
            action,
            frame,
            participantId,
            (candidate) => {
              const card = candidate.cardId
                ? cardDefinition(candidate.cardId)
                : undefined
              return (
                card?.type === 'Minion' ||
                (card?.type === 'Spell' && card.keywords.includes('secret'))
              )
            }
          )
          for (const source of sources) {
            const definition = source.cardId ? cardDefinition(source.cardId) : undefined
            if (
              !definition ||
              (definition.type !== 'Minion' &&
                !(
                  definition.type === 'Spell' && definition.keywords.includes('secret')
                ))
            )
              continue
            const targetPlayer = this.player(participantId)
            if (
              definition.type === 'Minion' &&
              targetPlayer.board.length >= MAX_BOARD_SIZE
            )
              break
            if (
              definition.type === 'Spell' &&
              definition.keywords.includes('secret') &&
              ((targetPlayer.secrets?.length ?? 0) >= 5 ||
                (targetPlayer.secrets ?? []).some(
                  (secret) => secret.cardId === definition.id
                ))
            )
              continue
            const card = this.removeCard(source)
            if (!card) continue
            if (definition.type === 'Minion') {
              this.createMinion(
                participantId,
                card.cardId,
                frame,
                path,
                card.instanceId,
                undefined,
                undefined,
                card
              )
            } else if (
              definition.type === 'Spell' &&
              definition.keywords.includes('secret')
            ) {
              const secret: SecretState = {
                instanceId: card.instanceId,
                cardId: card.cardId,
                ownerId: card.ownerId ?? participantId,
                controllerId: participantId,
                creationOrdinal: card.creationOrdinal ?? this.nextEntityOrdinal++,
                playOrder: this.nextEntityOrdinal++,
                revealed: false
              }
              this.appendSecret(targetPlayer, secret)
              if (source.zone === 'deck')
                this.emit(
                  frame,
                  'put-into-play',
                  path,
                  undefined,
                  undefined,
                  undefined,
                  {
                    sourceParticipantId: source.participantId,
                    participantId,
                    card: clonePlain(card) as OpeningCard,
                    countAfter: targetPlayer.secrets?.length ?? 0
                  }
                )
              const secretRef: EntityRef = {
                instanceId: secret.instanceId,
                kind: 'secret',
                participantId,
                zone: 'secret',
                cardId: secret.cardId
              }
              this.emitSemantic({
                type: 'secret-played',
                source: secretRef,
                target: secretRef,
                controllerId: participantId,
                targetControllerId: participantId,
                cardId: card.cardId,
                cardInstanceId: card.instanceId,
                card,
                kind: 'play'
              })
            }
          }
        }
        return
      }
      case 'redirect-damage': {
        const sources =
          action.source === undefined
            ? [frame.source]
            : this.sourceEntities(action, frame)
        for (const source of sources) {
          const sourceFrame = {
            ...this.frameFor(source, frame.event, frame.chosenTargets),
            choiceIndex: frame.choiceIndex
          }
          const targets =
            action.target === undefined
              ? []
              : this.queries.select(action.target, sourceFrame)
          const packets = targets.map((target) =>
            this.prepareDamage(action, target, sourceFrame, path)
          )
          this.withActionVfx(sourceFrame, [{ action, path, targets }], () =>
            this.runDamageStep(() => {
              for (const apply of packets) apply()
            })
          )
          frame.lastActionTarget = sourceFrame.lastActionTarget
        }
        return
      }
      case 'replace-hero': {
        const heroIdValue = stringValue(action.heroId)
        if (!heroIdValue) return
        const definition = HERO_CATALOG.get(heroIdValue)
        if (!definition) return
        const player = this.player(frame.controllerId)
        const previousHeroId = player.heroId
        const previousHero = player.hero
        const heroCard = frame.sourceCardId
          ? cardDefinition(frame.sourceCardId)
          : undefined
        const armorGained = heroCard?.type === 'Hero' ? heroCard.armor : 0
        player.heroId = definition.id
        player.hero = {
          ...previousHero,
          instanceId: frame.controllerId + ':hero',
          baseAttack: 0,
          baseMaxHealth:
            definition.id === 'ragnaros'
              ? definition.startingHealth
              : previousHero.maxHealth,
          maxHealth:
            definition.id === 'ragnaros'
              ? definition.startingHealth
              : previousHero.maxHealth,
          health:
            definition.id === 'ragnaros'
              ? definition.startingHealth
              : previousHero.health,
          baseKeywords: previousHero.baseKeywords ?? previousHero.keywords ?? [],
          attack: 0,
          armor: previousHero.armor + armorGained,
          lastAttackedOnTurn: null
        }
        const power = HERO_POWER_CATALOG.require(definition.heroPowerId)
        player.heroPower = {
          ...player.heroPower,
          id: definition.heroPowerId,
          cost: power.cost,
          baseCost: power.cost,
          available: true,
          usesThisTurn: 0,
          targetType: power.targeting,
          targetingGranted: power.targeting,
          effectOverride: undefined,
          enchantments: []
        }
        this.emit(frame, name, path, {
          participantId: frame.controllerId,
          heroId: definition.id
        })
        this.events.push({
          type: 'hero-replaced',
          participantId: frame.controllerId,
          previousHeroId,
          heroId: definition.id,
          armorGained,
          sourceInstanceId: frame.source.instanceId,
          sourceCardId: frame.sourceCardId
        })
        return
      }
      case 'remove-keyword': {
        const keyword = stringValue(action.keyword) as CardKeyword | null
        if (!keyword || !CARD_KEYWORDS.includes(keyword)) return
        const duration = stringValue(action.duration) ?? 'permanent'
        for (const target of this.actionTargets(action, frame)) {
          if (this.hasKeyword(target, keyword)) frame.removedKeywordCount += 1
          this.setKeyword(target, keyword, false, frame, path, duration)
          this.emit(frame, name, path, {
            target: target.instanceId,
            keyword,
            duration
          })
        }
        return
      }
      case 'replace-event':
        if (
          frame.event &&
          (action.event === undefined || action.event === frame.event.type)
        ) {
          const replacement = stringValue(action.replacement)
          if (replacement) frame.event.replacement = replacement
          this.emit(frame, name, path, {
            eventType: frame.event.type,
            replacement: replacement ?? null
          })
        } else if (!frame.event) {
          const eventType = stringValue(action.event) as CardEventType | null
          const replacement = stringValue(action.replacement)
          if (!eventType || !replacement || frame.continuous) return
          const duration = stringValue(action.duration) ?? 'permanent'
          for (const target of this.actionTargets(action, frame)) {
            if (target.kind !== 'hero') continue
            this.addEnchantment(target, {
              id: this.allocateId(`${frame.source.instanceId}:event-replacement`),
              sourceInstanceId: frame.source.instanceId,
              sourceCardId: frame.sourceCardId,
              replacesEvent: eventType,
              eventReplacement: replacement,
              duration,
              ...(duration === 'this-turn'
                ? { expiresOnTurn: this.draft.turnNumber }
                : {}),
              ...(duration === 'next-turn'
                ? {
                    startsOnTurn: this.draft.turnNumber + 1,
                    expiresOnTurn: this.draft.turnNumber + 1
                  }
                : {}),
              ...(duration === 'until-next-turn'
                ? {
                    expiresOnTurn: this.draft.turnNumber + 1,
                    expiresBeforePlayerTurn: frame.controllerId
                  }
                : {})
            })
            this.emit(frame, name, path, {
              target: target.instanceId,
              eventType,
              replacement,
              duration
            })
          }
        }
        return
      case 'restore': {
        // Healing converted to damage shares the same area-damage boundary.
        // Ordinary healing events retain their existing resolution behavior.
        const targets = this.actionTargets(action, frame)
        const restore = (): void => {
          for (const target of targets) {
            this.queries.withTarget(frame, target, () => {
              const amount = this.queries.evaluate(action.amount, frame, true)
              this.applyRestore(target, amount, frame, path)
            })
            frame.lastActionTarget = target
          }
        }
        const replaced = this.hasHealthReplacement(frame.controllerId, frame)
        this.withActionVfx(
          frame,
          [
            {
              action: {
                ...action,
                vfx: replaced ? 'shadow-missile-small' : (action.vfx ?? 'heal-target')
              },
              path,
              targets
            }
          ],
          () => {
            if (replaced) this.runDamageStep(restore)
            else restore()
          }
        )
        return
      }
      case 'return-to-play':
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind === 'minion') {
            this.resurrect(target, frame, path)
          } else if (target.kind === 'card') {
            const card = this.removeCard(target)
            const definition = card ? cardDefinition(card.cardId) : undefined
            if (card && definition?.type === 'Minion')
              this.createMinion(
                target.participantId,
                card.cardId,
                frame,
                path,
                card.instanceId,
                undefined,
                undefined,
                card
              )
          }
        }
        return
      case 'resurrect': {
        const participants = this.targetPlayers(action, frame)
        for (const participantId of participants) {
          const sources =
            action.source !== undefined
              ? this.sourceEntitiesForParticipant(action, frame, participantId)
              : action.target !== undefined
                ? this.actionTargets(action, frame)
                : [frame.source]
          const count =
            action.count === undefined
              ? sources.length
              : Math.max(0, Math.floor(this.queries.evaluate(action.count, frame)))
          let summonIndex = 0
          for (const source of sources.slice(0, count)) {
            if (
              source.kind === 'minion' &&
              this.resurrect(source, frame, path, action.health, {
                policy: action.placement as CardSummonPlacement | undefined,
                index: summonIndex
              })
            )
              summonIndex += 1
          }
        }
        return
      }
      case 'return-to-hand':
        for (const target of this.actionTargets(action, frame)) {
          const returned = this.moveToHand(target, frame, path)
          if (returned) frame.lastActionTarget = returned
        }
        return
      case 'reveal': {
        const targets =
          action.target === undefined
            ? [frame.source]
            : this.actionTargets(action, frame)
        for (const target of targets) {
          // Secret consumption owns the public reveal event. Authored Secret
          // blocks may retain `reveal` for catalog expressiveness, but must not
          // emit a second reveal after the Secret has already left its zone.
          if (target.kind === 'secret') continue
          if (target.kind === 'card') {
            const card = this.currentCard(target)
            if (card) {
              card.revealed = true
              card.knownTo = this.players().map((player) => player.participantId)
            }
          } else if (target.kind === 'minion') {
            this.updateMinion(target, (minion) => {
              minion.stealthRevealed = true
              minion.stealth = false
            })
          }
          const card = target.kind === 'card' ? this.currentCard(target) : null
          this.emit(
            frame,
            name,
            path,
            { target: target.instanceId },
            undefined,
            card
              ? {
                  id: `${this.resolutionId}:${path}:${this.events.length}`,
                  cards: [
                    this.publicRevealCard(
                      card,
                      target.participantId,
                      target.zone === 'hand' ? 'hand' : 'deck'
                    )
                  ]
                }
              : undefined
          )
        }
        return
      }
      case 'sacrifice-and-damage': {
        const sources =
          action.source === undefined
            ? [frame.source]
            : this.sourceEntities(action, frame)
        for (const source of sources) {
          if (source.kind !== 'minion') continue
          const sourceFrame = {
            ...this.frameFor(source, frame.event, frame.chosenTargets),
            choiceIndex: frame.choiceIndex
          }
          this.directDestroy(source, sourceFrame, path + '.sacrifice')
          const targets =
            action.target === undefined
              ? []
              : this.queries.select(action.target, sourceFrame)
          const packets = targets.map((target) =>
            this.prepareDamage(action, target, sourceFrame, path + '.damage')
          )
          this.withActionVfx(
            sourceFrame,
            [{ action, path: path + '.damage', targets }],
            () =>
              this.runDamageStep(() => {
                for (const apply of packets) apply()
              })
          )
          frame.lastActionTarget = sourceFrame.lastActionTarget
        }
        return
      }
      case 'schedule': {
        const trigger = stringValue(action.trigger) as CardTrigger | null
        if (!trigger || !CARD_TRIGGERS.includes(trigger)) return
        const selectedTargets =
          action.target === undefined
            ? []
            : [...this.queries.select(action.target, frame)]
        const selectedTarget = selectedTargets[0]
        // Implicit start schedules wait for the source controller's next
        // actual turn, including extra turns, and never the current boundary.
        const executeForPlayerId =
          typeof action.executeOnTurn !== 'number' && trigger === 'start-of-turn'
            ? frame.controllerId
            : undefined
        const executeOnTurn =
          typeof action.executeOnTurn === 'number'
            ? Math.max(0, Math.floor(action.executeOnTurn))
            : trigger === 'end-of-turn'
              ? this.draft.turnNumber
              : trigger === 'start-of-turn'
                ? this.draft.turnNumber + 1
                : this.draft.turnNumber + 1
        if (action.attachedToTarget === true) {
          if (
            !selectedTargets.some((target) => target.kind === 'minion') ||
            (trigger !== 'start-of-turn' && trigger !== 'end-of-turn')
          )
            return
          const attachedIds: string[] = []
          for (const target of selectedTargets) {
            if (target.kind !== 'minion') continue
            const minion = this.currentMinion(target)
            if (!minion) continue
            const attached: RuntimeAttachedEffect = {
              id: this.allocateId(frame.source.instanceId + ':attached-effect'),
              sourceInstanceId: frame.source.instanceId,
              sourceCardId: frame.sourceCardId,
              controllerId: frame.controllerId,
              trigger,
              actions: asArray(action.actions).filter(isRecord),
              executeOnTurn,
              ...(executeForPlayerId ? { executeForPlayerId } : {})
            }
            minion.attachedEffects = [
              ...(minion.attachedEffects ?? []),
              attached
            ] as unknown as DraftMinion['attachedEffects']
            attachedIds.push(attached.id)
          }
          if (attachedIds.length === 0) return
          this.emit(frame, name, path, {
            scheduleIds: attachedIds,
            targets: selectedTargets.map((target) => target.instanceId),
            trigger,
            executeOnTurn,
            attached: true
          })
          return
        }
        const scheduled: ScheduledEffect = {
          id: this.allocateId(frame.source.instanceId + ':schedule'),
          sourceInstanceId: frame.source.instanceId,
          sourceCardId: frame.sourceCardId,
          controllerId: frame.controllerId,
          source: this.persistentReference(frame.source),
          ...(selectedTarget
            ? { target: this.persistentReference(selectedTarget) }
            : {}),
          trigger,
          actions: asArray(action.actions).filter(isRecord),
          executeOnTurn,
          ...(executeForPlayerId ? { executeForPlayerId } : {}),
          ...(stringValue(action.duration)
            ? { duration: stringValue(action.duration)! }
            : {})
        }
        this.draft.scheduledEffects = [
          ...(this.draft.scheduledEffects ?? []),
          scheduled
        ] as unknown as DraftState['scheduledEffects']
        this.emit(frame, name, path, {
          scheduleId: scheduled.id,
          trigger,
          executeOnTurn
        })
        return
      }
      case 'set-health':
        for (const target of this.actionTargets(action, frame)) {
          const amount = this.queries.withTarget(frame, target, () =>
            this.queries.evaluate(action.amount, frame)
          )
          const healthBefore = this.readHealth(target)
          this.setHealth(target, amount)
          this.emit(frame, name, path, {
            target: target.instanceId,
            health: amount,
            healthBefore,
            healthAfter: this.readHealth(target),
            maximumHealthAfter: this.readMaximumHealth(target)
          })
          frame.lastActionTarget = target
        }
        return
      case 'set-hero-power': {
        const playerIds = this.targetPlayers(action, frame)
        if (typeof action.power === 'string' && HERO_POWER_CATALOG.get(action.power)) {
          const baseReplacement = HERO_POWER_CATALOG.require(action.power)
          const upgradedReplacement =
            typeof action.upgradedPower === 'string'
              ? HERO_POWER_CATALOG.require(action.upgradedPower)
              : undefined
          for (const participantId of playerIds) {
            const player = this.player(participantId)
            const previousHeroPowerId = player.heroPower.id
            const replacement =
              upgradedReplacement &&
              (previousHeroPowerId === baseReplacement.id ||
                previousHeroPowerId === upgradedReplacement.id)
                ? upgradedReplacement
                : baseReplacement
            player.heroPower = {
              ...player.heroPower,
              id: replacement.id,
              cost: player.heroPowerCostOverride ?? replacement.cost,
              baseCost: replacement.cost,
              targetType: replacement.targeting,
              targetingGranted: replacement.targeting,
              available: true,
              usesThisTurn: 0,
              effectOverride: undefined
            }
            this.events.push({
              type: 'hero-power-replaced',
              participantId,
              previousHeroPowerId,
              heroPowerId: replacement.id,
              sourceInstanceId: frame.source.instanceId,
              sourceCardId: frame.sourceCardId
            })
          }
          return
        }
        if (action.power === 'upgrade-basic' || action.power === 'summon-murloc') {
          for (const participantId of playerIds) {
            const player = this.player(participantId)
            const previousHeroPowerId = player.heroPower.id
            const replacementId =
              action.power === 'summon-murloc'
                ? 'paladin-the-tidal-hand'
                : BASIC_HERO_POWER_UPGRADES[player.heroPower.id]
            if (!replacementId) continue
            const replacement = HERO_POWER_CATALOG.require(replacementId)
            player.heroPower = {
              ...player.heroPower,
              id: replacement.id,
              cost: replacement.cost,
              baseCost: replacement.cost,
              available: true,
              usesThisTurn: 0,
              effectOverride: undefined
            }
            this.emit(frame, name, path, {
              participantId,
              heroPowerId: replacement.id,
              available: true
            })
            this.events.push({
              type: 'hero-power-replaced',
              participantId,
              previousHeroPowerId,
              heroPowerId: replacement.id,
              sourceInstanceId: frame.source.instanceId,
              sourceCardId: frame.sourceCardId
            })
          }
          return
        }
        if (
          action.power === 'discover-basic' ||
          action.power === 'discover-current-tier'
        ) {
          const basicIds = new Set(Object.keys(BASIC_HERO_POWER_UPGRADES))
          const upgradedIds = new Set(Object.values(BASIC_HERO_POWER_UPGRADES))
          for (const participantId of playerIds) {
            const player = this.player(participantId)
            const powerIds =
              action.power === 'discover-current-tier' &&
              upgradedIds.has(player.heroPower.id)
                ? upgradedIds
                : basicIds
            const pool = this.shuffle(
              HERO_POWER_CATALOG.all.filter(
                (definition) =>
                  powerIds.has(definition.id) && definition.id !== player.heroPower.id
              )
            ).slice(0, 3)
            const pending = {
              participantId,
              sourceCardInstanceId: frame.source.instanceId,
              sourceCardId: frame.sourceCardId!,
              options: pool.map((definition, choice) => ({
                choice,
                label: definition.displayName,
                presentationHeroPowerId: definition.id
              })),
              resolution: {
                type: 'hero-power' as const,
                heroPowerIds: pool.map((definition) => definition.id)
              }
            }
            const queued = Boolean(this.draft.pendingCardChoice)
            if (this.draft.pendingCardChoice) {
              this.draft.pendingCardChoice.queued = [
                ...(this.draft.pendingCardChoice.queued ?? []),
                pending
              ]
            } else this.draft.pendingCardChoice = pending
            if (!queued)
              this.events.push({
                type: 'card-choice-started',
                participantId,
                sourceCardInstanceId: frame.source.instanceId,
                sourceCardId: frame.sourceCardId!,
                options: pending.options
              })
          }
          return
        }
        if (action.power === 'copy-opponent') {
          for (const participantId of playerIds) {
            const player = this.player(participantId)
            const previousHeroPowerId = player.heroPower.id
            const opponentPower = this.player(
              this.queries.otherPlayer(participantId)
            ).heroPower
            player.heroPower = {
              ...clonePlain(opponentPower),
              creationOrdinal: player.heroPower.creationOrdinal,
              available: true,
              usesThisTurn: 0
            }
            this.emit(frame, name, path, {
              participantId,
              heroPowerId: player.heroPower.id,
              available: true
            })
            if (player.heroPower.id !== previousHeroPowerId) {
              this.events.push({
                type: 'hero-power-replaced',
                participantId,
                previousHeroPowerId,
                heroPowerId: player.heroPower.id,
                sourceInstanceId: frame.source.instanceId,
                sourceCardId: frame.sourceCardId
              })
            }
          }
          return
        }
        const power = isRecord(action.power) ? clonePlain(action.power) : null
        const upgraded = isRecord(action.upgradedPower)
          ? clonePlain(action.upgradedPower)
          : null
        for (const participantId of playerIds) {
          const player = this.player(participantId)
          const current = player.heroPower.effectOverride
          const useUpgraded = Boolean(
            upgraded &&
            power &&
            current &&
            JSON.stringify(current) === JSON.stringify(power)
          )
          player.heroPower.effectOverride = (useUpgraded ? upgraded : power) as
            Mutable<typeof player.heroPower>['effectOverride'] | undefined
          this.emit(frame, name, path, {
            participantId,
            effectOverride: player.heroPower.effectOverride ?? null
          })
        }
        return
      }
      case 'set-turn-limit': {
        const seconds = Math.max(
          0,
          Math.floor(this.queries.evaluate(action.seconds, frame))
        )
        this.draft.turnLimitSeconds = seconds > 0 ? seconds : null
        this.emit(frame, name, path, { seconds: this.draft.turnLimitSeconds })
        return
      }
      case 'shuffle-into-deck': {
        const targets =
          action.target !== undefined
            ? this.actionTargets(action, frame)
            : this.sourceEntities(action, frame)
        const shuffledParticipants = new Set<PlayerId>()
        for (const target of targets) {
          const owner = this.player(target.participantId)
          const destinationParticipant =
            action.toOwner === true
              ? ((target.kind === 'minion'
                  ? this.currentMinion(target)?.ownerId
                  : this.currentCard(target)?.ownerId) ?? owner.participantId)
              : action.player === undefined
                ? owner.participantId
                : (this.targetPlayers(action, frame)[0] ?? owner.participantId)
          const destinationPlayer = this.player(destinationParticipant)
          const boardSource =
            target.kind === 'minion' &&
            owner.board.some((minion) => minion.instanceId === target.instanceId)
          let card: DraftCard | null = null
          if (target.kind === 'card') {
            card = this.removeCard(target)
          } else if (target.kind === 'minion') {
            const boardMinion = this.removeBoardMinion(target)
            if (boardMinion) {
              const definition = cardDefinition(boardMinion.cardId)
              if (definition) {
                card = {
                  instanceId: boardMinion.instanceId,
                  cardId: boardMinion.cardId,
                  startedInDeck: boardMinion.startedInDeck,
                  ...(boardMinion.baseStatsOverride
                    ? {
                        baseStatsOverride: { ...boardMinion.baseStatsOverride },
                        attack: boardMinion.baseStatsOverride.attack,
                        health: boardMinion.baseStatsOverride.health
                      }
                    : {}),
                  ownerId: boardMinion.ownerId ?? owner.participantId,
                  controllerId: owner.participantId,
                  creationOrdinal: boardMinion.creationOrdinal,
                  baseCost: definition.cost,
                  currentCost: definition.cost,
                  zone: 'deck',
                  revealed: false
                }
              }
            } else {
              const graveyard = owner.graveyard ?? []
              const index = graveyard.findIndex(
                (entry) => entry.minion.instanceId === target.instanceId
              )
              const entry = index >= 0 ? graveyard[index] : undefined
              if (entry) {
                this.removeGraveyardAt(owner, index)
                const definition = cardDefinition(entry.minion.cardId)
                if (definition) {
                  card = {
                    instanceId: entry.minion.instanceId,
                    cardId: entry.minion.cardId,
                    startedInDeck: entry.minion.startedInDeck,
                    ...(entry.minion.baseStatsOverride
                      ? {
                          baseStatsOverride: { ...entry.minion.baseStatsOverride },
                          attack: entry.minion.baseStatsOverride.attack,
                          health: entry.minion.baseStatsOverride.health
                        }
                      : {}),
                    ownerId: entry.ownerId,
                    controllerId: owner.participantId,
                    creationOrdinal: entry.minion.creationOrdinal,
                    baseCost: definition.cost,
                    currentCost: definition.cost,
                    zone: 'deck',
                    revealed: false
                  }
                }
              }
            }
          }
          if (card) {
            const updated = insertCardIntoPlayer(
              destinationPlayer as unknown as OpeningPlayerState,
              card,
              'deck'
            ) as DraftPlayer
            this.applyCardZones(destinationPlayer, updated)
            shuffledParticipants.add(destinationParticipant)
            this.emit(
              frame,
              name,
              path,
              {
                participantId: destinationParticipant,
                cardId: card.cardId,
                instanceId: card.instanceId
              },
              boardSource
                ? {
                    sourceInstanceId: target.instanceId,
                    participantId: destinationParticipant,
                    destination: 'deck',
                    copy: false,
                    cards: [
                      updated.deck.find(
                        (entry) => entry.instanceId === card.instanceId
                      )!
                    ]
                  }
                : undefined
            )
            if (!boardSource) {
              this.annotateDeckAddition(
                frame,
                path,
                destinationParticipant,
                [{ card, visibleTo: 'all' }],
                target.instanceId
              )
            }
          }
        }
        const generatedCardId = this.actionCardId(action)
        if (generatedCardId && action.target === undefined) {
          const generatedCount = Math.max(
            0,
            Math.floor(this.queries.evaluate(action.count ?? 1, frame))
          )
          for (const participantId of this.targetPlayers(action, frame)) {
            const player = this.player(participantId)
            const definition = cardDefinition(generatedCardId)
            if (!definition) continue
            const additions: DeckAddition['cards'][number][] = []
            for (let index = 0; index < generatedCount; index += 1) {
              const generated: DraftCard = {
                instanceId: this.allocateId(participantId + ':generated-deck'),
                cardId: generatedCardId,
                ownerId: participantId,
                controllerId: participantId,
                creationOrdinal: this.nextEntityOrdinal++,
                baseCost: definition.cost,
                currentCost: definition.cost,
                zone: 'deck',
                revealed: false
              }
              const updated = insertCardIntoPlayer(
                player as unknown as OpeningPlayerState,
                generated,
                'deck'
              ) as DraftPlayer
              this.applyCardZones(player, updated)
              additions.push({ card: generated, visibleTo: 'all' })
              this.emit(frame, name, path + '.generated.' + index, {
                participantId,
                cardId: generated.cardId,
                instanceId: generated.instanceId
              })
            }
            this.annotateDeckAddition(frame, path, participantId, additions)
            if (generatedCount > 0) shuffledParticipants.add(participantId)
          }
        }
        for (const participantId of shuffledParticipants) {
          const player = this.player(participantId)
          this.applyCardZones(player, {
            ...player,
            deck: this.shuffle(player.deck)
          })
          this.recordShuffleIntoDeck(participantId, frame.controllerId)
        }
        return
      }

      case 'swap': {
        const source =
          action.source !== undefined
            ? this.sourceEntities(action, frame)[0]
            : frame.source
        const target =
          action.target !== undefined ? this.actionTargets(action, frame)[0] : undefined
        if (!source || !target) return
        if (action.field === 'health' || action.field === 'stats') {
          const sourceMinion = this.currentMinion(source)
          const targetMinion = this.currentMinion(target)
          if (sourceMinion && targetMinion) {
            // Snapshot both sides before either is changed.
            const sourceStats = {
              health: sourceMinion.health,
              ...(action.field === 'stats' ? { attack: sourceMinion.attack } : {})
            }
            const targetStats = {
              health: targetMinion.health,
              ...(action.field === 'stats' ? { attack: targetMinion.attack } : {})
            }
            this.setSwappedMinionStats(source, targetStats, action, frame)
            this.setSwappedMinionStats(target, sourceStats, action, frame)
            this.recomputeContinuousEffects()
          }
        } else if (source.kind === 'minion' && target.kind === 'card') {
          if (target.zone === 'deck')
            this.swapBoardMinionWithDeckCard(source, target, frame, path)
          else this.swapBoardMinionWithHandCard(source, target, frame, path)
          return
        }
        this.emit(frame, name, path, {
          source: source.instanceId,
          target: target.instanceId
        })
        return
      }
      case 'swap-stats': {
        const targets = this.actionTargets(action, frame)
        for (const target of targets) {
          const minion = this.currentMinion(target)
          if (!minion) continue
          this.setSwappedMinionStats(
            target,
            { attack: minion.health, health: minion.attack },
            action,
            frame
          )
          this.emit(frame, name, path, { target: target.instanceId })
        }
        this.recomputeContinuousEffects()
        return
      }
      case 'take-control': {
        // The effect source's controller receives the target.  This is not
        // equivalent to selecting the opponent: Mind Control and temporary
        // steals are both authored from the gaining player's frame.
        const destination =
          action.controller === 'opponent'
            ? this.queries.otherPlayer(frame.controllerId)
            : frame.controllerId
        for (const target of this.actionTargets(action, frame)) {
          const minion = target.kind === 'minion' ? this.currentMinion(target) : null
          const previousController = minion?.controllerId ?? target.participantId
          const moved = this.setEntityController(target, destination, frame, path)
          if (
            moved &&
            target.kind === 'minion' &&
            action.duration === 'this-turn' &&
            previousController !== destination
          ) {
            const minion = this.player(destination).board.find(
              (candidate) => candidate.instanceId === target.instanceId
            )
            if (minion) {
              this.addEnchantment(
                { ...target, participantId: destination },
                {
                  id: this.allocateId(`${frame.source.instanceId}:temporary-control`),
                  sourceInstanceId: frame.source.instanceId,
                  sourceCardId: frame.sourceCardId,
                  keywords: ['charge'],
                  returnControllerId: previousController,
                  duration: 'this-turn',
                  expiresOnTurn: this.draft.turnNumber
                }
              )
            }
          }
        }
        return
      }
      case 'transform': {
        const cardId = this.actionCardId(action)
        if (cardId)
          for (const target of this.actionTargets(action, frame))
            this.transformMinion(target, cardId, frame, path)
        return
      }
      case 'transform-card-random': {
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind !== 'card' || target.zone !== 'hand') continue
          const current = this.currentCard(target)
          if (!current) continue
          const pool = CARD_CATALOG.all.filter(
            (definition) =>
              definition.type === 'Weapon' &&
              definition.collectible &&
              definition.id !== current.cardId &&
              isGeneratableCard(definition)
          )
          const selected = pool[Math.floor(this.rng.next() * pool.length)]
          if (!selected || selected.type !== 'Weapon') continue
          this.updateCard(target, (card) => {
            card.cardId = selected.id
            card.baseCost = selected.cost
            card.currentCost = selected.cost
          })
          this.emit(frame, name, path, {
            target: target.instanceId,
            fromCardId: current.cardId,
            cardId: selected.id
          })
          this.recomputeContinuousEffects()
        }
        return
      }
      case 'transform-random': {
        const authoredPool =
          Array.isArray(action.pool) && action.includeUncollectible !== true
            ? action.pool
                .filter((entry): entry is string => typeof entry === 'string')
                .map((cardId) => CARD_CATALOG.get(cardId))
                .filter(
                  (definition): definition is CardDefinition => definition !== undefined
                )
            : CARD_CATALOG.all
        const poolForTarget = (target: EntityRef): readonly CardId[] =>
          authoredPool
            .filter((card) => {
              if (card.type !== 'Minion') return false
              if (
                !Array.isArray(action.pool) &&
                action.includeUncollectible !== true &&
                card.collectible !== true
              )
                return false
              const candidate: EntityRef = {
                instanceId: `${frame.controllerId}:pool:${card.id}`,
                kind: 'card',
                participantId: frame.controllerId,
                zone: 'revealed',
                cardId: card.id
              }
              return this.queries.withTarget(frame, target, () =>
                this.queries.matchesFilter(candidate, action.filter, frame)
              )
            })
            .map((card) => card.id)
        for (const target of this.actionTargets(action, frame)) {
          const pool = poolForTarget(target)
          const cardId = pool[Math.floor(this.rng.next() * pool.length)] as
            CardId | undefined
          if (!cardId) continue
          if (target.kind === 'card') {
            const card = this.currentCard(target)
            const definition = cardDefinition(cardId)
            if (!card || !definition) continue
            const previousCardId = card.cardId
            card.cardId = cardId
            card.baseCost = definition.cost
            card.currentCost = definition.cost
            card.costAdjustments = []
            card.enchantments = []
            card.baseStatsOverride = undefined
            card.attack = definition.type === 'Minion' ? definition.attack : undefined
            card.health = definition.type === 'Minion' ? definition.health : undefined
            this.emit(frame, name, path, {
              target: target.instanceId,
              previousCardId,
              cardId
            })
          } else this.transformMinion(target, cardId, frame, path)
        }
        return
      }
      case 'silence':
        for (const target of this.actionTargets(action, frame)) {
          if (target.kind !== 'minion') continue
          const minion = this.currentMinion(target)
          const definition = minion ? cardDefinition(minion.cardId) : undefined
          if (!minion || !definition || definition.type !== 'Minion') continue
          const lostDivineShield = this.hasKeyword(target, 'divine-shield')
          const currentPlayer = this.player(target.participantId)
          const temporaryControl = (minion.enchantments ?? []).find(
            (enchantment) => enchantment.returnControllerId !== undefined
          )
          const previousMaximum = minion.maxHealth
          const previousHealth = minion.health
          minion.baseAttack = minion.baseStatsOverride?.attack ?? definition.attack
          minion.baseHealth = minion.baseStatsOverride?.health ?? definition.health
          minion.attack = minion.baseAttack
          minion.maxHealth = minion.baseHealth
          minion.health = healthAfterMaximumChange(
            previousHealth,
            previousMaximum,
            minion.maxHealth
          )
          minion.damageTaken = Math.max(0, minion.maxHealth - minion.health)
          minion.keywords = []
          minion.enchantments = []
          minion.grantedTriggers = []
          minion.attachedEffects = []
          minion.deathrattles = []
          minion.silenced = true
          minion.divineShield = false
          minion.divineShieldConsumed = true
          minion.stealth = false
          minion.stealthRevealed = true
          minion.immune = false
          minion.spellImmune = false
          minion.frozenUntilTurn = null
          if (lostDivineShield) this.notifyDivineShieldLost(target)
          this.emit(frame, 'silence', path, {
            target: target.instanceId,
            attack: minion.attack,
            health: minion.health
          })
          frame.lastActionTarget = temporaryControl
            ? this.returnTemporaryControlledMinion(
                minion,
                currentPlayer,
                temporaryControl,
                `${path}.return-control`
              )
            : target
        }
        return
      default:
        throw new UnsupportedEffectCapabilityError({
          cardId: frame.sourceCardId ?? 'unknown',
          supported: false,
          capabilities: [{ family: 'action', name, phase: 0, path }]
        })
    }
  }

  private recomputeContinuousEffects(): void {
    if (this.deriving) return
    this.deriving = true
    const previousMinionHealth = new Map<
      string,
      { health: number; maxHealth: number; minimumHealth: number }
    >()
    try {
      for (const player of this.draft.players) {
        for (const card of [
          ...player.deck,
          ...player.hand,
          ...(player.revealedCards ?? [])
        ]) {
          this.applyCardBaseStats(card, player)
          Object.assign(card, applyCthunToCard(card, player))
          const definition = cardDefinition(card.cardId)
          const storedAdjustments = (card.costAdjustments ?? []).filter(
            (adjustment) => {
              if (
                adjustment.expiresOnTurn !== undefined &&
                adjustment.expiresOnTurn < this.draft.turnNumber
              )
                return false
              if (adjustment.continuous) return false
              return true
            }
          )
          const activeAdjustments = storedAdjustments.filter(
            (adjustment) =>
              (adjustment.startsOnTurn === undefined ||
                this.draft.turnNumber >= adjustment.startsOnTurn) &&
              (adjustment.duration !== 'while-in-hand' || card.zone === 'hand')
          )
          card.costAdjustments = storedAdjustments as DraftCard['costAdjustments']
          const baseCost = card.baseCost ?? definition?.cost ?? 0
          card.baseCost = baseCost
          card.currentCost = Math.max(
            0,
            baseCost +
              activeAdjustments.reduce((sum, adjustment) => sum + adjustment.amount, 0)
          )
        }
        const hero = player.hero
        const oldHeroMaximum = hero.maxHealth
        const oldHeroDamage = Math.max(0, oldHeroMaximum - hero.health)
        const heroEnchantments = (hero.enchantments ?? []).filter((enchantment) => {
          if (
            enchantment.expiresOnTurn !== undefined &&
            enchantment.expiresOnTurn < this.draft.turnNumber
          )
            return false
          if (enchantment.continuous) return false
          if (enchantment.duration === 'while-source-in-play')
            return this.sourceIsInPlay(enchantment.sourceInstanceId)
          if (enchantment.duration === 'while-source-equipped')
            return this.sourceIsEquipped(enchantment.sourceInstanceId)
          return true
        })
        const activeHeroEnchantments = heroEnchantments.filter(
          (enchantment) =>
            (enchantment.startsOnTurn === undefined ||
              this.draft.turnNumber >= enchantment.startsOnTurn) &&
            (enchantment.duration !== 'while-damaged' || hero.health < hero.maxHealth)
        )
        const heroBaseAttack = hero.baseAttack ?? 0
        const heroBaseHealth = hero.baseMaxHealth ?? oldHeroMaximum
        const heroBaseKeywords = hero.baseKeywords ?? hero.keywords ?? []
        if (!hero.baseKeywords) hero.baseKeywords = [...heroBaseKeywords]
        const heroAttack = activeHeroEnchantments.reduce(
          (sum, enchantment) =>
            enchantment.attackMultiplier === undefined
              ? sum + (enchantment.attackDelta ?? 0)
              : sum * enchantment.attackMultiplier,
          heroBaseAttack
        )
        const heroMaximumHealth = Math.max(
          1,
          activeHeroEnchantments.reduce(
            (sum, enchantment) =>
              enchantment.healthMultiplier === undefined
                ? sum + (enchantment.maximumHealthDelta ?? enchantment.healthDelta ?? 0)
                : sum * enchantment.healthMultiplier,
            heroBaseHealth
          )
        )
        hero.enchantments = heroEnchantments as Mutable<PlayerHeroState>['enchantments']
        hero.attack = Math.max(0, heroAttack)
        hero.maxHealth = heroMaximumHealth
        hero.health = clamp(heroMaximumHealth - oldHeroDamage, 0, heroMaximumHealth)
        hero.damageTaken = Math.max(0, heroMaximumHealth - hero.health)
        hero.maximumDamageTaken = activeHeroEnchantments.reduce(
          (maximum, enchantment) =>
            Math.min(maximum, enchantment.maximumDamageTaken ?? maximum),
          Number.POSITIVE_INFINITY
        )
        if (!Number.isFinite(hero.maximumDamageTaken))
          hero.maximumDamageTaken = undefined
        hero.damageTakenMultiplier = activeHeroEnchantments.reduce(
          (multiplier, enchantment) =>
            multiplier * (enchantment.damageTakenMultiplier ?? 1),
          1
        )
        const heroKeywords = new Set<CardKeyword>(heroBaseKeywords)
        for (const enchantment of activeHeroEnchantments) {
          for (const keyword of enchantment.keywords ?? []) heroKeywords.add(keyword)
          for (const keyword of enchantment.removedKeywords ?? [])
            heroKeywords.delete(keyword)
        }
        hero.keywords = [...heroKeywords]
        hero.immune = heroKeywords.has('immune')
        hero.spellImmune = heroKeywords.has('spell-immune')
        const heroCombatKeywords = effectiveHeroCombatKeywords(
          heroKeywords,
          player.weapon,
          this.draft.turnNumber,
          (id) => this.sourceIsInPlay(id)
        )
        const keywordAttackLimit = attacksPerTurnForKeywords(heroCombatKeywords)
        const enchantmentAttackLimit = activeHeroEnchantments.reduce(
          (limit, enchantment) => Math.max(limit, enchantment.maxAttacksPerTurn ?? 0),
          keywordAttackLimit
        )
        hero.maxAttacksPerTurn = activeHeroEnchantments.some(
          (enchantment) => enchantment.unlimitedAttacks
        )
          ? 99
          : enchantmentAttackLimit
        hero.spellDamage = heroKeywords.has('spell-damage')
          ? Math.max(
              1,
              activeHeroEnchantments.reduce(
                (value, enchantment) =>
                  value +
                  (enchantment.keywords?.includes('spell-damage')
                    ? (enchantment.spellDamageDelta ?? 1)
                    : 0),
                0
              )
            )
          : 0
        hero.spellDamageMultiplier = activeHeroEnchantments.reduce(
          (value, enchantment) => value * (enchantment.spellDamageMultiplier ?? 1),
          1
        )
        hero.healingMultiplier = activeHeroEnchantments.reduce(
          (value, enchantment) => value * (enchantment.healingMultiplier ?? 1),
          1
        )
        hero.heroPowerMultiplier = activeHeroEnchantments.reduce(
          (value, enchantment) => value * (enchantment.heroPowerMultiplier ?? 1),
          1
        )
        if (player.weapon) {
          const weapon = player.weapon
          const definition = cardDefinition(weapon.cardId)
          const oldMaximum = weapon.maxDurability
          const oldLostDurability = Math.max(0, oldMaximum - weapon.durability)
          const enchantments = (weapon.enchantments ?? []).filter((enchantment) => {
            if (
              enchantment.expiresOnTurn !== undefined &&
              enchantment.expiresOnTurn < this.draft.turnNumber
            )
              return false
            if (enchantment.continuous) return false
            if (enchantment.duration === 'while-source-in-play')
              return this.sourceIsInPlay(enchantment.sourceInstanceId)
            return true
          })
          const baseAttack =
            definition?.type === 'Weapon' ? definition.attack : weapon.attack
          const baseDurability =
            definition?.type === 'Weapon' ? definition.durability : oldMaximum
          const activeEnchantments = enchantments.filter(
            (enchantment) =>
              enchantment.startsOnTurn === undefined ||
              this.draft.turnNumber >= enchantment.startsOnTurn
          )
          weapon.enchantments = enchantments as Mutable<BoardWeapon>['enchantments']
          weapon.attack = Math.max(
            0,
            activeEnchantments.reduce(
              (sum, enchantment) => sum + (enchantment.attackDelta ?? 0),
              baseAttack
            )
          )
          weapon.maxDurability = Math.max(
            1,
            activeEnchantments.reduce(
              (sum, enchantment) => sum + (enchantment.durabilityDelta ?? 0),
              baseDurability
            )
          )
          weapon.durability = Math.max(0, weapon.maxDurability - oldLostDurability)
        }
        const power = player.heroPower
        const powerEnchantments = (power.enchantments ?? []).filter((enchantment) => {
          if (
            enchantment.expiresOnTurn !== undefined &&
            enchantment.expiresOnTurn < this.draft.turnNumber
          )
            return false
          return !enchantment.continuous
        })
        const activePowerEnchantments = powerEnchantments.filter(
          (enchantment) =>
            enchantment.startsOnTurn === undefined ||
            this.draft.turnNumber >= enchantment.startsOnTurn
        )
        power.enchantments = powerEnchantments as Mutable<typeof power>['enchantments']
        const basePowerCost =
          player.heroPowerCostOverride ?? power.baseCost ?? power.cost
        power.baseCost = basePowerCost
        power.cost = Math.max(
          0,
          activePowerEnchantments.reduce(
            (sum, enchantment) => sum + (enchantment.costDelta ?? 0),
            basePowerCost
          )
        )
        const baseTargeting =
          power.targetType ?? HERO_POWER_CATALOG.get(power.id)?.targeting ?? 'none'
        power.targetingGranted = activePowerEnchantments.reduce<string | null>(
          (targeting, enchantment) =>
            enchantment.targetingGranted === undefined
              ? targeting
              : enchantment.targetingGranted,
          baseTargeting
        )
        for (const minion of player.board) {
          if (isPermanentBoardObject(minion)) continue
          this.applyMinionBaseStats(minion, player)
          const oldMaximum = minion.maxHealth
          const oldHealth = minion.health
          const storedEnchantments = (minion.enchantments ?? []).filter(
            (enchantment) => {
              if (
                enchantment.expiresOnTurn !== undefined &&
                enchantment.expiresOnTurn < this.draft.turnNumber
              )
                return false
              if (
                enchantment.duration === 'while-source-in-play' &&
                !this.sourceIsInPlay(enchantment.sourceInstanceId)
              )
                return false
              return !enchantment.continuous
            }
          )
          const activeEnchantments = storedEnchantments.filter(
            (enchantment) =>
              (enchantment.startsOnTurn === undefined ||
                this.draft.turnNumber >= enchantment.startsOnTurn) &&
              (enchantment.duration !== 'while-damaged' ||
                minion.health < minion.maxHealth)
          )
          const base = cardDefinition(minion.cardId)
          const baseAttack =
            minion.baseAttack ?? (base?.type === 'Minion' ? base.attack : minion.attack)
          const baseHealth =
            minion.baseHealth ??
            (base?.type === 'Minion' ? base.health : minion.maxHealth)
          const attack = activeEnchantments.reduce(
            (sum, enchantment) =>
              enchantment.attackOverride ??
              (enchantment.attackMultiplier === undefined
                ? sum + (enchantment.attackDelta ?? 0)
                : sum * enchantment.attackMultiplier),
            baseAttack
          )
          const maximumHealth = Math.max(
            0,
            activeEnchantments.reduce(
              (sum, enchantment) =>
                enchantment.healthOverride ??
                (enchantment.healthMultiplier === undefined
                  ? sum +
                    (enchantment.maximumHealthDelta ?? enchantment.healthDelta ?? 0)
                  : sum * enchantment.healthMultiplier),
              baseHealth
            )
          )
          const minimumHealth = activeEnchantments.reduce(
            (minimum, enchantment) => Math.max(minimum, enchantment.minimumHealth ?? 0),
            0
          )
          previousMinionHealth.set(minion.instanceId, {
            health: oldHealth,
            maxHealth: oldMaximum,
            minimumHealth
          })
          minion.enchantments = storedEnchantments as DraftMinion['enchantments']
          minion.attack = Math.max(0, attack)
          minion.maxHealth = maximumHealth
          minion.health = Math.max(
            minimumHealth,
            healthAfterMaximumChange(oldHealth, oldMaximum, maximumHealth)
          )
          minion.damageTaken = Math.max(0, maximumHealth - minion.health)
          const keywords = effectiveBoardMinionKeywords({
            ...minion,
            enchantments: activeEnchantments
          })
          minion.divineShield =
            !minion.divineShieldConsumed && keywords.includes('divine-shield')
          minion.stealth = !minion.stealthRevealed && keywords.includes('stealth')
          minion.immune = keywords.includes('immune')
          minion.spellImmune = keywords.includes('spell-immune')
          minion.maxAttacksPerTurn = keywords.includes('mega-windfury')
            ? 4
            : keywords.includes('windfury')
              ? 2
              : 1
          const baseSpellDamage =
            !minion.silenced && base?.keywords.includes('spell-damage')
              ? (base.spellDamage ?? 1)
              : 0
          const grantedSpellDamage = activeEnchantments.reduce(
            (value, enchantment) =>
              value +
              (enchantment.keywords?.includes('spell-damage')
                ? (enchantment.spellDamageDelta ?? 1)
                : 0),
            baseSpellDamage
          )
          minion.spellDamage = keywords.includes('spell-damage')
            ? Math.max(1, grantedSpellDamage)
            : 0
          minion.spellDamageMultiplier = activeEnchantments.reduce(
            (value, enchantment) => value * (enchantment.spellDamageMultiplier ?? 1),
            1
          )
          minion.healingMultiplier = activeEnchantments.reduce(
            (value, enchantment) => value * (enchantment.healingMultiplier ?? 1),
            1
          )
          minion.heroPowerMultiplier = activeEnchantments.reduce(
            (value, enchantment) => value * (enchantment.heroPowerMultiplier ?? 1),
            1
          )
          minion.triggerMultipliers = activeEnchantments.reduce<Record<string, number>>(
            (multipliers, enchantment) => {
              for (const [trigger, multiplier] of Object.entries(
                enchantment.triggerMultipliers ?? {}
              )) {
                multipliers[trigger] = Math.max(multipliers[trigger] ?? 1, multiplier)
              }
              return multipliers
            },
            {}
          )
        }
      }

      for (const player of this.draft.players) {
        for (const minion of player.board) {
          if (minion.silenced || minion.dormant || isPermanentBoardObject(minion))
            continue
          const definition = cardDefinition(minion.cardId)
          if (!definition) continue
          const source: EntityRef = {
            instanceId: minion.instanceId,
            kind: 'minion',
            participantId: player.participantId,
            zone: 'board',
            cardId: minion.cardId
          }
          for (const [index, block] of definition.effects.entries()) {
            if (block.trigger !== 'aura') continue
            this.runBlock(
              block,
              { ...this.frameFor(source, null, []), continuous: true },
              `aura.${source.instanceId}.${index}`
            )
          }
        }
        if (player.weapon) {
          const definition = cardDefinition(player.weapon.cardId)
          const source: EntityRef = {
            instanceId: player.weapon.instanceId,
            kind: 'weapon',
            participantId: player.participantId,
            zone: 'weapon',
            cardId: player.weapon.cardId
          }
          for (const [index, block] of (definition?.effects ?? []).entries()) {
            if (block.trigger !== 'aura') continue
            this.runBlock(
              block,
              { ...this.frameFor(source, null, []), continuous: true },
              `aura.${source.instanceId}.${index}`
            )
          }
        }
        for (const card of player.hand) {
          const definition = cardDefinition(card.cardId)
          if (!definition) continue
          const source: EntityRef = {
            instanceId: card.instanceId,
            kind: 'card',
            participantId: player.participantId,
            zone: 'hand',
            cardId: card.cardId
          }
          for (const [index, block] of definition.effects.entries()) {
            if (block.trigger !== 'while-in-hand' || block.event) continue
            this.runBlock(
              block,
              { ...this.frameFor(source, null, []), continuous: true },
              `while-in-hand.${source.instanceId}.${index}`
            )
          }
        }
        player.pendingCostModifiers = (player.pendingCostModifiers ?? []).filter(
          (modifier) => this.pendingCostModifierIsStored(modifier)
        )
        for (const card of player.hand) {
          const source: EntityRef = {
            instanceId: card.instanceId,
            kind: 'card',
            participantId: player.participantId,
            zone: 'hand',
            cardId: card.cardId
          }
          card.currentCost = Math.max(
            0,
            (card.currentCost ??
              card.baseCost ??
              cardDefinition(card.cardId)?.cost ??
              0) +
              this.pendingCostModifierAmount(
                card,
                player.participantId,
                this.frameFor(source, null, [])
              )
          )
        }
      }

      for (const player of this.draft.players) {
        for (const minion of player.board) {
          const previous = previousMinionHealth.get(minion.instanceId)
          if (!previous) continue
          // Removing and reapplying an aura is bookkeeping, not a new health buff.
          // Apply only the net maximum-health change so derivation cannot heal
          // damage or rescue a lethally damaged minion before the death checkpoint.
          const minimumHealth = (minion.enchantments ?? []).reduce(
            (minimum, enchantment) =>
              enchantment.continuous
                ? Math.max(minimum, enchantment.minimumHealth ?? 0)
                : minimum,
            previous.minimumHealth
          )
          minion.health = Math.max(
            minimumHealth,
            healthAfterMaximumChange(
              previous.health,
              previous.maxHealth,
              minion.maxHealth
            )
          )
          minion.damageTaken = Math.max(0, minion.maxHealth - minion.health)
        }
        // Evaluate duration conditions only after aura health bookkeeping settles.
        for (const target of [player.hero, ...player.board]) {
          for (const enchantment of target.enchantments ?? [])
            this.publishContinuousMultipliers(target, enchantment)
        }
        player.heroPower.available =
          (player.heroPower.usesThisTurn ?? 0) <
          this.heroPowerUseLimit(player.participantId)
      }
    } finally {
      this.deriving = false
      this.historyRecorder?.settle(this.draft as unknown as OpeningMatchState)
    }
  }

  private targetSelectorsFor(
    card: CardDefinition,
    frame: EffectFrame,
    choiceIndex?: number
  ): readonly Readonly<Record<string, unknown>>[] {
    const selectors: {
      selector: Readonly<Record<string, unknown>>
      path: string
      optional?: boolean
    }[] = []
    const activeEffects = card.effects.filter((block) => {
      if (!block.condition) return true
      const type = isRecord(block.condition) ? block.condition.type : undefined
      if (typeof type === 'string' && type.startsWith('target-')) return true
      return this.queries.conditionMatches(block.condition, frame)
    })
    collectTargetSelectors(activeEffects, '.effects', selectors, choiceIndex)
    const seen = new Set<string>()
    return selectors
      .map((entry) =>
        entry.optional ? { ...entry.selector, __optionalTarget: true } : entry.selector
      )
      .filter((selector) => {
        const key = JSON.stringify(selector)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
  }
  private combinedChooseOneActive(participantId: PlayerId): boolean {
    return this.player(participantId).board.some((minion) => {
      if (minion.silenced || minion.dormant) return false
      return (cardDefinition(minion.cardId)?.effects ?? []).some(
        (block) =>
          block.trigger === 'aura' &&
          (block.actions ?? []).some((action) => action.action === 'combine-choose-one')
      )
    })
  }

  private combinedChooseOneOverride(
    participantId: PlayerId,
    cardId: CardId
  ): CardId | null {
    for (const minion of this.player(participantId).board) {
      if (minion.silenced || minion.dormant) continue
      for (const block of cardDefinition(minion.cardId)?.effects ?? []) {
        if (block.trigger !== 'aura') continue
        for (const action of block.actions ?? []) {
          if (
            action.action !== 'combine-choose-one' ||
            !isRecord(action.transformOverrides)
          )
            continue
          const override = action.transformOverrides[cardId]
          if (typeof override === 'string' && CARD_CATALOG.get(override as CardId))
            return override as CardId
        }
      }
    }
    return null
  }

  private choiceCountFor(
    card: CardDefinition,
    participantId?: PlayerId,
    retainedConcealedChoice?: number
  ): number {
    if (retainedConcealedChoice !== undefined) return 0
    const options = collectChoiceOptions(card.effects)
    if (options && participantId && this.combinedChooseOneActive(participantId))
      return 0
    return options?.length ?? 0
  }

  private choiceLabelsFor(card: CardDefinition): readonly string[] {
    const options = collectChoiceOptions(card.effects) ?? []
    const authoredLabels = card.rulesText
      .replace(/^.*?Choose One\s*-\s*/i, '')
      .split(/\s*;\s*or\s+/i)
      .map((label) => label.replace(/[.;]\s*$/, '').trim())
    return options.map((option, index) => {
      if (isRecord(option)) {
        for (const key of ['label', 'name', 'text']) {
          const value = option[key]
          if (typeof value === 'string' && value.trim().length > 0) return value.trim()
        }
      }
      return authoredLabels.length === options.length && authoredLabels[index]
        ? authoredLabels[index]!
        : `Choice ${index + 1}`
    })
  }

  private choiceOptionsFor(card: CardDefinition): readonly CardChoiceOption[] {
    const options = collectChoiceOptions(card.effects) ?? []
    const labels = this.choiceLabelsFor(card)
    return options.map((option, choice) => {
      if (isRecord(option) && typeof option.presentationCardId === 'string') {
        return {
          choice,
          label: labels[choice] ?? `Choice ${choice + 1}`,
          presentationCardId: option.presentationCardId as CardId,
          presentationCost: card.cost
        }
      }
      const actions = isRecord(option) ? asArray(option.actions) : []
      const transform = actions.find(
        (action) =>
          isRecord(action) &&
          action.action === 'transform' &&
          typeof action.cardId === 'string' &&
          CARD_CATALOG.get(action.cardId as CardId)
      ) as Readonly<Record<string, unknown>> | undefined
      return {
        choice,
        label: labels[choice] ?? `Choice ${choice + 1}`,
        ...(typeof transform?.cardId === 'string'
          ? { presentationCardId: transform.cardId as CardId }
          : {})
      }
    })
  }

  private choiceTimingFor(
    card: CardDefinition,
    participantId?: PlayerId
  ): 'before-play' | 'after-placement' {
    if (card.type !== 'Minion') return 'before-play'
    const options = collectChoiceOptions(card.effects) ?? []
    if (options.length === 0) return 'before-play'
    if (participantId && this.combinedChooseOneActive(participantId))
      return 'before-play'
    const selfTransforms = options.every((option) => {
      if (!isRecord(option)) return false
      const actions = asArray(option.actions)
      return actions.some((action) => {
        if (!isRecord(action) || action.action !== 'transform') return false
        const target = isRecord(action.target) ? action.target : null
        return target?.type === 'minion' && target.selection === 'source'
      })
    })
    return selfTransforms ? 'after-placement' : 'before-play'
  }

  /** Determines whether the current effect branch is conditionally enhanced. */
  private playEffectPreview(
    card: CardDefinition,
    frame: EffectFrame
  ): CardPlayEffectPreview | null {
    const activeBlocks = card.effects.filter(
      (block) =>
        (block.trigger === 'cast' || block.trigger === 'battlecry') &&
        (!block.condition || this.queries.conditionMatches(block.condition, frame))
    )
    if (activeBlocks.length === 0) return null
    return {
      conditionallyEnhanced: activeBlocks.some((block) => {
        if (
          block.condition !== undefined &&
          this.isPositivePlayCondition(block.condition)
        )
          return true
        const actions: Readonly<Record<string, unknown>>[] = []
        collectSelectedEffectActions(block.actions, frame.choiceIndex, actions)
        if (
          actions.some((action) => {
            const amount = asRecord(action.amount)
            return (
              action.action === 'damage' &&
              amount.condition !== undefined &&
              typeof amount.thenValue === 'number' &&
              typeof amount.elseValue === 'number' &&
              amount.thenValue > amount.elseValue &&
              this.queries.conditionMatches(amount.condition, frame)
            )
          })
        )
          return true
        const branch = asRecord(block.then)
        return Boolean(
          branch.condition &&
          this.queries.conditionMatches(branch.condition, frame) &&
          this.isPositivePlayCondition(branch.condition)
        )
      })
    }
  }

  private hasResolvableSpellCastAction(
    card: CardDefinition,
    frame: EffectFrame,
    choiceIndex?: number
  ): boolean {
    if (card.type !== 'Spell') return true
    const actions: Readonly<Record<string, unknown>>[] = []
    for (const block of card.effects) {
      if (
        block.trigger !== 'cast' ||
        (block.condition && !this.queries.conditionMatches(block.condition, frame))
      )
        continue
      collectSelectedEffectActions(block.actions, choiceIndex, actions)
    }
    if (actions.length === 0) return true
    return actions.some((action) => {
      const target = isRecord(action.target) ? action.target : null
      return (
        action.allowEmptyTargets === true ||
        target?.selection !== 'random' ||
        this.legalInputCandidates(target, frame).length > 0
      )
    })
  }

  /** Complementary "otherwise" branches do not represent a conditional bonus. */
  private isPositivePlayCondition(condition: unknown): boolean {
    if (!isRecord(condition) || typeof condition.type !== 'string') return false
    return !(
      condition.type.startsWith('player-lacks-') ||
      condition.type === 'not-combo' ||
      condition.type === 'target-is-not-friendly-demon' ||
      condition.type === 'target-not-frozen'
    )
  }

  private pendingCostModifierIsStored(modifier: PendingCostModifier): boolean {
    return (
      modifier.expiresOnTurn === undefined ||
      modifier.expiresOnTurn >= this.draft.turnNumber
    )
  }

  private pendingCostModifierIsActive(modifier: PendingCostModifier): boolean {
    return (
      (modifier.startsOnTurn === undefined ||
        modifier.startsOnTurn <= this.draft.turnNumber) &&
      this.pendingCostModifierIsStored(modifier)
    )
  }

  private pendingCostModifierAmount(
    card: DraftCard,
    participantId: PlayerId,
    frame: EffectFrame
  ): number {
    const player = this.player(participantId)
    const reference: EntityRef = {
      instanceId: card.instanceId,
      kind: 'card',
      participantId,
      zone: 'hand',
      cardId: card.cardId
    }
    return (player.pendingCostModifiers ?? [])
      .filter(
        (modifier) =>
          this.pendingCostModifierIsActive(modifier) &&
          this.queries.matchesFilter(reference, modifier.filter, frame)
      )
      .reduce(
        (total, modifier) =>
          modifier.operation === 'set'
            ? modifier.amount - (card.currentCost ?? card.baseCost ?? 0)
            : total + modifier.amount,
        0
      )
  }

  private consumePendingCostModifiers(
    card: DraftCard,
    participantId: PlayerId,
    frame: EffectFrame
  ): void {
    const player = this.player(participantId)
    const reference: EntityRef = {
      instanceId: card.instanceId,
      kind: 'card',
      participantId,
      zone: 'hand',
      cardId: card.cardId
    }
    player.pendingCostModifiers = (player.pendingCostModifiers ?? []).filter(
      (modifier) =>
        !modifier.consumeOnMatch ||
        !this.queries.matchesFilter(reference, modifier.filter, frame)
    )
  }

  private playInput(
    participantId: PlayerId,
    cardInstanceId: string,
    choiceIndex?: number,
    automaticPlay = false
  ): PlayCardInput | null {
    if (!this.draft.players.some((player) => player.participantId === participantId))
      return null
    const player = this.player(participantId)
    const card = player.hand.find(
      (candidate) => candidate.instanceId === cardInstanceId
    )
    if (!card) return null
    const definition = cardDefinition(card.cardId)
    if (!definition) return null
    // The allowance belongs to the player, so every copied/generated instance
    // becomes unplayable together. Automatic casts still resolve spell-cast
    // interactions, while the action itself enforces the once-per-game guard.
    if (
      !automaticPlay &&
      definition.effects.some((block) =>
        block.actions?.some(
          (action) =>
            action.action === 'grant-extra-turn-once' &&
            action.player === 'self' &&
            (player.counters?.[`extra-turn:${String(action.counter)}`] ?? 0) > 0
        )
      )
    )
      return null
    if (
      (isMindControlSpell(definition) ||
        isDiscoverSummonSpell(definition) ||
        definition.effects.some((block) =>
          block.actions?.some(
            (action) =>
              action.action === 'open-nether-portal' ||
              action.action === 'open-underfel-rift'
          )
        )) &&
      player.board.length >= MAX_BOARD_SIZE
    )
      return null
    const requiresPosition = definition.type === 'Minion'
    const legalPositions =
      requiresPosition && player.board.length < MAX_BOARD_SIZE
        ? Array.from({ length: player.board.length + 1 }, (_, index) => index)
        : []
    const retainedConcealedChoice = card.concealedDeathrattleChoice
    const choiceCount = this.choiceCountFor(
      definition,
      participantId,
      retainedConcealedChoice
    )
    const choiceOptions =
      retainedConcealedChoice === undefined ? this.choiceOptionsFor(definition) : []
    const choiceTiming = this.choiceTimingFor(definition, participantId)
    if (
      choiceIndex !== undefined &&
      (!Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex >= choiceCount)
    )
      return null
    const selectedChoice =
      retainedConcealedChoice ??
      (choiceCount > 0
        ? (choiceIndex ?? 0)
        : collectChoiceOptions(definition.effects)?.length &&
            this.combinedChooseOneActive(participantId)
          ? -1
          : undefined)
    const source: EntityRef = {
      instanceId: card.instanceId,
      kind: 'card',
      participantId,
      zone: 'hand',
      cardId: card.cardId
    }
    // Play-time conditions resolve after the source has left the hand. Minions
    // and weapons have also entered their play zones by then, so condition
    // previews and conditional target discovery must evaluate that projected state.
    const targetFrame = {
      ...this.frameFor(source, null, []),
      choiceIndex: selectedChoice,
      prospectiveCardPlay: true
    }
    if (
      definition.playCondition &&
      !this.queries.conditionMatches(definition.playCondition, targetFrame)
    )
      return null
    if (!this.hasResolvableSpellCastAction(definition, targetFrame, selectedChoice)) {
      return null
    }
    const discoveredTargetSelectors = this.targetSelectorsFor(
      definition,
      targetFrame,
      selectedChoice
    )
    const targetSelectors = discoveredTargetSelectors.filter((selector) =>
      selector.__optionalTarget === true
        ? this.legalInputCandidates(selector, targetFrame).length > 0
        : true
    )
    const legalTargetOptions = targetSelectors.map((selector) =>
      this.legalInputCandidates(selector, targetFrame)
        .map((candidate) => publicTarget(candidate))
        .filter((candidate): candidate is CardPlayTargetRef => candidate !== null)
    )
    const targetSelectionRandomized =
      this.targetRandomizerCount() > 0 && targetSelectors.length > 0
    // Hearthstone targeted Battlecries cannot target the minion being played.
    // If any required target has no eligible board entity, the minion still
    // enters play and its target-dependent Battlecry actions resolve as no-ops.
    const skipTargetedBattlecry =
      definition.type === 'Minion' &&
      targetSelectors.length > 0 &&
      (targetSelectionRandomized
        ? !this.hasLegalTargetAssignment(targetSelectors, targetFrame)
        : legalTargetOptions.some((options) => options.length === 0))
    return {
      participantId,
      cardInstanceId,
      cardId: card.cardId,
      currentCost: cardPaymentCost(
        definition,
        player,
        card.currentCost ?? card.baseCost ?? definition.cost
      ),
      requiresPosition,
      legalPositions,
      targetSelectors:
        skipTargetedBattlecry || targetSelectionRandomized ? [] : targetSelectors,
      legalTargetOptions:
        skipTargetedBattlecry || targetSelectionRandomized ? [] : legalTargetOptions,
      ...(targetSelectionRandomized && !skipTargetedBattlecry
        ? {
            randomizedTargetSelectors: targetSelectors,
            targetSelectionRandomized: true
          }
        : {}),
      skipTargetedBattlecry,
      choiceCount,
      legalChoices: Array.from({ length: choiceCount }, (_, index) => index),
      choiceOptions,
      choiceTiming,
      effectPreview: this.playEffectPreview(definition, targetFrame),
      battlecryConditions: definition.effects.flatMap((block, effectIndex) =>
        isBattlecryBlock(block) && block.condition
          ? [
              this.queries.previewHandCondition(
                block.condition,
                targetFrame,
                effectIndex
              )
            ]
          : []
      )
    }
  }

  getPlayInput(
    participantId: PlayerId,
    cardInstanceId: string,
    choice?: number
  ): PlayCardInput | null {
    return this.playInput(participantId, cardInstanceId, choice)
  }

  private isEnemyStealthed(target: EntityRef, controllerId: PlayerId): boolean {
    return target.participantId !== controllerId && this.hasKeyword(target, 'stealth')
  }

  private legalInputCandidates(
    selectorValue: Readonly<Record<string, unknown>>,
    frame: EffectFrame
  ): readonly EntityRef[] {
    const position = selectorValue.position
    const preservesPositionRange =
      position === 'top' ||
      position === 'bottom' ||
      position === 'first' ||
      position === 'last'
    const selector = {
      ...selectorValue,
      selection: 'all',
      count: preservesPositionRange ? selectorValue.count : undefined,
      preserve: undefined
    }
    const candidates = this.queries
      .selectorCandidates(selector, frame)
      .filter((candidate) => !this.isEnemyStealthed(candidate, frame.controllerId))
    if (!this.sourceIsSpell(frame)) return candidates
    return candidates.filter(
      (candidate) =>
        !this.hasKeyword(candidate, 'immune') &&
        !this.hasKeyword(candidate, 'spell-immune')
    )
  }

  private targetRandomizerCount(): number {
    return this.draft.players.reduce(
      (total, player) =>
        total +
        player.board.reduce((playerTotal, minion) => {
          if (minion.silenced || minion.dormant) return playerTotal
          const definition = cardDefinition(minion.cardId)
          const auraCount = (definition?.effects ?? [])
            .filter((block) => block.trigger === 'aura')
            .reduce(
              (count, block) =>
                count +
                (block.actions ?? []).filter(
                  (action) => action.action === 'randomize-targets'
                ).length,
              0
            )
          return playerTotal + auraCount
        }, 0),
      0
    )
  }

  private chooseRandomTarget<T>(
    candidates: readonly T[],
    randomizerCount = this.targetRandomizerCount()
  ): T | null {
    if (candidates.length === 0) return null
    let selected: T | null = null
    for (let index = 0; index < Math.max(1, randomizerCount); index += 1)
      selected = candidates[Math.floor(this.rng.next() * candidates.length)] ?? null
    return selected
  }

  private randomTargetAssignment(
    selectors: readonly Readonly<Record<string, unknown>>[],
    frame: EffectFrame
  ): readonly EntityRef[] | null {
    const candidatesBySelector = selectors.map((selector) =>
      this.legalInputCandidates(selector, frame)
    )
    if (candidatesBySelector.some((candidates) => candidates.length === 0)) return null

    const randomAssignment = (): readonly EntityRef[] | null => {
      const selected: EntityRef[] = []
      const used = new Set<string>()
      const visit = (index: number): boolean => {
        if (index >= candidatesBySelector.length) return true
        const candidates = [...(candidatesBySelector[index] ?? [])]
        for (let cursor = candidates.length - 1; cursor > 0; cursor -= 1) {
          const swapIndex = Math.floor(this.rng.next() * (cursor + 1))
          ;[candidates[cursor], candidates[swapIndex]] = [
            candidates[swapIndex]!,
            candidates[cursor]!
          ]
        }
        for (const candidate of candidates) {
          const key = entityKey(candidate)
          if (used.has(key)) continue
          used.add(key)
          selected.push(candidate)
          if (visit(index + 1)) return true
          selected.pop()
          used.delete(key)
        }
        return false
      }
      return visit(0) ? [...selected] : null
    }

    let selected: readonly EntityRef[] | null = null
    for (let index = 0; index < Math.max(1, this.targetRandomizerCount()); index += 1) {
      selected = randomAssignment()
      if (!selected) return null
    }
    return selected
  }

  private hasLegalTargetAssignment(
    selectors: readonly Readonly<Record<string, unknown>>[],
    frame: EffectFrame
  ): boolean {
    const candidates = selectors.map((selector) =>
      this.legalInputCandidates(selector, frame)
    )
    const visit = (index: number, used: ReadonlySet<string>): boolean => {
      if (index >= candidates.length) return true
      for (const candidate of candidates[index] ?? []) {
        const key = entityKey(candidate)
        if (used.has(key)) continue
        const next = new Set(used)
        next.add(key)
        if (visit(index + 1, next)) return true
      }
      return false
    }
    return visit(0, new Set())
  }

  private heroPowerTargetCandidates(
    participantId: PlayerId,
    targeting: string
  ): readonly EntityRef[] {
    return this.allEntities().filter((target) => {
      const isFriendlyMinion =
        target.kind === 'minion' && target.participantId === participantId
      const matchesTargetType =
        targeting === 'any-character'
          ? target.kind === 'hero' || target.kind === 'minion'
          : targeting === 'minion'
            ? target.kind === 'minion'
            : targeting === 'enemy-minion'
              ? target.kind === 'minion' && target.participantId !== participantId
              : targeting === 'friendly-minion'
                ? isFriendlyMinion
                : targeting === 'friendly-beast'
                  ? isFriendlyMinion && cardHasTribe(this.entityCard(target), 'Beast')
                  : false
      return (
        matchesTargetType &&
        this.liveCombatTarget(target) &&
        !this.isEnemyStealthed(target, participantId) &&
        !this.hasKeyword(target, 'immune') &&
        !this.hasKeyword(target, 'spell-immune')
      )
    })
  }

  getAttackLegality(
    participantId: PlayerId
  ): Pick<MatchLegality, 'legalAttackerInstanceIds' | 'legalAttackTargets'> {
    const player = this.draft.players.find(
      (candidate) => candidate.participantId === participantId
    )
    if (!player) return { legalAttackerInstanceIds: [], legalAttackTargets: {} }

    const active =
      this.draft.phase === 'turns' && this.draft.activePlayerId === participantId
    const legalAttackerInstanceIds = active
      ? player.board
          .filter((minion) => {
            const keywords = effectiveBoardMinionKeywords(minion, this.draft.turnNumber)
            const frozen = (minion.frozenUntilTurn ?? -1) >= this.draft.turnNumber
            const attacks = boardMinionAttacksUsed(minion, this.draft.turnNumber)
            const maximum =
              minion.maxAttacksPerTurn ??
              (keywords.includes('mega-windfury')
                ? 4
                : keywords.includes('windfury')
                  ? 2
                  : 1)
            const hero = player.hero
            const heroHasAttacked =
              (hero.attacksUsedThisTurn ??
                (hero.lastAttackedOnTurn === this.draft.turnNumber ? 1 : 0)) > 0
            return (
              !minion.dormant &&
              minion.health > 0 &&
              minion.attack > 0 &&
              !keywords.includes('cannot-attack') &&
              (!keywords.includes('requires-hero-attack-this-turn') ||
                heroHasAttacked) &&
              !frozen &&
              (keywords.includes('charge') ||
                keywords.includes('rush') ||
                !hasBoardMinionEntryExhaustion(minion, this.draft.turnNumber)) &&
              attacks < maximum + (minion.extraAttacksThisTurn ?? 0)
            )
          })
          .map((minion) => minion.instanceId)
      : []

    const legalAttackTargets: Record<string, AttackCharacterRef[]> = {}
    if (active) {
      const opponent = this.queries.otherPlayer(participantId)
      const opponentPlayer = this.player(opponent)
      const taunts = opponentPlayer.board.filter((minion) => {
        const ref: EntityRef = {
          instanceId: minion.instanceId,
          kind: 'minion',
          participantId: opponent,
          zone: 'board',
          cardId: minion.cardId
        }
        return (
          this.liveCombatTarget(ref) &&
          this.hasKeyword(ref, 'taunt') &&
          !this.hasKeyword(ref, 'stealth') &&
          !this.hasKeyword(ref, 'immune')
        )
      })
      const opponentHero: EntityRef = {
        instanceId: `${opponent}:hero`,
        kind: 'hero',
        participantId: opponent,
        zone: 'hero'
      }
      const defenders: AttackCharacterRef[] =
        taunts.length > 0
          ? taunts.map((minion) => ({
              kind: 'minion' as const,
              instanceId: minion.instanceId
            }))
          : [
              ...(!this.hasKeyword(opponentHero, 'immune')
                ? [{ kind: 'hero' as const }]
                : []),
              ...opponentPlayer.board
                .filter((minion) => {
                  const ref: EntityRef = {
                    instanceId: minion.instanceId,
                    kind: 'minion',
                    participantId: opponent,
                    zone: 'board',
                    cardId: minion.cardId
                  }
                  return (
                    this.liveCombatTarget(ref) &&
                    !this.hasKeyword(ref, 'stealth') &&
                    !this.hasKeyword(ref, 'immune')
                  )
                })
                .map((minion) => ({
                  kind: 'minion' as const,
                  instanceId: minion.instanceId
                }))
            ]
      for (const attacker of legalAttackerInstanceIds) {
        const ref: EntityRef = {
          instanceId: attacker,
          kind: 'minion',
          participantId,
          zone: 'board'
        }
        const targets = defenders.filter(
          (defender) => defender.kind !== 'hero' || this.combatCanAttackHeroes(ref)
        )
        if (targets.length > 0) legalAttackTargets[attacker] = targets
      }
      const heroRef: EntityRef = {
        instanceId: `${participantId}:hero`,
        kind: 'hero',
        participantId,
        zone: 'hero'
      }
      if (this.combatCanAttack(heroRef)) {
        const heroTargets = defenders.filter(
          (defender) => defender.kind !== 'hero' || this.combatCanAttackHeroes(heroRef)
        )
        if (heroTargets.length > 0)
          legalAttackTargets[`${participantId}:hero`] = heroTargets
      }
    }

    return { legalAttackerInstanceIds, legalAttackTargets }
  }

  getMatchLegality(participantId: PlayerId): MatchLegality {
    if (!this.draft.players.some((player) => player.participantId === participantId)) {
      return {
        canEndTurn: false,
        playableCardInstanceIds: [],
        tradeableCardInstanceIds: [],
        legalAttackerInstanceIds: [],
        legalAttackTargets: {},
        legalHeroPower: false,
        legalHeroPowerTargets: [],
        legalTargets: {}
      }
    }
    const player = this.player(participantId)
    const active =
      this.draft.phase === 'turns' && this.draft.activePlayerId === participantId
    const targetSelectionRandomized = this.targetRandomizerCount() > 0
    const playableCardInstanceIds = active
      ? player.hand
          .filter((card) => {
            const definition = cardDefinition(card.cardId)
            if (!definition) return false
            const cardCost = card.currentCost ?? card.baseCost ?? definition.cost
            if (!canPayCardCost(definition, player, cardCost)) return false
            if (definition.type === 'Minion' && player.board.length >= MAX_BOARD_SIZE)
              return false
            if (definition.type === 'Spell' && definition.keywords.includes('secret')) {
              if (
                (player.secrets ?? []).some((secret) => secret.cardId === card.cardId)
              )
                return false
            }
            const input = this.playInput(participantId, card.instanceId)
            if (!input) return false
            const source: EntityRef = {
              instanceId: card.instanceId,
              kind: 'card',
              participantId,
              zone: 'hand',
              cardId: card.cardId
            }
            const inputs =
              input.choiceCount > 0
                ? input.legalChoices
                    .map((choice) =>
                      this.playInput(participantId, card.instanceId, choice)
                    )
                    .filter(
                      (candidate): candidate is PlayCardInput => candidate !== null
                    )
                : [input]
            const frame = this.frameFor(source, null, [])
            return inputs.some((candidate) =>
              this.hasLegalTargetAssignment(
                candidate.skipTargetedBattlecry
                  ? []
                  : (candidate.randomizedTargetSelectors ?? candidate.targetSelectors),
                frame
              )
            )
          })
          .map((card) => card.instanceId)
      : []
    const { legalAttackerInstanceIds, legalAttackTargets } =
      this.getAttackLegality(participantId)
    const legalTargets: Record<string, readonly CardPlayTargetRef[]> = {}
    for (const card of player.hand) {
      const input = this.playInput(participantId, card.instanceId)
      if (!input) continue
      const source: EntityRef = {
        instanceId: card.instanceId,
        kind: 'card',
        participantId,
        zone: 'hand',
        cardId: card.cardId
      }
      const frame = this.frameFor(source, null, [])
      const inputs =
        input.choiceCount > 0
          ? input.legalChoices
              .map((choice) => this.playInput(participantId, card.instanceId, choice))
              .filter((candidate): candidate is PlayCardInput => candidate !== null)
          : [input]
      const seenTargets = new Set<string>()
      legalTargets[card.instanceId] = inputs.flatMap((candidate) =>
        candidate.targetSelectors.flatMap((selector) =>
          this.legalInputCandidates(selector, frame)
            .map((target) => publicTarget(target))
            .filter((target): target is CardPlayTargetRef => target !== null)
            .filter((target) => {
              const key = `${target.kind}:${target.kind === 'hero' ? target.participantId : target.instanceId}`
              if (seenTargets.has(key)) return false
              seenTargets.add(key)
              return true
            })
        )
      )
    }
    const power = HERO_POWER_CATALOG.get(player.heroPower.id)
    const effectiveTargeting =
      player.heroPower.targetingGranted ?? power?.targeting ?? 'none'
    const legalHeroPowerTargetEntities = this.heroPowerTargetCandidates(
      participantId,
      effectiveTargeting
    )
    const legalHeroPowerTargets: HeroPowerTargetRef[] =
      legalHeroPowerTargetEntities.map((target) =>
        target.kind === 'hero'
          ? { kind: 'hero', participantId: target.participantId }
          : {
              kind: 'minion',
              participantId: target.participantId,
              instanceId: target.instanceId
            }
      )
    const heroPowerBoardAvailable =
      power?.effect.kind === 'summon' ||
      power?.effect.kind === 'summon-random-totem' ||
      power?.effect.kind === 'summon-horseman-and-destroy-if-complete'
        ? player.board.length < MAX_BOARD_SIZE
        : true
    const heroPowerTotemAvailable =
      power?.effect.kind === 'summon-random-totem'
        ? power.effect.cardIds.some(
            (cardId) => !player.board.some((minion) => minion.cardId === cardId)
          )
        : true
    const heroPowerHorsemanAvailable =
      power?.effect.kind === 'summon-horseman-and-destroy-if-complete'
        ? power.effect.cardIds.some(
            (cardId) => !player.board.some((minion) => minion.cardId === cardId)
          )
        : true
    const heroPowerUsesAvailable =
      (player.heroPower.usesThisTurn ?? 0) < this.heroPowerUseLimit(participantId)
    const hasLegalHeroPowerTarget = legalHeroPowerTargetEntities.length > 0
    const heroPowerTargetSelectionRandomized =
      targetSelectionRandomized && effectiveTargeting !== 'none'
    const legalHeroPower =
      active &&
      player.heroPower.available &&
      heroPowerUsesAvailable &&
      player.heroPower.cost <= player.mana.available &&
      heroPowerBoardAvailable &&
      heroPowerTotemAvailable &&
      heroPowerHorsemanAvailable &&
      (effectiveTargeting === 'none' || hasLegalHeroPowerTarget)
    return {
      canEndTurn: active,
      activatableBoardObjectInstanceIds:
        active &&
        !this.initialState.pendingResolution &&
        !this.draft.pendingDiscover &&
        !this.draft.pendingCardChoice &&
        player.hand.length > 0 &&
        player.board.length < MAX_BOARD_SIZE
          ? player.board
              .filter(
                (entity) =>
                  entity.boardObject === 'underfel-rift' &&
                  entity.boardObjectLastUsedOnTurn !== this.draft.turnNumber
              )
              .map((entity) => entity.instanceId)
          : [],
      playableCardInstanceIds,
      tradeableCardInstanceIds: this.tradeableCards(participantId),
      legalAttackerInstanceIds,
      legalAttackTargets,
      legalHeroPower,
      legalHeroPowerTargets: heroPowerTargetSelectionRandomized
        ? []
        : legalHeroPowerTargets,
      targetSelectionRandomized,
      legalTargets
    }
  }

  getEffectTrace(): readonly EffectTraceEntry[] {
    return copyPlainArray(this.trace)
  }

  private validatePlayInput(options: EffectRuntimeOptions): {
    readonly card: DraftCard
    readonly definition: CardDefinition
    readonly source: EntityRef
    readonly chosenTargets: readonly EntityRef[]
    readonly input: PlayCardInput
  } {
    if (this.draft.phase !== 'turns')
      throw new ResolutionInputError('resolution-failed', 'Turns have not started yet.')
    if (this.draft.activePlayerId !== options.participantId)
      throw new ResolutionInputError(
        'wrong-controller',
        'Only the active participant can play a card.'
      )
    const player = this.player(options.participantId)
    const card = player.hand.find(
      (candidate) => candidate.instanceId === options.cardInstanceId
    ) as DraftCard | undefined
    if (!card)
      throw new ResolutionInputError(
        'stale-target',
        'The selected card is no longer in the player hand.'
      )
    const definition = cardDefinition(card.cardId)
    if (!definition)
      throw new ResolutionInputError('stale-target', `Unknown card ${card.cardId}.`)
    const report = inspectCardCapabilities(definition, runtimeCapabilityKeys())
    if (!report.supported) throw new UnsupportedEffectCapabilityError(report)
    if (
      (isMindControlSpell(definition) ||
        isDiscoverSummonSpell(definition) ||
        definition.effects.some((block) =>
          block.actions?.some(
            (action) =>
              action.action === 'open-nether-portal' ||
              action.action === 'open-underfel-rift'
          )
        )) &&
      player.board.length >= MAX_BOARD_SIZE
    )
      throw new ResolutionInputError('board-full', 'The board is full.')
    const choiceCount = this.choiceCountFor(definition, options.participantId)
    const choiceTiming = this.choiceTimingFor(definition, options.participantId)
    if (choiceCount > 0) {
      if (
        options.choice === undefined &&
        !(options.deferChoice === true && choiceTiming === 'after-placement')
      )
        throw new ResolutionInputError('missing-input', 'The card requires a choice.')
      if (
        options.choice !== undefined &&
        (!Number.isInteger(options.choice) ||
          options.choice < 0 ||
          options.choice >= choiceCount)
      )
        throw new ResolutionInputError('extra-input', 'The selected choice is invalid.')
    } else if (options.choice !== undefined) {
      throw new ResolutionInputError(
        'extra-input',
        'This card does not require a choice.'
      )
    }
    const input = this.playInput(
      options.participantId,
      options.cardInstanceId,
      options.choice
    )
    if (!input)
      throw new ResolutionInputError(
        'stale-target',
        'The selected card is no longer playable.'
      )
    const currentCost = input.currentCost
    if (definition.type === 'Minion' && player.board.length >= MAX_BOARD_SIZE)
      throw new ResolutionInputError('board-full', 'The board is full.')
    if (definition.keywords.includes('secret')) {
      if ((player.secrets ?? []).some((secret) => secret.cardId === card.cardId))
        throw new ResolutionInputError(
          'resolution-failed',
          'A copy of that secret is already active.'
        )
    }
    const paysWithHealth = cardCostResource(definition, player) === 'health'
    if (!canPayCardCost(definition, player, currentCost))
      throw new ResolutionInputError(
        'insufficient-mana',
        cardCostResource(definition, player) === 'opponent-health'
          ? 'Only cards costing 10 or less can be paid with opponent Health.'
          : paysWithHealth
            ? 'Not enough Health to play that card.'
            : 'Not enough mana to play that card.'
      )
    if (definition.type === 'Minion') {
      if (options.position === undefined)
        throw new ResolutionInputError(
          'missing-input',
          'A minion play requires a board position.'
        )
      if (!input.legalPositions.includes(options.position))
        throw new ResolutionInputError(
          'invalid-position',
          'The minion position is invalid.'
        )
    } else if (options.position !== undefined) {
      throw new ResolutionInputError(
        'extra-input',
        'Only minion plays accept a board position.'
      )
    }
    const source: EntityRef = {
      instanceId: card.instanceId,
      kind: 'card',
      participantId: options.participantId,
      zone: 'hand',
      cardId: card.cardId
    }
    const effectiveChoice =
      options.choice ??
      (collectChoiceOptions(definition.effects)?.length &&
      this.combinedChooseOneActive(options.participantId)
        ? -1
        : undefined)
    const selectors = input.randomizedTargetSelectors ?? input.targetSelectors
    const targets = input.randomizedTargetSelectors
      ? (
          this.randomTargetAssignment(selectors, {
            ...this.frameFor(source, null, []),
            choiceIndex: effectiveChoice,
            prospectiveCardPlay: true
          }) ?? []
        )
          .map((target) => publicTarget(target))
          .filter((target): target is CardPlayTargetRef => target !== null)
      : (options.targets ?? [])
    if (
      new Set(
        targets.map(
          (target) =>
            `${target.kind}:${target.kind === 'hero' ? target.participantId : target.instanceId}`
        )
      ).size !== targets.length
    ) {
      throw new ResolutionInputError(
        'duplicate-target',
        'A target cannot be selected twice.'
      )
    }
    if (targets.length < selectors.length)
      throw new ResolutionInputError(
        'missing-input',
        'The card is missing one or more targets.'
      )
    if (targets.length > selectors.length)
      throw new ResolutionInputError(
        'extra-input',
        'The card received more targets than it requires.'
      )
    const chosenTargets: EntityRef[] = []
    for (let index = 0; index < selectors.length; index += 1) {
      const requested = targets[index]
      if (!requested)
        throw new ResolutionInputError('missing-input', 'A target is missing.')
      const current = findRequestedTarget(this, requested)
      if (!current) {
        const requestedId =
          requested.kind === 'hero'
            ? `${requested.participantId}:hero`
            : requested.instanceId
        const located = this.findEntity(requestedId)
        if (located && located.participantId !== requested.participantId)
          throw new ResolutionInputError(
            'wrong-controller',
            'A selected target is controlled by the wrong participant.'
          )
        if (located)
          throw new ResolutionInputError(
            'wrong-zone',
            'A selected target is no longer in the required zone.'
          )
        throw new ResolutionInputError(
          'stale-target',
          'A selected target is no longer present.'
        )
      }
      const targetFrame = {
        ...this.frameFor(source, null, [current]),
        choiceIndex: effectiveChoice
      }
      const expectedController = this.queries.relativeController(
        asRecord(selectors[index]).controller,
        targetFrame
      )
      if (expectedController && expectedController !== current.participantId)
        throw new ResolutionInputError(
          'wrong-controller',
          'A selected target is controlled by the wrong participant.'
        )
      if (
        !this.queries
          .select(selectors[index], targetFrame)
          .some((candidate) => entityKey(candidate) === entityKey(current))
      ) {
        throw new ResolutionInputError(
          'illegal-target',
          'A selected target does not satisfy the card selector.'
        )
      }
      if (this.isEnemyStealthed(current, targetFrame.controllerId)) {
        throw new ResolutionInputError(
          'illegal-target',
          'An enemy in Stealth cannot be targeted.'
        )
      }
      if (
        this.sourceIsSpell(targetFrame) &&
        (this.hasKeyword(current, 'immune') || this.hasKeyword(current, 'spell-immune'))
      ) {
        throw new ResolutionInputError(
          'immune-target',
          'The selected target is immune to this spell.'
        )
      }
      chosenTargets.push(current)
    }
    return { card, definition, source, chosenTargets, input }
  }

  private heroTriggerMultiplier(participantId: PlayerId, trigger: CardTrigger): number {
    return Math.max(
      1,
      ...(this.player(participantId).hero.enchantments ?? [])
        .filter(
          (enchantment) =>
            (enchantment.startsOnTurn === undefined ||
              enchantment.startsOnTurn <= this.draft.turnNumber) &&
            (enchantment.expiresOnTurn === undefined ||
              enchantment.expiresOnTurn >= this.draft.turnNumber)
        )
        .map((enchantment) =>
          Math.floor(enchantment.triggerMultipliers?.[trigger] ?? 1)
        )
    )
  }

  private runCardBlocks(
    card: CardDefinition,
    trigger: CardTrigger,
    frame: EffectFrame,
    path: string,
    skipChoice = false
  ): void {
    const minionRepetitions =
      trigger === 'battlecry' && frame.source.kind === 'minion'
        ? Math.max(
            1,
            Math.floor(
              this.currentMinion(frame.source)?.triggerMultipliers?.battlecry ?? 1
            )
          )
        : 1
    const heroRepetitions =
      trigger === 'battlecry'
        ? this.heroTriggerMultiplier(frame.controllerId, trigger)
        : 1
    const repetitions = Math.max(minionRepetitions, heroRepetitions)
    let announcedRepetition = -1
    for (const [index, block] of card.effects.entries()) {
      if (block.trigger !== trigger || (skipChoice && block.choice)) continue
      const battlecry = isBattlecryBlock(block)
      const blockRepetitions = battlecry ? repetitions : 1
      // Repeated Battlecries share a death checkpoint: a second stat swap can
      // restore a zero-Health target before it leaves the board.
      this.withEffectPhase(() => {
        for (let repetition = 0; repetition < blockRepetitions; repetition += 1) {
          // Announce each repetition pass once (on its first matching block) so
          // the presentation layer can play the Battlecry banner before the
          // visible trigger resolves.
          if (
            battlecry &&
            frame.source.kind === 'minion' &&
            repetition > announcedRepetition &&
            !(
              repetition > 0 &&
              block.actions?.some((action) => action.action === 'choose-effect')
            )
          ) {
            announcedRepetition = repetition
            this.emitBattlecryRepetitionStarted(frame, repetition, repetitions)
          }
          frame.battlecryRepetition = battlecry
            ? { repetition, repetitions }
            : undefined
          this.runBlock(
            block,
            frame,
            `${path}.${trigger}[${index}].repeat[${repetition}]`
          )
        }
      })
      this.processDeaths()
    }
  }

  /**
   * Emits the presentation boundary event that gates a Battlecry trigger behind
   * its banner animation. Skipped when the minion is no longer on the board.
   */
  private emitBattlecryRepetitionStarted(
    frame: EffectFrame,
    repetition: number,
    repetitions: number
  ): void {
    if (frame.source.kind !== 'minion') return
    const minion = this.player(frame.controllerId).board.find(
      (candidate) => candidate.instanceId === frame.source.instanceId
    )
    if (!minion) return
    this.events.push({
      type: 'battlecry-repetition-started',
      participantId: frame.controllerId,
      minion: clonePlain(minion) as BoardMinion,
      repetition,
      repetitions
    } satisfies BattlecryRepetitionStartedEvent)
  }

  private emitCardPlayedSemantic(
    source: EntityRef,
    target: EntityRef,
    card: DraftCard,
    type: CardEventType,
    kind: SemanticEvent['kind'] = 'play',
    metadata: Pick<
      SemanticEvent,
      'minionCountBeforePlay' | 'spellTargets' | 'playedFromHand'
    > = {}
  ): SemanticEvent {
    const event = this.emitSemantic({
      type,
      source,
      target,
      controllerId: source.participantId,
      targetControllerId: target.participantId,
      cardId: card.cardId,
      cardInstanceId: card.instanceId,
      card,
      kind,
      ...metadata
    })
    if (type === 'card-played' && kind === 'play') {
      const player = this.player(source.participantId)
      const power = HERO_POWER_CATALOG.get(player.heroPower.id)
      if (power?.effect.kind === 'damage-and-refresh-after-card') {
        player.heroPower.available = true
        player.heroPower.usesThisTurn = 0
        delete player.heroPower.disabledThisTurn
      }
    }
    return event
  }

  private resolutionFailure(error: unknown): EffectResolutionFailure {
    this.rng.restore(this.rngSnapshot)
    const diagnostic: ResolutionDiagnostic =
      error instanceof UnsupportedEffectCapabilityError
        ? {
            code: 'unsupported-capability',
            message: error.message,
            sourceCardId: error.report.cardId as CardId,
            actionPath: error.report.capabilities[0]?.path ?? 'resolution',
            recentQueue: this.resolutionQueue.recent
          }
        : error instanceof ResolutionBudgetError
          ? {
              code: 'resolution-budget-exhausted',
              message: error.message,
              sourceCardId: error.frame?.sourceCardId ?? null,
              actionPath: error.frame?.actionPath ?? 'resolution',
              recentQueue: this.resolutionQueue.recent
            }
          : {
              code: 'resolution-failed',
              message: error instanceof Error ? error.message : 'Resolution failed.',
              sourceCardId: this.activeFrame?.sourceCardId ?? null,
              actionPath:
                error instanceof ResolutionInputError ? error.actionPath : 'resolution',
              recentQueue: this.resolutionQueue.recent
            }
    const code =
      error instanceof ResolutionInputError
        ? error.code
        : error instanceof UnsupportedEffectCapabilityError
          ? 'unsupported-effect'
          : error instanceof ResolutionBudgetError
            ? 'resolution-budget-exhausted'
            : 'resolution-failed'
    return {
      accepted: false,
      code,
      message: diagnostic.message,
      // The draft is intentionally disposable. Returning a derived view of it
      // here would leak partially resolved state after an unexpected failure.
      // Return the same derived shape exposed by `getState()`, while deriving
      // from a fresh copy of the original state so no failed action can leak
      // draft mutations into the rollback result.
      state: new EffectRuntime(this.initialState).getDerivedState(),
      events: [],
      trace: [],
      nextEntityOrdinal: this.initialState.nextEntityOrdinal ?? this.nextEntityOrdinal,
      triggerEvents: [],
      diagnostic
    }
  }

  private commitResolution(): OpeningMatchState {
    this.step('checkpoint.commit', 'checkpoint')
    // Choices can span several dispatches. Carry the after-play phase until
    // the last choice resolves, including after restoring a checkpoint.
    const afterCardPlays = [
      ...(this.initialState.pendingDiscover?.afterCardPlays ?? []),
      ...(this.initialState.pendingCardChoice?.afterCardPlays ?? [])
    ]
    for (const pending of afterCardPlays) {
      this.finishCardPlay(pending.participantId, pending.card)
    }
    this.recomputeContinuousEffects()
    this.resolveFourHorsemen()
    const nextState = clonePlain(this.draft) as unknown as DraftState
    nextState.revision = this.draft.revision + 1
    nextState.pendingResolution = false
    nextState.nextEntityOrdinal = this.nextEntityOrdinal
    if (this.recordTrace)
      nextState.effectTrace = [...(this.initialState.effectTrace ?? []), ...this.trace]
    else delete nextState.effectTrace
    const defeated = nextState.players.filter((player) => player.hero.health <= 0)
    if (defeated.length > 0) {
      if (defeated.length === nextState.players.length) {
        this.step('checkpoint.match-end', 'match-end')
        nextState.phase = 'ended'
        nextState.activePlayerId = null
        nextState.winnerId = null
        nextState.loserId = null
        this.events.push({
          type: 'match-ended',
          winnerId: null,
          loserId: null,
          reason: 'simultaneous-hero-lethal'
        })
      } else {
        const defeatedIds = new Set(defeated.map((player) => player.participantId))
        const winner =
          nextState.players.find((player) => !defeatedIds.has(player.participantId)) ??
          nextState.players.find(
            (player) => player.participantId === this.draft.activePlayerId
          )
        const loser =
          defeated.find((player) => player.participantId !== winner?.participantId) ??
          defeated[0]
        if (winner && loser) {
          this.step('checkpoint.match-end', 'match-end')
          nextState.phase = 'ended'
          nextState.activePlayerId = null
          nextState.winnerId = winner.participantId
          nextState.loserId = loser.participantId
          this.events.push({
            type: 'match-ended',
            winnerId: winner.participantId,
            loserId: loser.participantId,
            reason: 'hero-health-depleted'
          })
        }
      }
    }
    assertOpeningMatchInvariants(nextState as unknown as OpeningMatchState)
    return nextState as unknown as OpeningMatchState
  }

  private attackEntity(
    participantId: PlayerId,
    value: AttackCharacterRef,
    code: 'invalid-attacker' | 'invalid-target'
  ): EntityRef {
    const instanceId =
      value.kind === 'hero' ? `${participantId}:hero` : value.instanceId
    const entity = this.findEntity(instanceId, participantId)
    if (
      !entity ||
      entity.participantId !== participantId ||
      entity.kind !== value.kind ||
      (entity.kind === 'minion' && entity.zone !== 'board')
    ) {
      throw new ResolutionInputError(
        code,
        code === 'invalid-attacker'
          ? 'The selected attacker is not in play.'
          : 'The selected target is not in play.'
      )
    }
    return entity
  }

  private combatAttack(ref: EntityRef): number {
    if (ref.kind === 'hero') {
      const player = this.player(ref.participantId)
      return Math.max(0, player.hero.attack + (player.weapon?.attack ?? 0))
    }
    return Math.max(0, this.readAttack(ref))
  }

  private combatAttackLimit(ref: EntityRef): number {
    if (ref.kind === 'hero') {
      const hero = this.player(ref.participantId).hero
      const keywords = new Set(hero.keywords ?? [])
      return (
        hero.maxAttacksPerTurn ??
        (keywords.has('mega-windfury') ? 4 : keywords.has('windfury') ? 2 : 1)
      )
    }
    if (ref.kind === 'minion') {
      const minion = this.currentMinion(ref)
      if (!minion) return 0
      const keywords = effectiveBoardMinionKeywords(minion, this.draft.turnNumber)
      return (
        (minion.maxAttacksPerTurn ??
          (keywords.includes('mega-windfury')
            ? 4
            : keywords.includes('windfury')
              ? 2
              : 1)) + (minion.extraAttacksThisTurn ?? 0)
      )
    }
    return 0
  }

  private legalAttackTargetEntities(attacker: EntityRef): readonly EntityRef[] {
    const defenderOwner = this.queries.otherPlayer(attacker.participantId)
    const opponent = this.player(defenderOwner)
    const taunts = opponent.board
      .map((minion): EntityRef => ({
        instanceId: minion.instanceId,
        kind: 'minion',
        participantId: defenderOwner,
        zone: 'board',
        cardId: minion.cardId
      }))
      .filter(
        (target) =>
          this.hasKeyword(target, 'taunt') &&
          !this.hasKeyword(target, 'stealth') &&
          !this.hasKeyword(target, 'immune')
      )
    const candidates =
      taunts.length > 0
        ? taunts
        : [
            ...(!this.hasKeyword(
              {
                instanceId: `${defenderOwner}:hero`,
                kind: 'hero',
                participantId: defenderOwner,
                zone: 'hero'
              },
              'immune'
            )
              ? [
                  {
                    instanceId: `${defenderOwner}:hero`,
                    kind: 'hero' as const,
                    participantId: defenderOwner,
                    zone: 'hero' as const
                  }
                ]
              : []),
            ...opponent.board
              .map((minion): EntityRef => ({
                instanceId: minion.instanceId,
                kind: 'minion',
                participantId: defenderOwner,
                zone: 'board',
                cardId: minion.cardId
              }))
              .filter(
                (target) =>
                  !this.hasKeyword(target, 'stealth') &&
                  !this.hasKeyword(target, 'immune')
              )
          ]
    return candidates.filter(
      (target) =>
        this.liveCombatTarget(target) &&
        (target.kind !== 'hero' || this.combatCanAttackHeroes(attacker))
    )
  }

  private combatAttacksUsed(ref: EntityRef): number {
    if (ref.kind === 'hero') {
      const hero = this.player(ref.participantId).hero
      return (
        hero.attacksUsedThisTurn ??
        (hero.lastAttackedOnTurn === this.draft.turnNumber ? 1 : 0)
      )
    }
    if (ref.kind === 'minion') {
      const minion = this.currentMinion(ref)
      return minion ? boardMinionAttacksUsed(minion, this.draft.turnNumber) : 0
    }
    return 0
  }

  private combatCanAttackHeroes(ref: EntityRef): boolean {
    if (this.hasKeyword(ref, 'cannot-attack-heroes')) return false
    if (ref.kind === 'hero') {
      const weapon = this.player(ref.participantId).weapon
      if (
        weapon &&
        (cardDefinition(weapon.cardId)?.effects ?? [])
          .filter((block) => block.trigger === 'aura')
          .flatMap((block) => block.actions ?? [])
          .some(
            (action) =>
              action.action === 'modify-hero-attacks' &&
              Array.isArray(action.forbiddenTargetTypes) &&
              action.forbiddenTargetTypes.includes('hero')
          )
      )
        return false
    }
    if (ref.kind !== 'minion') return true
    const minion = this.currentMinion(ref)
    if (!minion) return false
    const keywords = effectiveBoardMinionKeywords(minion, this.draft.turnNumber)
    return (
      !hasBoardMinionEntryExhaustion(minion, this.draft.turnNumber) ||
      !keywords.includes('rush') ||
      keywords.includes('charge')
    )
  }

  private combatCanAttack(ref: EntityRef): boolean {
    if (ref.kind !== 'hero' && ref.kind !== 'minion') return false
    if (ref.kind === 'minion' && this.currentMinion(ref)?.dormant) return false
    if (
      this.combatAttack(ref) <= 0 ||
      this.combatAttacksUsed(ref) >= this.combatAttackLimit(ref)
    )
      return false
    if (this.hasKeyword(ref, 'cannot-attack') || this.isFrozen(ref)) return false
    if (ref.kind === 'minion') {
      const minion = this.currentMinion(ref)
      if (!minion || minion.health <= 0) return false
      const keywords = effectiveBoardMinionKeywords(minion, this.draft.turnNumber)
      const hero = this.player(ref.participantId).hero
      const heroHasAttacked =
        (hero.attacksUsedThisTurn ??
          (hero.lastAttackedOnTurn === this.draft.turnNumber ? 1 : 0)) > 0
      if (keywords.includes('requires-hero-attack-this-turn') && !heroHasAttacked)
        return false
      if (
        !keywords.some((keyword) => keyword === 'charge' || keyword === 'rush') &&
        hasBoardMinionEntryExhaustion(minion, this.draft.turnNumber)
      )
        return false
    } else if (this.player(ref.participantId).hero.health <= 0) {
      return false
    }
    return true
  }

  private combatCanMakeForcedMinionAttack(ref: EntityRef): boolean {
    if (ref.kind !== 'minion') return false
    const minion = this.currentMinion(ref)
    return Boolean(
      minion &&
      minion.health > 0 &&
      !minion.dormant &&
      this.combatAttack(ref) > 0 &&
      !this.hasKeyword(ref, 'cannot-attack') &&
      (!this.hasKeyword(ref, 'requires-hero-attack-this-turn') ||
        (this.player(ref.participantId).hero.attacksUsedThisTurn ??
          (this.player(ref.participantId).hero.lastAttackedOnTurn ===
          this.draft.turnNumber
            ? 1
            : 0)) > 0) &&
      !this.isFrozen(ref)
    )
  }

  private heroPowerUseLimit(participantId: PlayerId): number {
    return heroPowerUseLimit(this.draft, participantId)
  }

  private heroPowerEffectRepeatCount(participantId: PlayerId): number {
    const repeats = this.player(participantId).board.some(
      (minion) =>
        minion.health > 0 &&
        !minion.silenced &&
        !minion.dormant &&
        (minion.controllerId ?? participantId) === participantId &&
        (cardDefinition(minion.cardId)?.effects ?? []).some(
          (block) =>
            block.trigger === 'aura' &&
            (block.actions ?? []).some(
              (action) => action.action === 'repeat-hero-power-effect'
            )
        )
    )
    // "Triggers twice" does not stack with additional copies of the aura.
    return repeats ? 2 : 1
  }

  private heroPowerDamageBonus(participantId: PlayerId): number {
    return this.player(participantId).board.reduce((total, minion) => {
      if (minion.silenced || minion.dormant) return total
      const bonus = (cardDefinition(minion.cardId)?.effects ?? [])
        .filter((block) => block.trigger === 'aura')
        .flatMap((block) => block.actions ?? [])
        .filter((action) => action.action === 'modify-hero-power-damage')
        .reduce(
          (sum, action) =>
            sum +
            (typeof action.heroPowerDamageBonus === 'number'
              ? action.heroPowerDamageBonus
              : 0),
          0
        )
      return total + bonus
    }, 0)
  }

  private heroPowerEquipAttackBonus(participantId: PlayerId): number | null {
    const weapon = this.player(participantId).weapon
    if (!weapon) return null
    const action = (cardDefinition(weapon.cardId)?.effects ?? [])
      .filter((block) => block.trigger === 'aura')
      .flatMap((block) => block.actions ?? [])
      .find((entry) => entry.action === 'modify-weapon-on-hero-power')
    return typeof action?.heroPowerEquipAttackBonus === 'number'
      ? action.heroPowerEquipAttackBonus
      : null
  }

  private heroDamageRedirect(participantId: PlayerId): EntityRef | null {
    const minion = this.player(participantId).board.find(
      (candidate) =>
        !candidate.silenced &&
        !candidate.dormant &&
        (cardDefinition(candidate.cardId)?.effects ?? []).some(
          (block) =>
            block.trigger === 'aura' &&
            (block.actions ?? []).some(
              (action) => action.action === 'redirect-hero-damage'
            )
        )
    )
    return minion
      ? {
          instanceId: minion.instanceId,
          kind: 'minion',
          participantId,
          zone: 'board',
          cardId: minion.cardId
        }
      : null
  }

  private heroPowerDrawCost(participantId: PlayerId): number | null {
    for (const minion of this.player(participantId).board) {
      if (minion.silenced || minion.dormant) continue
      const action = (cardDefinition(minion.cardId)?.effects ?? [])
        .filter((block) => block.trigger === 'aura')
        .flatMap((block) => block.actions ?? [])
        .find((entry) => entry.action === 'set-hero-power-drawn-card-cost')
      if (typeof action?.cost === 'number') return action.cost
    }
    return null
  }

  private liveCombatTarget(ref: EntityRef): boolean {
    if (ref.kind === 'hero') return this.player(ref.participantId).hero.health > 0
    if (ref.kind !== 'minion') return false
    const minion = this.currentMinion(ref)
    return Boolean(
      minion &&
      !minion.dormant &&
      minion.health > 0 &&
      (minion.controllerId ?? ref.participantId) === ref.participantId
    )
  }

  private combatResult(
    ref: EntityRef,
    character: AttackCharacterRef,
    attack: number,
    healthBefore: number,
    armorBefore: number,
    damageDealt: number,
    attemptedDamage: number,
    divineShieldConsumed: boolean
  ): CharacterCombatantResult {
    const player = this.player(ref.participantId)
    const minion = ref.kind === 'minion' ? this.currentMinion(ref) : null
    const healthAfter = ref.kind === 'hero' ? player.hero.health : (minion?.health ?? 0)
    const armorAfter = ref.kind === 'hero' ? player.hero.armor : 0
    return {
      participantId: ref.participantId,
      character,
      attack,
      damageDealt,
      attemptedDamage,
      healthBefore,
      healthAfter,
      armorBefore,
      armorAfter,
      destroyed: healthAfter <= 0,
      ...(divineShieldConsumed ? { divineShieldConsumed: true } : {})
    }
  }

  resolveAttack(options: AttackRuntimeOptions): EffectResolutionResult {
    return this.resolveAttackInternal(options, false)!
  }

  private resolveForcedMinionAttack(attacker: EntityRef, defender: EntityRef): void {
    if (attacker.kind !== 'minion' || defender.kind !== 'minion') return
    const result = this.resolveAttackInternal(
      {
        state: this.draft as unknown as OpeningMatchState,
        participantId: attacker.participantId,
        attacker: { kind: 'minion', instanceId: attacker.instanceId },
        defender: { kind: 'minion', instanceId: defender.instanceId },
        nextEntityOrdinal: this.nextEntityOrdinal,
        recordTrace: this.recordTrace
      },
      true
    )
    if (result && !result.accepted)
      throw new Error(`Forced attack failed: ${result.message}`)
  }

  private resolveAttackInternal(
    options: AttackRuntimeOptions,
    forced: boolean
  ): EffectResolutionResult | null {
    this.historyRecorder = new HistoryRecorder(
      this.draft as unknown as OpeningMatchState
    )
    try {
      if (this.draft.phase !== 'turns')
        throw new ResolutionInputError(
          'resolution-failed',
          'Turns have not started yet.'
        )
      if (!forced && this.draft.activePlayerId !== options.participantId)
        throw new ResolutionInputError(
          'wrong-controller',
          'Only the active participant can attack.'
        )
      const attacker = this.attackEntity(
        options.participantId,
        options.attacker,
        'invalid-attacker'
      )
      if (
        !(forced
          ? this.combatCanMakeForcedMinionAttack(attacker)
          : this.combatCanAttack(attacker))
      ) {
        throw new ResolutionInputError(
          attacker.kind === 'hero' ? 'hero-cannot-attack' : 'minion-cannot-attack',
          'That character cannot attack right now.'
        )
      }
      const defenderOwner = this.queries.otherPlayer(options.participantId)
      const randomizedTarget = !forced && this.targetRandomizerCount() > 0
      const defender = randomizedTarget
        ? this.chooseRandomTarget(this.legalAttackTargetEntities(attacker))
        : this.attackEntity(defenderOwner, options.defender, 'invalid-target')
      if (!defender)
        throw new ResolutionInputError(
          'invalid-target',
          'There is no legal target for that attack.'
        )
      if (
        !this.liveCombatTarget(defender) ||
        (!forced && this.hasKeyword(defender, 'stealth')) ||
        (!forced && this.hasKeyword(defender, 'immune'))
      ) {
        throw new ResolutionInputError(
          'invalid-target',
          'The selected target cannot be attacked.'
        )
      }
      if (defender.kind === 'hero' && !this.combatCanAttackHeroes(attacker))
        throw new ResolutionInputError(
          'invalid-target',
          'That character cannot attack heroes.'
        )
      const opposingMinions = this.player(defenderOwner).board.filter((minion) => {
        const ref: EntityRef = {
          instanceId: minion.instanceId,
          kind: 'minion',
          participantId: defenderOwner,
          zone: 'board',
          cardId: minion.cardId
        }
        return (
          this.liveCombatTarget(ref) &&
          this.hasKeyword(ref, 'taunt') &&
          !this.hasKeyword(ref, 'stealth') &&
          !this.hasKeyword(ref, 'immune')
        )
      })
      if (
        !forced &&
        opposingMinions.length > 0 &&
        !(
          defender.kind === 'minion' &&
          opposingMinions.some((minion) => minion.instanceId === defender.instanceId)
        )
      ) {
        throw new ResolutionInputError(
          'invalid-target',
          'A Taunt minion must be attacked first.'
        )
      }

      this.step('checkpoint.attack', 'checkpoint')
      const attackFrameSource =
        attacker.kind === 'hero' && this.player(attacker.participantId).weapon
          ? {
              instanceId: this.player(attacker.participantId).weapon!.instanceId,
              kind: 'weapon' as const,
              participantId: attacker.participantId,
              zone: 'weapon' as const,
              cardId: this.player(attacker.participantId).weapon!.cardId
            }
          : attacker
      const weaponBeforeAttack =
        attackFrameSource.kind === 'weapon'
          ? (clonePlain(this.player(attacker.participantId).weapon) as BoardWeapon)
          : null
      const attackEvent: Omit<SemanticEvent, 'sequence'> = {
        type: 'character-attacked',
        source: attacker,
        target: defender,
        controllerId: attacker.participantId,
        targetControllerId: defender.participantId
      }
      const resolvedAttack = this.emitSemantic(attackEvent)
      let actualDefender = resolvedAttack.redirectTarget ?? defender
      if (resolvedAttack.cancelled || !this.liveCombatTarget(attacker)) {
        this.processDeaths()
        if (forced) return null
        const nextState = this.commitResolution()
        return {
          accepted: true,
          state: nextState,
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }
      if (actualDefender.kind === 'minion' && !this.liveCombatTarget(actualDefender))
        actualDefender = defender
      // Redirection can hit Stealth; the player's original choice was checked above.
      if (!this.liveCombatTarget(actualDefender)) {
        this.processDeaths()
        if (forced) return null
        const nextState = this.commitResolution()
        return {
          accepted: true,
          state: nextState,
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }

      if (
        effectiveBoardMinionKeywords(
          attacker.kind === 'minion'
            ? this.currentMinion(attacker)!
            : {
                keywords: this.player(attacker.participantId).hero.keywords,
                enchantments: this.player(attacker.participantId).hero.enchantments
              },
          this.draft.turnNumber
        ).includes('attack-wrong-enemy-chance-50') &&
        this.rng.next() < 0.5
      ) {
        const candidates = [
          {
            instanceId: `${defenderOwner}:hero`,
            kind: 'hero' as const,
            participantId: defenderOwner,
            zone: 'hero' as const
          },
          ...this.player(defenderOwner).board.map((minion) => ({
            instanceId: minion.instanceId,
            kind: 'minion' as const,
            participantId: defenderOwner,
            zone: 'board' as const,
            cardId: minion.cardId
          }))
        ].filter((candidate) => this.liveCombatTarget(candidate))
        const alternatives = candidates.filter(
          (candidate) => entityKey(candidate) !== entityKey(actualDefender)
        )
        if (alternatives.length > 0)
          actualDefender =
            alternatives[Math.floor(this.rng.next() * alternatives.length)]!
      }

      const specificEvent = (
        type: CardEventType,
        target: EntityRef,
        targetControllerId: PlayerId
      ): void => {
        this.emitSemantic({
          type,
          source: attacker,
          target,
          controllerId: attacker.participantId,
          targetControllerId
        })
      }
      if (attacker.kind === 'minion')
        specificEvent('minion-attacked', attacker, attacker.participantId)
      if (actualDefender.kind === 'hero')
        specificEvent('hero-attacked', actualDefender, actualDefender.participantId)
      else
        specificEvent(
          'friendly-minion-attacked',
          actualDefender,
          actualDefender.participantId
        )
      if (attacker.kind === 'minion' && actualDefender.kind === 'hero')
        specificEvent('minion-attacks-hero', attacker, attacker.participantId)
      if (attacker.kind === 'minion' && actualDefender.kind === 'minion')
        specificEvent(
          'friendly-minion-attacked',
          actualDefender,
          actualDefender.participantId
        )
      if (!this.liveCombatTarget(attacker) || !this.liveCombatTarget(actualDefender)) {
        this.processDeaths()
        if (forced) return null
        const nextState = this.commitResolution()
        return {
          accepted: true,
          state: nextState,
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }

      // A successful attack reveals a stealthed attacker before the combat
      // damage facts are dispatched.  The marker is derived again at commit,
      // so subsequent target legality sees the revealed state immediately.
      if (attacker.kind === 'minion') {
        const attackingMinion = this.currentMinion(attacker)
        if (attackingMinion?.stealth && !attackingMinion.stealthRevealed) {
          attackingMinion.stealthRevealed = true
          this.recomputeContinuousEffects()
        }
      }

      const attackerHealthBefore =
        attacker.kind === 'hero'
          ? this.player(attacker.participantId).hero.health
          : this.currentMinion(attacker)!.health
      const defenderHealthBefore =
        actualDefender.kind === 'hero'
          ? this.player(actualDefender.participantId).hero.health
          : this.currentMinion(actualDefender)!.health
      const attackerArmorBefore =
        attacker.kind === 'hero' ? this.player(attacker.participantId).hero.armor : 0
      const defenderArmorBefore =
        actualDefender.kind === 'hero'
          ? this.player(actualDefender.participantId).hero.armor
          : 0
      const attackerAttack = this.combatAttack(attacker)
      // Defending heroes do not retaliate, even while armed or otherwise having Attack.
      const defenderAttack =
        actualDefender.kind === 'hero' ? 0 : this.combatAttack(actualDefender)
      const attackerFrame = this.frameFor(attackFrameSource, resolvedAttack, [])
      const defenderFrameSource =
        actualDefender.kind === 'hero' &&
        this.player(actualDefender.participantId).weapon
          ? {
              instanceId: this.player(actualDefender.participantId).weapon!.instanceId,
              kind: 'weapon' as const,
              participantId: actualDefender.participantId,
              zone: 'weapon' as const,
              cardId: this.player(actualDefender.participantId).weapon!.cardId
            }
          : actualDefender
      const defenderFrame = this.frameFor(defenderFrameSource, resolvedAttack, [])
      const combatId = `${this.resolutionId}:combat:${this.combatSequence++}`
      const combatStarted: CombatStartedEvent = {
        type: 'combat-started',
        combatId,
        attacker: {
          participantId: attacker.participantId,
          character:
            attacker.kind === 'hero'
              ? { kind: 'hero' }
              : { kind: 'minion', instanceId: attacker.instanceId },
          attack: attackerAttack,
          healthBefore: attackerHealthBefore,
          armorBefore: attackerArmorBefore,
          immune: this.hasKeyword(attacker, 'immune')
        },
        defender: {
          participantId: actualDefender.participantId,
          character:
            actualDefender.kind === 'hero'
              ? { kind: 'hero' }
              : { kind: 'minion', instanceId: actualDefender.instanceId },
          attack: defenderAttack,
          healthBefore: defenderHealthBefore,
          armorBefore: defenderArmorBefore,
          immune: this.hasKeyword(actualDefender, 'immune')
        }
      }
      this.events.push(combatStarted)
      const defenderHadDivineShield =
        actualDefender.kind === 'minion' &&
        this.hasKeyword(actualDefender, 'divine-shield')
      const attackerHadDivineShield =
        attacker.kind === 'minion' && this.hasKeyword(attacker, 'divine-shield')
      const attackerAttemptedDamage = this.damageAmounts(
        actualDefender,
        attackerAttack,
        attackerFrame
      ).displayAmount
      const defenderAttemptedDamage = this.damageAmounts(
        attacker,
        defenderAttack,
        defenderFrame
      ).displayAmount
      const cleaveTargets: EntityRef[] = []
      if (
        attacker.kind === 'hero' &&
        actualDefender.kind === 'minion' &&
        weaponBeforeAttack?.cardId === 'knights_of_the_frozen_throne_shadowmourne'
      ) {
        const row = this.player(actualDefender.participantId).board
        const index = row.findIndex(
          (minion) => minion.instanceId === actualDefender.instanceId
        )
        for (const neighbor of [row[index - 1], row[index + 1]]) {
          if (neighbor)
            cleaveTargets.push({
              instanceId: neighbor.instanceId,
              kind: 'minion',
              participantId: actualDefender.participantId,
              zone: 'board',
              cardId: neighbor.cardId
            })
        }
      }
      const [
        attackerDamage,
        defenderDamage,
        defenderDivineShieldConsumed,
        attackerDivineShieldConsumed
      ] = this.runDamageStep(() => {
        const dealt = this.applyDamage(
          actualDefender,
          attackerAttack,
          attackerFrame,
          'combat.attacker'
        )
        for (const adjacent of cleaveTargets)
          this.applyDamage(adjacent, attackerAttack, attackerFrame, 'combat.cleave')
        const retaliated = this.applyDamage(
          attacker,
          defenderAttack,
          defenderFrame,
          'combat.defender'
        )
        return [
          dealt,
          retaliated,
          defenderHadDivineShield && !this.hasKeyword(actualDefender, 'divine-shield'),
          attackerHadDivineShield && !this.hasKeyword(attacker, 'divine-shield')
        ] as const
      })

      if (
        attacker.kind === 'hero' &&
        actualDefender.kind === 'minion' &&
        weaponBeforeAttack?.cardId === 'knights_of_the_frozen_throne_frostmourne' &&
        attackerDamage > 0 &&
        (this.currentMinion(actualDefender)?.health ?? 1) <= 0
      ) {
        const weapon = this.player(attacker.participantId).weapon
        if (
          weapon?.instanceId === weaponBeforeAttack.instanceId &&
          actualDefender.cardId
        )
          weapon.killedMinionCardIds = [
            ...(weapon.killedMinionCardIds ?? []),
            actualDefender.cardId
          ]
      }

      const attackerDied =
        attacker.kind === 'hero'
          ? this.player(attacker.participantId).hero.health <= 0
          : (this.currentMinion(attacker)?.health ?? 0) <= 0
      const defenderDied =
        actualDefender.kind === 'hero'
          ? this.player(actualDefender.participantId).hero.health <= 0
          : (this.currentMinion(actualDefender)?.health ?? 0) <= 0
      // Completed-combat listeners observe deaths and their resulting board,
      // rather than allowing a mortally wounded aura source to redirect hits.
      this.processDeaths(true)
      this.emitSemantic({
        type: 'attack-resolved',
        source: attacker,
        target: actualDefender,
        controllerId: attacker.participantId,
        targetControllerId: actualDefender.participantId,
        damage: attackerDamage,
        amount: defenderDamage,
        attackerDied,
        defenderDied
      })

      if (attacker.kind === 'minion') {
        const minion = this.currentMinion(attacker)
        if (minion) {
          minion.lastAttackedOnTurn = this.draft.turnNumber
          minion.attacksUsedThisTurn = this.combatAttacksUsed(attacker) + 1
        }
      } else {
        const hero = this.player(attacker.participantId).hero
        hero.lastAttackedOnTurn = this.draft.turnNumber
        hero.attacksUsedThisTurn = this.combatAttacksUsed(attacker) + 1
        const weapon = this.player(attacker.participantId).weapon
        if (weapon) {
          const weaponRef: EntityRef = {
            instanceId: weapon.instanceId,
            kind: 'weapon',
            participantId: attacker.participantId,
            zone: 'weapon',
            cardId: weapon.cardId
          }
          const spendsAttackInsteadOfDurability =
            resolvedAttack.replacement === WEAPON_ATTACK_COST_REPLACEMENT &&
            actualDefender.kind === 'minion' &&
            weaponBeforeAttack?.instanceId === weapon.instanceId
          if (spendsAttackInsteadOfDurability) {
            this.modifyEntity(
              weaponRef,
              { attack: -1 },
              attackerFrame,
              'combat.weapon-attack-cost'
            )
          } else {
            if (this.applyWeaponDurabilityLoss(weaponRef, 1))
              this.queueWeaponDeath(weaponRef)
          }
        }
      }
      this.expireAttackEnchantments(attacker)
      this.processDeaths()
      const attackerResult = this.combatResult(
        attacker,
        options.attacker,
        attackerAttack,
        attackerHealthBefore,
        attackerArmorBefore,
        defenderDamage,
        defenderAttemptedDamage,
        attackerDivineShieldConsumed
      )
      const defenderResult = this.combatResult(
        actualDefender,
        actualDefender.kind === 'hero'
          ? { kind: 'hero' }
          : { kind: 'minion', instanceId: actualDefender.instanceId },
        defenderAttack,
        defenderHealthBefore,
        defenderArmorBefore,
        attackerDamage,
        attackerAttemptedDamage,
        defenderDivineShieldConsumed
      )
      if (
        options.legacyMinionEvent &&
        attacker.kind === 'minion' &&
        actualDefender.kind === 'minion'
      ) {
        this.events.push({
          type: 'minion-combat-resolved',
          combatId,
          attacker: {
            participantId: attacker.participantId,
            instanceId: attacker.instanceId,
            attack: attackerAttack,
            damageDealt: defenderDamage,
            attemptedDamage: defenderAttemptedDamage,
            healthBefore: attackerHealthBefore,
            healthAfter: attackerResult.healthAfter,
            destroyed: attackerResult.destroyed,
            ...(attackerResult.divineShieldConsumed
              ? { divineShieldConsumed: true }
              : {})
          },
          defender: {
            participantId: actualDefender.participantId,
            instanceId: actualDefender.instanceId,
            attack: defenderAttack,
            damageDealt: attackerDamage,
            attemptedDamage: attackerAttemptedDamage,
            healthBefore: defenderHealthBefore,
            healthAfter: defenderResult.healthAfter,
            destroyed: defenderResult.destroyed,
            ...(defenderResult.divineShieldConsumed
              ? { divineShieldConsumed: true }
              : {})
          }
        })
      } else {
        this.events.push({
          type: 'character-combat-resolved',
          combatId,
          attacker: attackerResult,
          defender: defenderResult,
          weapon: weaponBeforeAttack
            ? {
                participantId: attacker.participantId,
                durabilityBefore: weaponBeforeAttack.durability,
                durabilityAfter:
                  this.player(attacker.participantId).weapon?.durability ?? 0,
                destroyed: this.player(attacker.participantId).weapon === null
              }
            : null
        })
      }
      if (forced) return null
      const nextState = this.commitResolution()
      return {
        accepted: true,
        state: nextState,
        events: clonePlain(this.events) as OpeningMatchEvent[],
        trace: copyPlainArray(this.trace),
        nextEntityOrdinal: this.nextEntityOrdinal,
        triggerEvents: copyPlainArray(this.triggerEvents)
      }
    } catch (error) {
      if (forced) throw error
      return this.resolutionFailure(error)
    }
  }

  private expireAttackEnchantments(ref: EntityRef): void {
    const remove = (
      enchantments: readonly RuntimeEnchantment[] | undefined
    ): readonly RuntimeEnchantment[] | undefined => {
      if (!enchantments) return enchantments
      const kept = enchantments.filter(
        (enchantment) => enchantment.duration !== 'this-attack'
      )
      return kept.length === enchantments.length ? enchantments : kept
    }
    if (ref.kind === 'minion') {
      const minion = this.currentMinion(ref)
      if (minion)
        minion.enchantments = remove(minion.enchantments) as DraftMinion['enchantments']
    } else if (ref.kind === 'hero') {
      const hero = this.player(ref.participantId).hero
      hero.enchantments = remove(
        hero.enchantments
      ) as Mutable<PlayerHeroState>['enchantments']
    } else if (ref.kind === 'weapon') {
      const weapon = this.player(ref.participantId).weapon
      if (weapon)
        weapon.enchantments = remove(
          weapon.enchantments
        ) as Mutable<BoardWeapon>['enchantments']
    }
  }

  private tradeableCards(participantId: PlayerId): string[] {
    const player = this.draft.players.find(
      (candidate) => candidate.participantId === participantId
    )
    if (
      !player ||
      this.draft.phase !== 'turns' ||
      this.draft.activePlayerId !== participantId ||
      this.initialState.pendingResolution ||
      this.draft.pendingDiscover ||
      this.draft.pendingCardChoice ||
      player.mana.available < 1 ||
      player.deck.length === 0
    )
      return []
    return player.hand
      .filter((card) =>
        this.hasKeyword(
          {
            kind: 'card',
            zone: 'hand',
            participantId,
            instanceId: card.instanceId,
            cardId: card.cardId
          },
          'tradeable'
        )
      )
      .map((card) => card.instanceId)
  }

  resolveCardTrade(options: CardTradeRuntimeOptions): EffectResolutionResult {
    this.historyRecorder = new HistoryRecorder(
      this.draft as unknown as OpeningMatchState
    )
    try {
      if (!this.tradeableCards(options.participantId).includes(options.cardInstanceId))
        throw new ResolutionInputError(
          'resolution-failed',
          'This card cannot be traded now.'
        )
      const player = this.player(options.participantId)
      const sourceSnapshot = historySnapshot(
        this.initialState,
        options.participantId,
        options.cardInstanceId
      )
      const top = player.deck[0]!
      const card = player.hand.splice(
        player.hand.findIndex((entry) => entry.instanceId === options.cardInstanceId),
        1
      )[0]!
      player.mana.available -= 1
      // Preserve the entity and its enchantments; trading never resets or shuffles cards.
      card.zone = 'deck'
      card.revealed = false
      player.deck.splice(
        Math.floor(this.rng.next() * (player.deck.length + 1)),
        0,
        card
      )
      this.events.push({
        type: 'card-traded',
        participantId: options.participantId,
        cardInstanceId: options.cardInstanceId
      })
      const source: EntityRef = {
        kind: 'card',
        zone: 'deck',
        participantId: options.participantId,
        instanceId: card.instanceId,
        cardId: card.cardId
      }
      const frame = this.frameFor(source, null, [])
      this.recomputeContinuousEffects()
      // Select the original top card even when the traded card was inserted above it.
      this.drawOne(options.participantId, frame, 'trade.draw', {
        kind: 'card',
        zone: 'deck',
        participantId: options.participantId,
        instanceId: top.instanceId,
        cardId: top.cardId
      })
      this.processDeaths()
      this.events.push({
        type: 'history-action-resolved',
        participantId: options.participantId,
        action: 'trade',
        source: sourceSnapshot,
        outcomes: this.events.flatMap((event) =>
          event.type === 'history-effect-recorded' &&
          event.source.id === card.instanceId
            ? event.outcomes
            : []
        )
      })
      const nextState = this.commitResolution()
      return {
        accepted: true,
        state: nextState,
        events: clonePlain(this.events) as OpeningMatchEvent[],
        trace: copyPlainArray(this.trace),
        nextEntityOrdinal: this.nextEntityOrdinal,
        triggerEvents: copyPlainArray(this.triggerEvents)
      }
    } catch (error) {
      return this.resolutionFailure(error)
    }
  }

  /** Feeding the Rift removes a hand card without playing, discarding, or destroying it. */
  resolveBoardObject(options: BoardObjectRuntimeOptions): EffectResolutionResult {
    this.historyRecorder = new HistoryRecorder(
      this.draft as unknown as OpeningMatchState
    )
    try {
      if (
        this.draft.phase !== 'turns' ||
        this.initialState.pendingResolution ||
        this.draft.pendingDiscover ||
        this.draft.pendingCardChoice
      )
        throw new ResolutionInputError(
          'resolution-failed',
          'A board object cannot be activated now.'
        )
      if (this.draft.activePlayerId !== options.participantId)
        throw new ResolutionInputError(
          'wrong-controller',
          'Only the active participant can activate a board object.'
        )
      const player = this.player(options.participantId)
      const rift = player.board.find(
        (entity) => entity.instanceId === options.boardObjectInstanceId
      )
      if (!rift || rift.boardObject !== 'underfel-rift')
        throw new ResolutionInputError(
          'stale-target',
          'The selected Underfel Rift is not on your board.'
        )
      if (rift.boardObjectLastUsedOnTurn === this.draft.turnNumber)
        throw new ResolutionInputError(
          'extra-input',
          'This Underfel Rift has already been used this turn.'
        )
      if (player.board.length >= MAX_BOARD_SIZE)
        throw new ResolutionInputError('board-full', 'The board is full.')
      const handIndex = player.hand.findIndex(
        (card) => card.instanceId === options.cardInstanceId
      )
      if (handIndex < 0)
        throw new ResolutionInputError(
          'stale-target',
          'Choose a card in your hand to feed the Rift.'
        )
      // Deliberately no discarded zone, death record, discard event, or card-play event.
      player.hand.splice(handIndex, 1)
      rift.boardObjectLastUsedOnTurn = this.draft.turnNumber
      const source: EntityRef = {
        instanceId: rift.instanceId,
        kind: 'minion',
        participantId: options.participantId,
        zone: 'board',
        cardId: rift.cardId
      }
      const frame = this.frameFor(source, null, [])
      this.emit(frame, 'activate-board-object', 'underfel-rift.activate', {
        participantId: options.participantId,
        instanceId: rift.instanceId
      })
      this.recomputeContinuousEffects()
      this.runAction(
        {
          action: 'summon-random',
          count: 2,
          pool: [
            'journey_to_ungoro_felscreamer',
            'journey_to_ungoro_felraptor',
            'journey_to_ungoro_felhorn'
          ]
        },
        frame,
        'underfel-rift.summon'
      )
      this.processDeaths()
      const nextState = this.commitResolution()
      return {
        accepted: true,
        state: nextState,
        events: clonePlain(this.events) as OpeningMatchEvent[],
        trace: copyPlainArray(this.trace),
        nextEntityOrdinal: this.nextEntityOrdinal,
        triggerEvents: copyPlainArray(this.triggerEvents)
      }
    } catch (error) {
      return this.resolutionFailure(error)
    }
  }

  resolveHeroPower(options: HeroPowerRuntimeOptions): EffectResolutionResult {
    this.historyRecorder = new HistoryRecorder(
      this.draft as unknown as OpeningMatchState
    )
    try {
      if (this.draft.phase !== 'turns')
        throw new ResolutionInputError(
          'resolution-failed',
          'Turns have not started yet.'
        )
      if (this.draft.activePlayerId !== options.participantId)
        throw new ResolutionInputError(
          'wrong-controller',
          'Only the active participant can use a hero power.'
        )
      const player = this.player(options.participantId)
      const power = HERO_POWER_CATALOG.require(player.heroPower.id)
      if (
        !player.heroPower.available ||
        (player.heroPower.usesThisTurn ?? 0) >=
          this.heroPowerUseLimit(options.participantId)
      )
        throw new ResolutionInputError(
          'hero-power-unavailable',
          'The hero power is not available.'
        )
      const effectiveTargeting = player.heroPower.targetingGranted ?? power.targeting
      const targetSelectionRandomized =
        effectiveTargeting !== 'none' && this.targetRandomizerCount() > 0
      if (options.choice !== undefined) {
        if (power.effect.kind !== 'choose-one')
          throw new ResolutionInputError(
            'extra-input',
            'This hero power does not accept a choice.'
          )
        if (
          !Number.isInteger(options.choice) ||
          options.choice < 0 ||
          options.choice > 1
        )
          throw new ResolutionInputError(
            'extra-input',
            'The selected hero power choice is invalid.'
          )
      }
      if (effectiveTargeting === 'none' && options.target)
        throw new ResolutionInputError(
          'extra-input',
          'This hero power does not accept a target.'
        )
      if (
        effectiveTargeting !== 'none' &&
        !options.target &&
        !targetSelectionRandomized
      )
        throw new ResolutionInputError(
          'invalid-target',
          'This hero power requires a target.'
        )
      let target: EntityRef | null = targetSelectionRandomized
        ? this.chooseRandomTarget(
            this.heroPowerTargetCandidates(options.participantId, effectiveTargeting)
          )
        : null
      if (targetSelectionRandomized && !target)
        throw new ResolutionInputError(
          'invalid-target',
          'There is no legal target for that hero power.'
        )
      if (!targetSelectionRandomized && options.target) {
        target = this.findEntity(
          options.target.kind === 'hero'
            ? `${options.target.participantId}:hero`
            : options.target.instanceId,
          options.target.participantId
        )
        if (
          !target ||
          target.kind !== options.target.kind ||
          target.participantId !== options.target.participantId ||
          !this.liveCombatTarget(target)
        ) {
          throw new ResolutionInputError(
            'stale-target',
            'The selected hero power target is no longer in play.'
          )
        }
        if (
          effectiveTargeting === 'any-character' &&
          target.kind !== 'hero' &&
          target.kind !== 'minion'
        )
          throw new ResolutionInputError(
            'invalid-target',
            'The selected target is not a character.'
          )
        if (effectiveTargeting === 'minion' && target.kind !== 'minion')
          throw new ResolutionInputError(
            'invalid-target',
            'The selected target is not a minion.'
          )
        if (
          effectiveTargeting === 'enemy-minion' &&
          (target.kind !== 'minion' || target.participantId === options.participantId)
        )
          throw new ResolutionInputError(
            'invalid-target',
            'The selected target is not an enemy minion.'
          )
        if (
          effectiveTargeting === 'friendly-minion' &&
          (target.kind !== 'minion' || target.participantId !== options.participantId)
        )
          throw new ResolutionInputError(
            'invalid-target',
            'The selected target is not a friendly minion.'
          )
        if (
          effectiveTargeting === 'friendly-beast' &&
          (target.kind !== 'minion' ||
            target.participantId !== options.participantId ||
            !cardHasTribe(this.entityCard(target), 'Beast'))
        )
          throw new ResolutionInputError(
            'invalid-target',
            'The selected target is not a friendly Beast.'
          )
        if (this.isEnemyStealthed(target, options.participantId))
          throw new ResolutionInputError(
            'invalid-target',
            'An enemy in Stealth cannot be targeted.'
          )
        if (
          this.hasKeyword(target, 'immune') ||
          this.hasKeyword(target, 'spell-immune')
        )
          throw new ResolutionInputError(
            'immune-target',
            'The selected target is immune.'
          )
      }
      if (
        (power.effect.kind === 'summon' ||
          power.effect.kind === 'summon-copy-with-stats' ||
          power.effect.kind === 'summon-random-totem' ||
          power.effect.kind === 'summon-horseman-and-destroy-if-complete' ||
          power.effect.kind === 'summon-and-refresh-after-hero-attack') &&
        player.board.length >= MAX_BOARD_SIZE
      )
        throw new ResolutionInputError('board-full', 'The board is full.')
      if (power.effect.kind === 'summon-random-totem') {
        const available = power.effect.cardIds.filter(
          (cardId) => !player.board.some((minion) => minion.cardId === cardId)
        )
        if (available.length === 0)
          throw new ResolutionInputError(
            'hero-power-unavailable',
            'All basic Totems are already in play.'
          )
      }
      if (power.effect.kind === 'summon-horseman-and-destroy-if-complete') {
        const available = power.effect.cardIds.filter(
          (cardId) => !player.board.some((minion) => minion.cardId === cardId)
        )
        if (available.length === 0)
          throw new ResolutionInputError(
            'hero-power-unavailable',
            'All Four Horsemen are already in play.'
          )
      }
      const cost = player.heroPower.cost
      if (cost > player.mana.available)
        throw new ResolutionInputError(
          'insufficient-mana',
          'Not enough mana to use the hero power.'
        )
      const combineChoices =
        power.effect.kind === 'choose-one' &&
        this.combinedChooseOneActive(options.participantId)
      if (
        power.effect.kind === 'choose-one' &&
        options.choice === undefined &&
        !combineChoices
      ) {
        this.step('checkpoint.hero-power-choice', 'checkpoint')
        const sourceCardInstanceId = `${options.participantId}:hero-power-choice`
        const pendingChoice: PendingCardChoice = {
          participantId: options.participantId,
          sourceCardInstanceId,
          sourceCardId: asCardId(power.id),
          options: [
            {
              choice: 0,
              label: `+${power.effect.attack} Attack this turn`,
              presentationCardId: power.effect.attackChoiceCardId
            },
            {
              choice: 1,
              label: `Gain ${power.effect.armor} Armor`,
              presentationCardId: power.effect.armorChoiceCardId
            }
          ],
          resolution: {
            type: 'hero-power-use',
            heroPowerId: power.id
          }
        }
        this.draft.pendingCardChoice = pendingChoice as DraftState['pendingCardChoice']
        this.events.push({
          type: 'card-choice-started',
          participantId: options.participantId,
          sourceCardInstanceId,
          sourceCardId: asCardId(power.id),
          options: clonePlain(pendingChoice.options)
        })
        const nextState = this.commitResolution()
        return {
          accepted: true,
          state: nextState,
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }
      this.step('checkpoint.hero-power', 'checkpoint')
      const source: EntityRef = {
        instanceId: `${options.participantId}:hero`,
        kind: 'hero',
        participantId: options.participantId,
        zone: 'hero'
      }
      const heroBefore = { ...player.hero }
      const weaponBefore = player.weapon
        ? (clonePlain(player.weapon) as BoardWeapon)
        : null
      const boardBefore = new Set(player.board.map((minion) => minion.instanceId))
      player.mana.available -= cost
      const usesThisTurn = (player.heroPower.usesThisTurn ?? 0) + 1
      player.heroPower.usesThisTurn = usesThisTurn
      player.heroPower.available =
        usesThisTurn < this.heroPowerUseLimit(options.participantId)
      this.historyUpdate((history) => {
        history.heroPowersUsedByPlayer = {
          ...history.heroPowersUsedByPlayer,
          [options.participantId]:
            (history.heroPowersUsedByPlayer[options.participantId] ?? 0) + 1
        }
      })
      const remainingPowerEnchantments = (player.heroPower.enchantments ?? []).filter(
        (enchantment) => !enchantment.consumeOnHeroPowerUse
      )
      if (
        remainingPowerEnchantments.length !==
        (player.heroPower.enchantments ?? []).length
      ) {
        player.heroPower.enchantments = remainingPowerEnchantments
        player.heroPower.cost = Math.max(
          0,
          (player.heroPower.baseCost ?? power.cost) +
            remainingPowerEnchantments.reduce(
              (total, enchantment) => total + (enchantment.costDelta ?? 0),
              0
            )
        )
      }
      const reportedHeroPowerTarget: HeroPowerTargetRef | null =
        target?.kind === 'hero'
          ? { kind: 'hero', participantId: target.participantId }
          : target?.kind === 'minion'
            ? {
                kind: 'minion',
                participantId: target.participantId,
                instanceId: target.instanceId
              }
            : null
      this.events.push({
        type: 'hero-power-used',
        participantId: options.participantId,
        heroPowerId: power.id,
        ...(reportedHeroPowerTarget ? { target: reportedHeroPowerTarget } : {}),
        cost,
        mana: { ...player.mana }
      })
      let frame = {
        ...this.frameFor(source, null, target ? [target] : []),
        isHeroPower: true
      }
      const selected = { type: target?.kind ?? 'hero', selection: 'chosen' }
      const runHeroPowerAction = (action: unknown, path: string): void => {
        this.executeQueued(
          path,
          () => {
            const authoredAction =
              isRecord(action) &&
              (action.action === 'damage' ||
                action.action === 'destroy' ||
                action.action === 'restore') &&
              effect.vfx
                ? {
                    ...action,
                    vfx:
                      action.action === 'restore' && effect.kind === 'lifesteal-damage'
                        ? 'heal-target'
                        : effect.vfx
                  }
                : action
            this.runAction(authoredAction, frame, path)
            this.processDeaths()
          },
          'action'
        )
      }
      const runHeroPowerActions = (
        actions: readonly Record<string, unknown>[],
        path: string
      ): void => {
        this.executeQueued(
          path,
          () => {
            this.runActions(actions, frame, path)
            this.processDeaths()
          },
          'action'
        )
      }
      const effect =
        player.heroPower.effectOverride?.damage !== undefined
          ? {
              kind: 'damage-character' as const,
              amount: player.heroPower.effectOverride.damage,
              vfx: player.heroPower.effectOverride.vfx
            }
          : power.effect
      const reportedTarget =
        target ??
        (effect.kind === 'damage-enemy-hero'
          ? {
              instanceId: `${this.queries.otherPlayer(options.participantId)}:hero`,
              kind: 'hero' as const,
              participantId: this.queries.otherPlayer(options.participantId),
              zone: 'hero' as const
            }
          : effect.kind === 'draw-and-self-damage'
            ? {
                instanceId: `${options.participantId}:hero`,
                kind: 'hero' as const,
                participantId: options.participantId,
                zone: 'hero' as const
              }
            : null)
      const finishHeroPowerActivation = (vfxGroupId?: string): void => {
        this.emitSemantic({
          type: 'hero-power-used',
          vfxGroupId,
          source: {
            instanceId: `${options.participantId}:hero-power`,
            kind: 'hero-power',
            participantId: options.participantId,
            zone: 'hero-power'
          },
          target: reportedTarget ?? {
            instanceId: `${options.participantId}:hero`,
            kind: 'hero',
            participantId: options.participantId,
            zone: 'hero'
          },
          controllerId: options.participantId,
          targetControllerId: reportedTarget?.participantId ?? options.participantId,
          amount: cost
        })
        this.processDeaths()
        if (player.hero.armor !== heroBefore.armor) {
          this.events.push({
            type: 'armor-gained',
            participantId: player.participantId,
            amount: player.hero.armor - heroBefore.armor,
            armorBefore: heroBefore.armor,
            armorAfter: player.hero.armor
          })
        }
      }
      // Snapshot the aura for this activation. Paying, counting the use, and
      // firing Inspire stay outside the repeated effect, even if its source dies.
      const effectRepeatCount = this.heroPowerEffectRepeatCount(options.participantId)
      let lastTargetVfxGroup: string | undefined
      for (let repeat = 0; repeat < effectRepeatCount; repeat += 1) {
        if (
          repeat > 0 &&
          (this.draft.players.some((entry) => entry.hero.health <= 0) ||
            (target !== null && !this.liveCombatTarget(target)))
        )
          break
        if (repeat > 0)
          frame = {
            ...this.frameFor(source, null, target ? [target] : []),
            isHeroPower: true
          }
        const restoreIsDamage =
          (effect.kind === 'restore-character' ||
            effect.kind === 'restore-and-buff-minion') &&
          this.hasHealthReplacement(options.participantId, frame)
        const heroPowerDamageBonus = this.heroPowerDamageBonus(options.participantId)
        const effectEventStart = this.events.length
        const reportedBefore = reportedTarget
          ? {
              health:
                reportedTarget.kind === 'hero'
                  ? this.player(reportedTarget.participantId).hero.health
                  : (this.currentMinion(reportedTarget)?.health ?? 0),
              armor:
                reportedTarget.kind === 'hero'
                  ? this.player(reportedTarget.participantId).hero.armor
                  : 0
            }
          : null
        let reportedRestoreAmount: number | null = null
        switch (effect.kind) {
          case 'gain-attack-and-armor':
            runHeroPowerAction(
              {
                action: 'modify',
                target: { type: 'hero', selection: 'source' },
                attack: effect.attack,
                duration: 'this-turn'
              },
              'hero-power.modify'
            )
            runHeroPowerAction(
              {
                action: 'gain-armor',
                target: { type: 'hero', selection: 'source' },
                amount: effect.armor
              },
              'hero-power.armor'
            )
            break
          case 'gain-armor':
            runHeroPowerAction(
              {
                action: 'gain-armor',
                target: { type: 'hero', selection: 'source' },
                amount: effect.amount + heroPowerDamageBonus
              },
              'hero-power.armor'
            )
            break
          case 'copy-last-card-this-turn': {
            const playedThisTurn = this.draft.history?.cardsPlayedThisTurn ?? []
            const lastCardId = playedThisTurn[playedThisTurn.length - 1]
            if (lastCardId)
              this.addCardToHand(
                options.participantId,
                asCardId(lastCardId),
                frame,
                'hero-power.copy-last-card'
              )
            break
          }
          case 'choose-one':
            if (combineChoices || options.choice === 0)
              runHeroPowerAction(
                {
                  action: 'modify',
                  target: { type: 'hero', selection: 'source' },
                  attack: effect.attack,
                  duration: 'this-turn'
                },
                'hero-power.choose-one.attack'
              )
            if (combineChoices || options.choice === 1)
              runHeroPowerAction(
                {
                  action: 'gain-armor',
                  target: { type: 'hero', selection: 'source' },
                  amount: effect.armor
                },
                'hero-power.choose-one.armor'
              )
            break
          case 'buff-friendly-minions':
            runHeroPowerAction(
              {
                action: 'modify',
                target: { controller: 'self', type: 'minion', selection: 'all' },
                attack: effect.amount
              },
              'hero-power.buff-minions'
            )
            break
          case 'buff-friendly-beast':
            runHeroPowerAction(
              {
                action: 'modify',
                target: {
                  controller: 'self',
                  type: 'minion',
                  selection: 'chosen',
                  filter: { tribe: 'Beast' }
                },
                attack: effect.attack,
                health: effect.health
              },
              'hero-power.buff-beast'
            )
            break
          case 'discover-spell-discount':
            runHeroPowerActions(
              [
                {
                  action: 'add-to-hand',
                  player: 'self',
                  count: 1,
                  source: 'random-card',
                  filter: { cardType: 'Spell', cardClass: 'Mage' }
                },
                {
                  action: 'change-cost',
                  target: {
                    type: 'added-card',
                    zone: 'hand'
                  },
                  amount: -2,
                  minimum: 0,
                  duration: 'permanent'
                }
              ],
              'hero-power.discover-spell'
            )
            break
          case 'summon-copy-with-stats':
            runHeroPowerAction(
              {
                action: 'summon-copy',
                target: selected,
                count: 1,
                modifications: {
                  attack: { operation: 'set', value: 2 },
                  health: { operation: 'set', value: 2 }
                }
              },
              'hero-power.summon-copy'
            )
            break
          case 'restore-and-buff-minion': {
            const healthBeforeRestore = target ? this.readHealth(target) : 0
            runHeroPowerAction(
              { action: 'restore', target: selected, amount: effect.amount },
              'hero-power.restore'
            )
            if (target) {
              reportedRestoreAmount = Math.max(
                0,
                this.readHealth(target) - healthBeforeRestore
              )
              if (target.kind === 'minion')
                runHeroPowerAction(
                  {
                    action: 'modify',
                    target: selected,
                    attack: 3,
                    health: 3
                  },
                  'hero-power.restore-buff'
                )
            }
            break
          }
          case 'double-battlecries-this-turn':
            this.addEnchantment(source, {
              id: this.allocateId(`${source.instanceId}:battlecry-multiplier`),
              sourceInstanceId: source.instanceId,
              sourceCardId: null,
              triggerMultipliers: { battlecry: 2 },
              duration: 'this-turn',
              expiresOnTurn: this.draft.turnNumber
            })
            break
          case 'draw-with-set-cost':
            runHeroPowerAction(
              {
                action: 'draw',
                player: 'self',
                count: 1,
                modifyDrawnCard: { setCost: effect.cost }
              },
              'hero-power.draw'
            )
            break
          case 'summon-and-refresh-after-hero-attack':
            runHeroPowerAction(
              { action: 'summon', cardId: effect.cardId, count: 1 },
              'hero-power.summon-golem'
            )
            break
          case 'build-a-beast': {
            const offers = zombeastPoolOffers(CARD_CATALOG.all, 'first', () =>
              this.rng.next()
            )
            if (!offers.length || !zombeastPoolCards(CARD_CATALOG.all, 'second').length)
              throw new ResolutionInputError(
                'resolution-failed',
                'No eligible Beasts are available.'
              )
            const pending: Omit<PendingCardChoice, 'queued'> = {
              participantId: options.participantId,
              sourceCardInstanceId: source.instanceId,
              sourceCardId: asCardId(power.id),
              prompt: 'Build-a-Beast: Choose the first Beast',
              options: offers.map((card, choice) => ({
                choice,
                label: card.name,
                presentationCardId: card.id
              })),
              resolution: { type: 'build-a-beast', stage: 'first' }
            }
            if (this.draft.pendingCardChoice) {
              this.draft.pendingCardChoice.queued = [
                ...(this.draft.pendingCardChoice.queued ?? []),
                clonePlain(pending) as Mutable<Omit<PendingCardChoice, 'queued'>>
              ]
            } else {
              this.draft.pendingCardChoice = clonePlain(
                pending
              ) as DraftState['pendingCardChoice']
              this.announcePendingCardChoice()
            }
            break
          }
          case 'discover-choose-one':
            runHeroPowerAction(
              {
                action: 'discover',
                player: 'self',
                count: 3,
                source: 'random-card',
                pool: CARD_CATALOG.all
                  .filter(
                    (card) =>
                      card.collectible &&
                      card.rulesText.toLowerCase().includes('choose one') &&
                      (collectChoiceOptions(card.effects)?.length ?? 0) > 0
                  )
                  .map((card) => card.id)
              },
              'hero-power.discover-choose-one'
            )
            break
          case 'damage-all-minions':
            runHeroPowerAction(
              {
                action: 'damage',
                target: { controller: 'any', type: 'minion', selection: 'all' },
                amount: effect.amount + heroPowerDamageBonus
              },
              'hero-power.damage-all-minions'
            )
            break
          case 'damage-and-summon-on-kill': {
            const targetInstanceId =
              target?.kind === 'minion' ? target.instanceId : null
            runHeroPowerAction(
              {
                action: 'damage',
                target: selected,
                amount: effect.amount + heroPowerDamageBonus
              },
              'hero-power.damage'
            )
            if (
              targetInstanceId &&
              !this.player(target!.participantId).board.some(
                (minion) => minion.instanceId === targetInstanceId
              ) &&
              player.board.length < MAX_BOARD_SIZE
            )
              runHeroPowerAction(
                { action: 'summon', cardId: effect.cardId, count: 1 },
                'hero-power.summon-water-elemental'
              )
            break
          }
          case 'summon-horseman-and-destroy-if-complete':
            runHeroPowerAction(
              {
                action: 'summon-random',
                pool: effect.cardIds.filter(
                  (cardId) => !player.board.some((minion) => minion.cardId === cardId)
                ),
                count: 1
              },
              'hero-power.summon-horseman'
            )
            break
          case 'damage-and-refresh-after-card':
            runHeroPowerAction(
              {
                action: 'damage',
                target: selected,
                amount: effect.amount + heroPowerDamageBonus
              },
              'hero-power.damage'
            )
            break
          case 'transform-friendly-minion-random-more-expensive':
            runHeroPowerAction(
              {
                action: 'transform-random',
                target: selected,
                filter: {
                  cost: {
                    reference: 'target.baseCost',
                    offset: effect.costIncrease,
                    operator: 'eq'
                  }
                }
              },
              'hero-power.transform'
            )
            break
          case 'lifesteal-damage': {
            const healthBefore = player.hero.health
            const damageBefore = frame.damageDealt
            runHeroPowerAction(
              {
                action: 'damage',
                target: selected,
                amount: effect.amount + heroPowerDamageBonus
              },
              'hero-power.damage'
            )
            const dealt = Math.max(0, frame.damageDealt - damageBefore)
            if (dealt > 0) {
              runHeroPowerAction(
                {
                  action: 'restore',
                  target: { type: 'hero', selection: 'source' },
                  amount: dealt
                },
                'hero-power.lifesteal'
              )
              if (!this.hasHealthReplacement(frame.controllerId, frame))
                this.events.push({
                  type: 'character-healed',
                  participantId: options.participantId,
                  character: { kind: 'hero' },
                  amount: Math.max(0, player.hero.health - healthBefore),
                  attemptedAmount: dealt,
                  healthBefore,
                  healthAfter: player.hero.health
                })
            }
            break
          }
          case 'damage-enemy-hero':
            runHeroPowerAction(
              {
                action: 'damage',
                target: target
                  ? selected
                  : { controller: 'opponent', type: 'hero', selection: 'all' },
                amount: effect.amount
              },
              'hero-power.damage'
            )
            break
          case 'damage-character':
            runHeroPowerAction(
              {
                action: 'damage',
                target: selected,
                amount: effect.amount + heroPowerDamageBonus
              },
              'hero-power.damage'
            )
            break
          case 'damage-random-enemy':
            runHeroPowerAction(
              {
                action: 'damage',
                target: {
                  controller: 'opponent',
                  type: 'character',
                  selection: 'random'
                },
                amount: effect.amount + heroPowerDamageBonus
              },
              'hero-power.random-damage'
            )
            break
          case 'restore-character':
            runHeroPowerAction(
              { action: 'restore', target: selected, amount: effect.amount },
              'hero-power.restore'
            )
            break
          case 'summon':
            runHeroPowerAction(
              { action: 'summon', cardId: effect.cardId, count: effect.count ?? 1 },
              'hero-power.summon'
            )
            break
          case 'summon-random-totem':
            runHeroPowerAction(
              {
                action: 'summon-random',
                pool: effect.cardIds.filter(
                  (cardId) => !player.board.some((minion) => minion.cardId === cardId)
                ),
                count: 1
              },
              'hero-power.summon'
            )
            break
          case 'equip-weapon': {
            const bonus = this.heroPowerEquipAttackBonus(options.participantId)
            if (bonus !== null)
              runHeroPowerAction(
                {
                  action: 'modify',
                  target: { type: 'weapon', controller: 'self', selection: 'all' },
                  attack: bonus
                },
                'hero-power.equip-replacement'
              )
            else
              runHeroPowerAction(
                { action: 'equip', cardId: effect.cardId },
                'hero-power.equip'
              )
            break
          }
          case 'draw-and-self-damage': {
            // Life Tap's displayed text starts with drawing, but Hearthstone
            // resolves its self-damage (and any resulting damage triggers)
            // before it performs the draw.
            const healthBefore = player.hero.health
            const armorBefore = player.hero.armor
            const attemptedAmount = this.damageAmounts(
              source,
              effect.amount,
              frame
            ).displayAmount
            runHeroPowerAction(
              {
                action: 'damage',
                target: { type: 'hero', selection: 'source' },
                amount: effect.amount
              },
              'hero-power.damage'
            )
            const healthAfter = player.hero.health
            const armorAfter = player.hero.armor
            this.events.push({
              type: 'character-damaged',
              source: 'hero-power',
              participantId: player.participantId,
              character: { kind: 'hero' },
              amount:
                Math.max(0, healthBefore - healthAfter) +
                Math.max(0, armorBefore - armorAfter),
              attemptedAmount,
              healthBefore,
              healthAfter,
              armorBefore,
              armorAfter,
              destroyed: healthAfter <= 0
            })
            runHeroPowerAction(
              {
                action: 'draw',
                player: 'self',
                count: effect.count,
                ...(this.heroPowerDrawCost(options.participantId) !== null
                  ? {
                      modifyDrawnCard: {
                        setCost: this.heroPowerDrawCost(options.participantId)
                      }
                    }
                  : {})
              },
              'hero-power.draw'
            )
            break
          }
          case 'draw-generated-cards':
            for (let index = 0; index < effect.count; index += 1) {
              const candidate = player.deck.find(
                (card) =>
                  card.startedInDeck !== true ||
                  (card.ownerId !== undefined && card.ownerId !== options.participantId)
              )
              if (!candidate) break
              this.drawOne(
                options.participantId,
                this.frameFor(source, null, []),
                'hero-power.generated-draw',
                {
                  instanceId: candidate.instanceId,
                  kind: 'card',
                  participantId: options.participantId,
                  zone: 'deck',
                  cardId: candidate.cardId
                }
              )
            }
            break
          case 'draw-cards':
            runHeroPowerAction(
              {
                action: 'draw',
                player: 'self',
                count: effect.count,
                ...(this.heroPowerDrawCost(options.participantId) !== null
                  ? {
                      modifyDrawnCard: {
                        setCost: this.heroPowerDrawCost(options.participantId)
                      }
                    }
                  : {})
              },
              'hero-power.draw'
            )
            break
        }
        this.processDeaths()
        const damageVfxGroup =
          reportedTarget &&
          this.events
            .slice(effectEventStart)
            .find(
              (event): event is EffectDomainEvent =>
                event.type === 'effect-resolved' &&
                event.action === 'damage' &&
                event.sourceInstanceId === source.instanceId &&
                event.actionPath.startsWith('hero-power.') &&
                event.data?.target === reportedTarget.instanceId &&
                event.vfxGroupId !== undefined
            )?.vfxGroupId
        if (damageVfxGroup) lastTargetVfxGroup = damageVfxGroup
        // Preserve the established single-resolution event/reporting boundary.
        // Repeated effects report each hit before firing the one Inspire event.
        if (effectRepeatCount === 1) finishHeroPowerActivation(lastTargetVfxGroup)
        if (
          reportedTarget &&
          reportedBefore &&
          (effect.kind === 'damage-character' ||
            effect.kind === 'damage-enemy-hero' ||
            effect.kind === 'restore-character' ||
            effect.kind === 'restore-and-buff-minion' ||
            effect.kind === 'damage-and-summon-on-kill' ||
            effect.kind === 'damage-and-refresh-after-card' ||
            effect.kind === 'lifesteal-damage')
        ) {
          const currentTarget =
            reportedTarget.kind === 'hero'
              ? this.player(reportedTarget.participantId).hero
              : this.currentMinion(reportedTarget)
          const healthAfter = currentTarget?.health ?? 0
          const armorAfter =
            reportedTarget.kind === 'hero'
              ? this.player(reportedTarget.participantId).hero.armor
              : 0
          const isRestoreEffect =
            effect.kind === 'restore-character' ||
            effect.kind === 'restore-and-buff-minion'
          const reportedAsDamage = !isRestoreEffect || restoreIsDamage
          const amount = reportedAsDamage
            ? Math.max(0, reportedBefore.health - healthAfter) +
              Math.max(0, reportedBefore.armor - armorAfter)
            : effect.kind === 'restore-and-buff-minion' &&
                reportedRestoreAmount !== null
              ? reportedRestoreAmount
              : Math.max(0, healthAfter - reportedBefore.health)
          const attemptedAmount = isRestoreEffect
            ? Math.max(
                0,
                integer(
                  effect.amount *
                    this.effectMultiplier(frame.controllerId, 'heroPowerMultiplier')
                )
              )
            : this.damageAmounts(reportedTarget, effect.amount, frame).displayAmount
          this.events.push(
            reportedAsDamage
              ? {
                  type: 'character-damaged',
                  source: 'hero-power',
                  vfxGroupId: damageVfxGroup ?? undefined,
                  participantId: reportedTarget.participantId,
                  character:
                    reportedTarget.kind === 'hero'
                      ? { kind: 'hero' }
                      : { kind: 'minion', instanceId: reportedTarget.instanceId },
                  amount,
                  attemptedAmount,
                  healthBefore: reportedBefore.health,
                  healthAfter,
                  armorBefore: reportedBefore.armor,
                  armorAfter,
                  destroyed: healthAfter <= 0
                }
              : {
                  type: 'character-healed',
                  participantId: reportedTarget.participantId,
                  character:
                    reportedTarget.kind === 'hero'
                      ? { kind: 'hero' }
                      : { kind: 'minion', instanceId: reportedTarget.instanceId },
                  amount,
                  attemptedAmount,
                  healthBefore: reportedBefore.health,
                  healthAfter
                }
          )
        }
      }
      if (effectRepeatCount > 1) finishHeroPowerActivation(lastTargetVfxGroup)
      const summoned = player.board.filter(
        (minion) => !boardBefore.has(minion.instanceId)
      )
      for (const minion of summoned)
        this.events.push({
          type: 'hero-power-minion-summoned',
          participantId: player.participantId,
          minion: clonePlain(minion) as BoardMinion,
          position: player.board.findIndex(
            (candidate) => candidate.instanceId === minion.instanceId
          )
        })
      if (effect.kind === 'equip-weapon' && player.weapon) {
        this.events.push({
          type: 'weapon-equipped',
          participantId: player.participantId,
          weapon: clonePlain(player.weapon) as BoardWeapon,
          replacedWeapon: weaponBefore
        })
      }
      const nextState = this.commitResolution()
      return {
        accepted: true,
        state: nextState,
        // Keep authored visual impacts, including nested triggered actions. Targeted
        // powers also publish typed outcomes for history; their group prevents replay.
        // Bladestorm has one area-damage result per minion, so retain those direct
        // effect cues for the board presentation.
        events: clonePlain(this.events).filter(
          (event) =>
            event.type !== 'effect-resolved' ||
            event.action === 'freeze' ||
            event.vfxGroupId !== undefined ||
            (effect.kind === 'damage-all-minions' &&
              event.action === 'damage' &&
              event.actionPath.startsWith('hero-power.damage-all-minions.'))
        ) as OpeningMatchEvent[],
        trace: copyPlainArray(this.trace),
        nextEntityOrdinal: this.nextEntityOrdinal,
        triggerEvents: copyPlainArray(this.triggerEvents)
      }
    } catch (error) {
      return this.resolutionFailure(error)
    }
  }

  private scheduledSource(schedule: ScheduledEffect): EntityRef {
    if (schedule.source) {
      return {
        ...this.fromPersistentReference(schedule.source),
        cardId:
          schedule.sourceCardId ?? this.fromPersistentReference(schedule.source).cardId
      }
    }
    const current = this.findEntity(schedule.sourceInstanceId, schedule.controllerId)
    if (current) return current
    const definition = schedule.sourceCardId
      ? cardDefinition(schedule.sourceCardId)
      : undefined
    const kind: RuntimeEntityKind =
      definition?.type === 'Minion'
        ? 'minion'
        : definition?.type === 'Weapon'
          ? 'weapon'
          : 'card'
    const zone: RuntimeZone =
      kind === 'minion' ? 'graveyard' : kind === 'weapon' ? 'weapon' : 'revealed'
    return {
      instanceId: schedule.sourceInstanceId,
      kind,
      participantId: schedule.controllerId,
      zone,
      ...(schedule.sourceCardId ? { cardId: schedule.sourceCardId } : {})
    }
  }

  private scheduledTarget(schedule: ScheduledEffect): EntityRef | null {
    return schedule.target ? this.fromPersistentReference(schedule.target) : null
  }

  private runScheduledEffects(
    trigger: 'start-of-turn' | 'end-of-turn',
    turnNumber: number
  ): void {
    const due = (this.draft.scheduledEffects ?? []).filter(
      (schedule) =>
        schedule.trigger === trigger &&
        (schedule.executeForPlayerId
          ? schedule.executeForPlayerId === this.draft.activePlayerId &&
            schedule.executeOnTurn <= turnNumber
          : schedule.executeOnTurn === turnNumber)
    )
    if (due.length === 0) return
    this.step(`checkpoint.expiration:${trigger}:${turnNumber}`, 'expiration')
    const dueIds = new Set(due.map((schedule) => schedule.id))
    this.draft.scheduledEffects = (this.draft.scheduledEffects ?? []).filter(
      (schedule) => !dueIds.has(schedule.id)
    ) as unknown as DraftState['scheduledEffects']
    for (const schedule of due) {
      const queueSequence = this.step('expiration.' + schedule.id, 'expiration')
      const source = this.scheduledSource(schedule)
      const target = this.scheduledTarget(schedule)
      const event: SemanticEvent = {
        sequence: this.semanticSequence++,
        type: 'card-played',
        source,
        target,
        controllerId: schedule.controllerId,
        ...(target ? { targetControllerId: target.participantId } : {}),
        kind: trigger === 'start-of-turn' ? 'turn-start' : 'turn-end',
        correlation: this.correlationFor(queueSequence)
      }
      const frame = this.frameFor(source, event, target ? [target] : [])
      this.runActions(schedule.actions, frame, `scheduled.${schedule.id}`)
    }
  }

  private runAttachedEffects(
    trigger: 'start-of-turn' | 'end-of-turn',
    turnNumber: number
  ): void {
    const active = this.draft.activePlayerId
    const playerOrder = active
      ? [this.playerIndex(active), this.playerIndex(active) === 0 ? 1 : 0]
      : [0, 1]
    const due: { readonly host: EntityRef; readonly effect: RuntimeAttachedEffect }[] =
      []

    for (const playerIndex of playerOrder) {
      const player = this.draft.players[playerIndex]
      for (const minion of player.board) {
        if (minion.dormant) continue
        const matching = (minion.attachedEffects ?? []).filter(
          (effect) =>
            effect.trigger === trigger &&
            (effect.executeForPlayerId
              ? effect.executeForPlayerId === this.draft.activePlayerId &&
                effect.executeOnTurn <= turnNumber
              : effect.executeOnTurn === turnNumber)
        )
        if (matching.length === 0) continue
        const dueIds = new Set(matching.map((effect) => effect.id))
        minion.attachedEffects = (minion.attachedEffects ?? []).filter(
          (effect) => !dueIds.has(effect.id)
        ) as DraftMinion['attachedEffects']
        const host: EntityRef = {
          instanceId: minion.instanceId,
          kind: 'minion',
          participantId: player.participantId,
          zone: 'board',
          cardId: minion.cardId
        }
        for (const effect of matching) due.push({ host, effect })
      }
    }

    if (due.length === 0) return
    this.step(`checkpoint.attached-effects:${trigger}:${turnNumber}`, 'expiration')
    for (const { host, effect } of due) {
      const queueSequence = this.step('attached-effect.' + effect.id, 'expiration')
      const current = this.findEntity(host.instanceId, host.participantId)
      const source = current?.kind === 'minion' ? current : host
      const event: SemanticEvent = {
        sequence: this.semanticSequence++,
        type: 'card-played',
        source,
        target: source,
        controllerId: effect.controllerId,
        targetControllerId: source.participantId,
        kind: trigger === 'start-of-turn' ? 'turn-start' : 'turn-end',
        correlation: this.correlationFor(queueSequence)
      }
      const frame: EffectFrame = {
        ...this.frameFor(source, event, [source]),
        sourceCardId: effect.sourceCardId,
        controllerId: effect.controllerId
      }
      this.runActions(effect.actions, frame, `attached.${effect.id}`)
    }
  }

  private resetTurnHistory(): void {
    const history = historyOf(this.draft)
    history.cardsPlayedThisTurn = []
    history.cardsCastThisTurn = []
    history.cardsDrawnThisTurn = []
    history.minionsSummonedThisTurn = []
    history.minionsDiedThisTurn = []
    history.damageDealtThisTurn = 0
    history.damageTakenThisTurn = 0
    history.healingThisTurn = 0
    history.armorGainedThisTurn = 0
    this.draft.history = history
  }

  /** Keep owner-relative durations valid when an extra turn interrupts alternation. */
  private prepareTurnTiming(nextPlayerId: PlayerId, nextTurnNumber: number): void {
    for (const player of this.draft.players) {
      const entities = [
        player.hero,
        player.heroPower,
        ...player.board,
        ...player.hand,
        ...player.deck,
        ...(player.weapon ? [player.weapon] : [])
      ]
      const timed = [
        ...(player.pendingCostModifiers ?? []),
        ...entities.flatMap((entity) => [
          ...(entity.enchantments ?? []),
          ...('costAdjustments' in entity ? (entity.costAdjustments ?? []) : []),
          ...('grantedTriggers' in entity ? (entity.grantedTriggers ?? []) : [])
        ])
      ]
      for (const effect of timed) {
        if (effect.startsOnPlayerTurn) {
          effect.startsOnTurn =
            effect.startsOnPlayerTurn === nextPlayerId
              ? nextTurnNumber
              : nextTurnNumber + 1
          effect.expiresOnTurn = effect.startsOnTurn
          if (effect.startsOnPlayerTurn === nextPlayerId)
            delete effect.startsOnPlayerTurn
        }
        if (!effect.expiresBeforePlayerTurn) continue
        effect.expiresOnTurn =
          effect.expiresBeforePlayerTurn === nextPlayerId
            ? nextTurnNumber - 1
            : nextTurnNumber
        if (effect.expiresBeforePlayerTurn === nextPlayerId)
          delete effect.expiresBeforePlayerTurn
      }
      // A frozen opponent must still miss its next opportunity to attack when
      // the current player takes another turn before handing over control.
      if (
        nextPlayerId === this.draft.activePlayerId &&
        player.participantId !== nextPlayerId
      ) {
        for (const character of [player.hero, ...player.board]) {
          if ((character.frozenUntilTurn ?? -1) >= nextTurnNumber)
            character.frozenUntilTurn! += 1
        }
      }
    }
  }

  private prepareNextTurn(player: DraftPlayer): void {
    const maximum = Math.min(MAX_MANA, player.mana.maximum + 1)
    const locked = Math.max(0, Math.min(maximum, player.mana.overloadNextTurn ?? 0))
    player.mana = {
      available: Math.max(0, maximum - locked),
      maximum,
      temporary: 0,
      overloadLocked: locked,
      overloadNextTurn: 0
    }
    player.overload = locked
    player.heroPower.usesThisTurn = 0
    delete player.heroPower.disabledThisTurn
    player.heroPower.available = true
    player.hero.attacksUsedThisTurn = 0
    for (const minion of player.board) {
      minion.attacksUsedThisTurn = 0
      minion.extraAttacksThisTurn = 0
    }
  }

  private returnTemporaryControlledMinion(
    minion: DraftMinion,
    currentPlayer: DraftPlayer,
    controlEnchantment: RuntimeEnchantment,
    path: string
  ): EntityRef {
    minion.enchantments = (minion.enchantments ?? []).filter(
      (enchantment) => enchantment.id !== controlEnchantment.id
    )
    const returningPlayerId = controlEnchantment.returnControllerId
    const currentRef: EntityRef = {
      instanceId: minion.instanceId,
      kind: 'minion',
      participantId: currentPlayer.participantId,
      zone: 'board',
      cardId: minion.cardId
    }
    if (!returningPlayerId || currentPlayer.participantId === returningPlayerId)
      return currentRef

    const returningPlayer = this.player(returningPlayerId)
    if (returningPlayer.board.length >= MAX_BOARD_SIZE) {
      this.directDestroy(
        currentRef,
        this.frameFor(currentRef, null, []),
        `${path}.board-full`
      )
      return currentRef
    }

    const moved = this.takeBoardMinion(currentPlayer, minion.instanceId)
    if (!moved) return currentRef
    moved.minion.controllerId = returningPlayerId
    moved.minion.controllerChangedOnTurn = this.draft.turnNumber
    this.insertBoardMinion(returningPlayer, moved.minion)
    const returnedRef: EntityRef = {
      ...currentRef,
      participantId: returningPlayerId
    }
    this.emit(this.frameFor(returnedRef, null, []), 'return-control', path, {
      target: minion.instanceId,
      controllerId: returningPlayerId
    })
    return returnedRef
  }

  private returnTemporaryControl(path: string): void {
    const candidates = this.draft.players.flatMap((player) =>
      player.board.flatMap((minion) => {
        const controlEnchantment = (minion.enchantments ?? []).find(
          (enchantment) =>
            enchantment.returnControllerId !== undefined &&
            (enchantment.expiresOnTurn ?? this.draft.turnNumber) <=
              this.draft.turnNumber
        )
        return controlEnchantment
          ? [
              {
                minion: minion as DraftMinion,
                currentPlayer: player,
                controlEnchantment
              }
            ]
          : []
      })
    )
    for (const { minion, currentPlayer, controlEnchantment } of candidates) {
      if (minion.health <= 0) continue
      this.returnTemporaryControlledMinion(
        minion,
        currentPlayer,
        controlEnchantment,
        path
      )
    }
    this.recomputeContinuousEffects()
  }

  /** Resolves the complete end/start turn boundary as one atomic command. */
  resolveTurnTransition(options: TurnTransitionRuntimeOptions): EffectResolutionResult {
    this.historyRecorder = new HistoryRecorder(
      this.draft as unknown as OpeningMatchState
    )
    try {
      if (this.draft.phase !== 'turns')
        throw new ResolutionInputError(
          'resolution-failed',
          'Turns have not started yet.'
        )
      if (this.draft.activePlayerId !== options.participantId)
        throw new ResolutionInputError(
          'wrong-controller',
          'Only the active participant can end the turn.'
        )
      const endingPlayer = this.player(options.participantId)
      if (this.draft.players.some((player) => player.hero.health <= 0)) {
        return {
          accepted: true,
          state: this.commitResolution(),
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }
      this.step('checkpoint.turn-end', 'checkpoint')
      const endingHero: EntityRef = {
        instanceId: `${options.participantId}:hero`,
        kind: 'hero',
        participantId: options.participantId,
        zone: 'hero'
      }
      this.emitSemantic({
        type: 'turn-ended',
        source: endingHero,
        target: endingHero,
        controllerId: options.participantId,
        targetControllerId: options.participantId,
        kind: 'turn-end'
      })
      this.runScheduledEffects('end-of-turn', this.draft.turnNumber)
      this.runAttachedEffects('end-of-turn', this.draft.turnNumber)
      for (const owner of this.draft.players) {
        for (const card of [...owner.hand]) {
          if (
            card.temporaryUntilTurn === undefined ||
            card.temporaryUntilTurn > this.draft.turnNumber
          )
            continue
          const ref: EntityRef = {
            instanceId: card.instanceId,
            kind: 'card',
            participantId: owner.participantId,
            zone: 'hand',
            cardId: card.cardId
          }
          this.runAction(
            { action: 'discard', target: { type: 'card', selection: 'event-target' } },
            this.frameFor(
              ref,
              {
                sequence: this.semanticSequence++,
                type: 'card-discarded',
                source: ref,
                target: ref,
                controllerId: owner.participantId
              },
              []
            ),
            'turn-end.temporary'
          )
        }
      }
      this.processDeaths()
      this.returnTemporaryControl('turn-end.return-control')
      this.processDeaths()
      if (this.draft.players.some((player) => player.hero.health <= 0)) {
        const nextState = this.commitResolution()
        return {
          accepted: true,
          state: nextState,
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }

      if (endingPlayer.quest?.goal === 'survive-turns')
        this.advanceAdditionalQuest(endingPlayer.participantId)
      endingPlayer.hero.attack = 0
      const elementalsPlayed = (this.draft.history?.cardsPlayedThisTurn ?? []).filter(
        (cardId) => {
          const definition = cardDefinition(cardId as CardId)
          return definition?.type === 'Minion' && cardHasTribe(definition, 'Elemental')
        }
      ).length
      endingPlayer.elementalPlayedLastTurn = elementalsPlayed > 0
      endingPlayer.elementalsPlayedLastTurn = elementalsPlayed
      endingPlayer.hero.attacksUsedThisTurn = 0
      for (const minion of endingPlayer.board) {
        minion.attacksUsedThisTurn = 0
        minion.extraAttacksThisTurn = 0
      }
      endingPlayer.nextSpellCostsHealth = false
      endingPlayer.nextMurlocCostsHealth = false
      const extraTurnPlayerId = this.draft.extraTurnQueue?.shift()
      let nextPlayerId: PlayerId
      if (extraTurnPlayerId) {
        this.draft.nextRegularPlayerId ??= this.queries.otherPlayer(
          options.participantId
        )
        this.draft.isExtraTurn = true
        nextPlayerId = extraTurnPlayerId
      } else {
        nextPlayerId =
          this.draft.nextRegularPlayerId ??
          this.queries.otherPlayer(options.participantId)
        delete this.draft.nextRegularPlayerId
        delete this.draft.isExtraTurn
      }
      if (this.draft.extraTurnQueue?.length === 0) delete this.draft.extraTurnQueue
      const nextPlayer = this.player(nextPlayerId)
      const nextTurnNumber = this.draft.turnNumber + 1
      this.prepareTurnTiming(nextPlayerId, nextTurnNumber)
      this.draft.turnNumber = nextTurnNumber
      this.draft.activePlayerId = nextPlayer.participantId
      // "This turn" effects expire before the next player's start-of-turn
      // triggers and automatic draw (not after that draw has already resolved).
      this.recomputeContinuousEffects()
      this.prepareNextTurn(nextPlayer)
      this.resetTurnHistory()
      this.draft.turnStartedAtRevision = this.draft.revision + 1
      const dormantProgress = nextPlayer.board.flatMap((minion) => {
        const remaining = minion.dormantTurnsRemaining
        if (!minion.dormant || remaining === undefined) return []
        const definition = cardDefinition(minion.cardId)
        const printedTurns =
          definition?.type === 'Minion' ? definition.dormantTurns : undefined
        // Old checkpoints can lack the original duration. Printed timed
        // dormancy is known; otherwise retain only the remaining known span.
        const total = Math.max(
          remaining,
          minion.dormantTurnsTotal ?? printedTurns ?? remaining
        )
        minion.dormantTurnsTotal = total
        return [
          {
            instanceId: minion.instanceId,
            current: total - Math.max(0, remaining - 1),
            total
          }
        ]
      })
      this.events.push({
        type: 'turn-started',
        ...(this.draft.isExtraTurn ? { isExtraTurn: true } : {}),
        participantId: nextPlayer.participantId,
        turnNumber: nextTurnNumber,
        mana: { ...nextPlayer.mana },
        ...(dormantProgress.length ? { dormantProgress } : {})
      })
      if (
        nextPlayer.quest?.goal === 'fill-board-turns' &&
        nextPlayer.board.length >= MAX_BOARD_SIZE &&
        nextPlayer.quest.lastProgressTurn !== nextTurnNumber
      ) {
        nextPlayer.quest.lastProgressTurn = nextTurnNumber
        this.advanceAdditionalQuest(nextPlayer.participantId)
      }
      // Timed dormancy counts the dormant minion's controller's turns,
      // including extra turns, without resetting its damage or enchantments.
      for (const minion of nextPlayer.board) {
        if (!minion.dormant || minion.dormantTurnsRemaining === undefined) continue
        minion.dormantTurnsRemaining = Math.max(0, minion.dormantTurnsRemaining - 1)
        if (minion.dormantTurnsRemaining === 0) {
          minion.dormant = false
          delete minion.dormantTurnsRemaining
          delete minion.dormantTurnsTotal
        }
      }
      this.recomputeContinuousEffects()
      this.step('checkpoint.turn-start', 'checkpoint')
      const nextHero: EntityRef = {
        instanceId: `${nextPlayer.participantId}:hero`,
        kind: 'hero',
        participantId: nextPlayer.participantId,
        zone: 'hero'
      }
      this.emitSemantic({
        type: 'turn-started',
        source: nextHero,
        target: nextHero,
        controllerId: nextPlayer.participantId,
        targetControllerId: nextPlayer.participantId,
        kind: 'turn-start'
      })
      this.runScheduledEffects('start-of-turn', nextTurnNumber)
      this.runAttachedEffects('start-of-turn', nextTurnNumber)
      this.processDeaths()
      if (this.draft.players.every((player) => player.hero.health > 0)) {
        const drawFrame = this.frameFor(nextHero, null, [])
        this.drawOne(
          nextPlayer.participantId,
          drawFrame,
          'turn-start.draw',
          undefined,
          'turn-start'
        )
        this.processDeaths()
      }
      const nextState = this.commitResolution()
      return {
        accepted: true,
        state: nextState,
        events: clonePlain(this.events) as OpeningMatchEvent[],
        trace: copyPlainArray(this.trace),
        nextEntityOrdinal: this.nextEntityOrdinal,
        triggerEvents: copyPlainArray(this.triggerEvents)
      }
    } catch (error) {
      return this.resolutionFailure(error)
    }
  }

  /** Returns a cloned snapshot with continuous effects derived, without advancing revision or IDs. */
  getDerivedState(): OpeningMatchState {
    const snapshot = clonePlain(this.draft) as DraftState
    snapshot.revision = this.initialState.revision
    snapshot.pendingResolution = this.initialState.pendingResolution ?? false
    snapshot.nextEntityOrdinal = this.initialState.nextEntityOrdinal
    if (this.initialState.effectTrace !== undefined)
      snapshot.effectTrace = clonePlain(
        this.initialState.effectTrace
      ) as unknown as DraftState['effectTrace']
    else delete snapshot.effectTrace
    return snapshot as unknown as OpeningMatchState
  }

  private resolveValidatedPlay(
    options: EffectRuntimeOptions,
    validated: ReturnType<EffectRuntime['validatePlayInput']>
  ): void {
    const player = this.player(options.participantId)
    const effectiveChoice =
      options.choice ??
      (collectChoiceOptions(validated.definition.effects)?.length &&
      this.combinedChooseOneActive(options.participantId)
        ? -1
        : undefined)
    const handIndex = player.hand.findIndex(
      (card) => card.instanceId === options.cardInstanceId
    )
    if (handIndex < 0)
      throw new ResolutionInputError(
        'stale-target',
        'The selected card is no longer in the player hand.'
      )
    const card = this.removeCard({
      instanceId: options.cardInstanceId,
      kind: 'card',
      participantId: options.participantId,
      zone: 'hand',
      cardId: validated.card.cardId
    })
    if (!card)
      throw new ResolutionInputError(
        'stale-target',
        'The selected card is no longer in the player hand.'
      )
    card.zone = 'discarded'
    if (
      validated.definition.type === 'Spell' &&
      !validated.definition.keywords.includes('secret')
    ) {
      this.addToDiscardedCards(player, card)
    }
    const corruptible = player.hand
      .filter((candidate) => {
        const definition = cardDefinition(candidate.cardId)
        return (
          definition?.corruptTo &&
          this.readCost({
            instanceId: candidate.instanceId,
            kind: 'card',
            participantId: options.participantId,
            zone: 'hand',
            cardId: candidate.cardId
          }) < (card.currentCost ?? validated.definition.cost)
        )
      })
      .map((candidate) => candidate.instanceId)
    const costResource = cardCostResource(validated.definition, player)
    if (costResource === 'opponent-health') {
      const opponent = this.player(this.queries.otherPlayer(options.participantId))
      opponent.hero.health = Math.max(
        0,
        opponent.hero.health - validated.input.currentCost
      )
      player.nextCardCostsOpponentHealth = false
    } else if (costResource === 'health') {
      player.hero.health = Math.max(0, player.hero.health - validated.input.currentCost)
      if (validated.definition.type === 'Spell') player.nextSpellCostsHealth = false
      else player.nextMurlocCostsHealth = false
    } else {
      player.mana.available -= validated.input.currentCost
    }
    this.consumePendingCostModifiers(
      validated.card,
      options.participantId,
      this.frameFor(validated.source, null, [])
    )
    this.historyUpdate((history) => {
      history.cardsPlayedThisTurn = [...history.cardsPlayedThisTurn, card.cardId]
      history.cardsPlayedThisGame = [...history.cardsPlayedThisGame, card.cardId]
      if (validated.definition.type === 'Spell') {
        history.cardsCastThisTurn = [...history.cardsCastThisTurn, card.cardId]
        history.spellsCastThisGameByPlayer = {
          ...(history.spellsCastThisGameByPlayer ?? {}),
          [options.participantId]:
            (history.spellsCastThisGameByPlayer?.[options.participantId] ?? 0) + 1
        }
      }
    })
    // Paying the opponent's last Health is terminal before the played card
    // resolves. In particular, healing cannot revive the defeated hero and
    // a subsequent self-damaging spell cannot turn the win into a draw.
    if (
      costResource === 'opponent-health' &&
      this.player(this.queries.otherPlayer(options.participantId)).hero.health <= 0
    ) {
      if (
        validated.definition.type !== 'Spell' ||
        validated.definition.keywords.includes('secret')
      )
        this.addToDiscardedCards(player, card)
      return
    }
    let frame = {
      ...this.frameFor(validated.source, null, validated.chosenTargets),
      choiceIndex: effectiveChoice
    }
    let cardResolved = true
    if (validated.definition.type === 'Minion') {
      const minionCountBeforePlay = countBoardMinions(player.board)
      const summonFrame = frame
      const minion = this.createMinion(
        options.participantId,
        card.cardId,
        frame,
        'play-card.summon',
        card.instanceId,
        options.position,
        undefined,
        card,
        true
      )
      if (!minion) throw new ResolutionInputError('board-full', 'The board is full.')
      // Continuous auras begin applying as soon as the minion enters play,
      // before its Battlecry resolves (for example Brann Bronzebeard).
      this.recomputeContinuousEffects()
      // Capture entrance before Battlecry or Secrets can transform/remove the body.
      // Semantic after-play and after-summon rules below keep their original timing.
      this.events.push({
        type: 'minion-played',
        participantId: options.participantId,
        minion: clonePlain(
          player.board.find((entry) => entry.instanceId === minion.instanceId)!
        ) as BoardMinion,
        position: options.position ?? player.board.length - 1
      })
      frame = {
        ...this.frameFor(minion, null, validated.chosenTargets),
        choiceIndex: effectiveChoice,
        minionCountBeforePlay
      }
      const playedMinionsThisTurn = (this.draft.history?.cardsPlayedThisTurn ?? [])
        .map((cardId) => cardDefinition(cardId as CardId))
        .filter((definition) => definition?.type === 'Minion').length
      if (playedMinionsThisTurn === 1) {
        this.emitCardPlayedSemantic(
          minion,
          minion,
          card,
          'first-minion-played-this-turn'
        )
      }
      this.emitCardPlayedSemantic(minion, minion, card, 'card-played', 'play', {
        minionCountBeforePlay
      })
      for (const adaptationId of player.futureAdaptations ?? []) {
        const adaptation = CARD_CATALOG.get(adaptationId)
        if (adaptation)
          this.runCardBlocks(
            adaptation,
            'cast',
            this.frameFor(minion, null, [minion]),
            'quest.future-adaptation'
          )
      }
      this.runCardBlocks(validated.definition, 'on-play', frame, 'play-card')
      if (!validated.input.skipTargetedBattlecry)
        this.runCardBlocks(
          validated.definition,
          'battlecry',
          frame,
          'play-card',
          options.deferChoice === true
        )
      // currentMinion also resolves graveyard sources; presentation requires a live board entry.
      if (player.board.find((candidate) => candidate.instanceId === minion.instanceId))
        this.emitCardPlayedSemantic(minion, minion, card, 'minion-played', 'play', {
          minionCountBeforePlay
        })
      if (
        player.board.find((candidate) => candidate.instanceId === minion.instanceId)
      ) {
        this.events.push({
          type: 'minion-summoned',
          participantId: options.participantId,
          minion: clonePlain(
            player.board.find(
              (candidate) => candidate.instanceId === minion.instanceId
            )!
          ) as BoardMinion,
          position: player.board.findIndex(
            (candidate) => candidate.instanceId === card.instanceId
          )
        } satisfies MinionSummonedEvent)
        this.emitMinionSummoned(
          summonFrame,
          minion,
          options.participantId,
          card.cardId,
          card.instanceId
        )
      }
    } else if (validated.definition.type === 'Weapon') {
      const replacedWeapon = player.weapon
        ? (clonePlain(player.weapon) as BoardWeapon)
        : null
      this.equip(
        options.participantId,
        card.cardId,
        frame,
        'play-card.equip',
        card.instanceId,
        card.creationOrdinal,
        card
      )
      const weapon = player.weapon
      if (!weapon)
        throw new ResolutionInputError(
          'resolution-failed',
          'The weapon could not be equipped.'
        )
      const target: EntityRef = {
        instanceId: weapon.instanceId,
        kind: 'weapon',
        participantId: options.participantId,
        zone: 'weapon',
        cardId: weapon.cardId
      }
      frame = {
        ...this.frameFor(target, null, validated.chosenTargets),
        choiceIndex: effectiveChoice
      }
      this.emitCardPlayedSemantic(target, target, card, 'card-played')
      this.runCardBlocks(validated.definition, 'on-play', frame, 'play-card')
      this.runCardBlocks(validated.definition, 'battlecry', frame, 'play-card')
      this.events.push({
        type: 'weapon-equipped',
        participantId: options.participantId,
        weapon: clonePlain(weapon) as BoardWeapon,
        replacedWeapon
      })
    } else if (validated.definition.type === 'Hero') {
      const target: EntityRef = {
        instanceId: `${options.participantId}:hero`,
        kind: 'hero',
        participantId: options.participantId,
        zone: 'hero'
      }
      frame = {
        ...this.frameFor(target, null, validated.chosenTargets),
        sourceCardId: card.cardId,
        choiceIndex: effectiveChoice
      }
      this.emitCardPlayedSemantic(validated.source, target, card, 'card-played')
      this.runCardBlocks(validated.definition, 'on-play', frame, 'play-card')
      this.runCardBlocks(validated.definition, 'battlecry', frame, 'play-card')
    } else {
      const isSecret = validated.definition.keywords.includes('secret')
      if (isSecret) {
        if ((player.secrets ?? []).some((secret) => secret.cardId === card.cardId))
          throw new ResolutionInputError(
            'resolution-failed',
            'A copy of that secret is already active.'
          )
      }
      this.emitCardPlayedSemantic(
        validated.source,
        validated.source,
        card,
        'card-played'
      )
      this.runCardBlocks(validated.definition, 'on-play', frame, 'play-card')
      const resolvedTargets = [...validated.chosenTargets]
      for (let index = 0; index < resolvedTargets.length; index += 1) {
        const chosen = resolvedTargets[index]
        if (chosen?.kind !== 'minion') continue
        const targeted = this.emitCardPlayedSemantic(
          validated.source,
          chosen,
          card,
          'spell-targeted-minion'
        )
        if (targeted.redirectTarget) resolvedTargets[index] = targeted.redirectTarget
      }
      const castEvent = this.emitCardPlayedSemantic(
        validated.source,
        resolvedTargets[0] ?? validated.source,
        card,
        'spell-cast',
        'cast',
        { spellTargets: resolvedTargets }
      )
      if (!castEvent.cancelled) {
        const castFrame = {
          ...this.frameFor(validated.source, null, resolvedTargets),
          choiceIndex: effectiveChoice
        }
        if (isSecret) {
          const secret: SecretState = {
            instanceId: card.instanceId,
            cardId: card.cardId,
            ownerId: options.participantId,
            controllerId: options.participantId,
            creationOrdinal: card.creationOrdinal ?? this.nextEntityOrdinal++,
            playOrder: this.nextEntityOrdinal++,
            revealed: false
          }
          this.appendSecret(player, secret)
          this.historyUpdate((history) => {
            history.secretsPlayedThisGameByPlayer = {
              ...(history.secretsPlayedThisGameByPlayer ?? {}),
              [options.participantId]:
                (history.secretsPlayedThisGameByPlayer?.[options.participantId] ?? 0) +
                1
            }
          })
          const target: EntityRef = {
            instanceId: secret.instanceId,
            kind: 'secret',
            participantId: options.participantId,
            zone: 'secret',
            cardId: card.cardId
          }
          this.emitCardPlayedSemantic(target, target, card, 'secret-played', 'play', {
            playedFromHand: true
          })
          this.runCardBlocks(
            validated.definition,
            'on-secret-played',
            castFrame,
            'play-card'
          )
        } else {
          this.runCardBlocks(validated.definition, 'cast', castFrame, 'play-card')
        }
        // Original rules discover listeners after the spell and its deaths,
        // so a Pyromancer summoned by this spell can also trigger.
        this.processDeaths()
        const spellTarget = resolvedTargets[0] ?? validated.source
        const currentTarget = this.allEntities().find(
          (entity) => entity.instanceId === spellTarget.instanceId
        )
        // Keep the original minion target even if it left the board, but use
        // its new controller when the spell moved it to the other player.
        this.emitCardPlayedSemantic(
          validated.source,
          {
            ...spellTarget,
            participantId: currentTarget?.participantId ?? spellTarget.participantId
          },
          card,
          'spell-resolved',
          'cast'
        )
      } else {
        cardResolved = false
        if (isSecret) this.addToDiscardedCards(player, card)
      }
    }
    for (const instanceId of corruptible) {
      const candidate = player.hand.find((entry) => entry.instanceId === instanceId)
      const upgradedId = candidate
        ? cardDefinition(candidate.cardId)?.corruptTo
        : undefined
      const upgraded = upgradedId ? cardDefinition(upgradedId) : undefined
      if (!candidate || !upgraded) continue
      candidate.cardId = upgraded.id
      candidate.baseCost = upgraded.cost
      candidate.currentCost =
        upgraded.cost +
        (candidate.costAdjustments ?? []).reduce(
          (sum, adjustment) => sum + adjustment.amount,
          0
        )
      if (upgraded.type === 'Minion') {
        candidate.attack = upgraded.attack
        candidate.health = upgraded.health
      }
    }
    this.processDeaths()
    if (cardResolved && !options.deferChoice)
      this.finishCardPlay(options.participantId, card)
  }

  private finishCardPlay(participantId: PlayerId, card: OpeningCard): void {
    const pending = this.draft.pendingDiscover ?? this.draft.pendingCardChoice
    if (pending) {
      const afterCardPlays = pending.afterCardPlays ?? []
      if (!afterCardPlays.some((entry) => entry.card.instanceId === card.instanceId))
        pending.afterCardPlays = [
          ...afterCardPlays,
          { participantId, card: clonePlain(card) as DraftCard }
        ]
      return
    }
    const source: EntityRef = {
      instanceId: card.instanceId,
      participantId,
      cardId: card.cardId,
      kind: 'card',
      zone: 'discarded'
    }
    this.emitCardPlayedSemantic(source, source, card as DraftCard, 'card-resolved')
    this.processDeaths()
  }

  resolveCardPlay(options: EffectRuntimeOptions): EffectResolutionResult {
    this.historyRecorder = new HistoryRecorder(
      this.draft as unknown as OpeningMatchState
    )
    try {
      const validated = this.validatePlayInput(options)
      this.step('checkpoint.card-play', 'checkpoint')
      this.resolveValidatedPlay(options, validated)
      if (
        options.deferChoice === true &&
        this.draft.players.every((player) => player.hero.health > 0)
      ) {
        const pendingOptions = this.choiceOptionsFor(validated.definition)
        this.draft.pendingCardChoice = {
          participantId: options.participantId,
          sourceCardInstanceId: options.cardInstanceId,
          sourceCardId: validated.card.cardId,
          options: clonePlain(pendingOptions) as Mutable<CardChoiceOption[]>
        }
        this.finishCardPlay(options.participantId, validated.card)
        this.events.push({
          type: 'card-choice-started',
          participantId: options.participantId,
          sourceCardInstanceId: options.cardInstanceId,
          sourceCardId: validated.card.cardId,
          options: pendingOptions
        })
      }
      this.recomputeContinuousEffects()
      this.resolveFourHorsemen()
      const nextState = clonePlain(this.draft) as DraftState
      nextState.revision = this.draft.revision + 1
      nextState.pendingResolution = false
      nextState.nextEntityOrdinal = this.nextEntityOrdinal
      if (this.recordTrace)
        nextState.effectTrace = [
          ...(this.initialState.effectTrace ?? []),
          ...this.trace
        ]
      else delete nextState.effectTrace
      const endedPlayer = nextState.players.find((player) => player.hero.health <= 0)
      if (endedPlayer) {
        if (nextState.players.every((player) => player.hero.health <= 0)) {
          this.step('checkpoint.match-end', 'match-end')
          nextState.phase = 'ended'
          nextState.activePlayerId = null
          nextState.winnerId = null
          nextState.loserId = null
          this.events.push({
            type: 'match-ended',
            winnerId: null,
            loserId: null,
            reason: 'simultaneous-hero-lethal'
          })
        } else {
          const winner = nextState.players.find(
            (player) => player.participantId !== endedPlayer.participantId
          )
          if (winner) {
            this.step('checkpoint.match-end', 'match-end')
            nextState.phase = 'ended'
            nextState.activePlayerId = null
            nextState.winnerId = winner.participantId
            nextState.loserId = endedPlayer.participantId
            this.events.push({
              type: 'match-ended',
              winnerId: winner.participantId,
              loserId: endedPlayer.participantId,
              reason: 'hero-health-depleted'
            })
          }
        }
      }
      assertOpeningMatchInvariants(nextState as unknown as OpeningMatchState)
      return {
        accepted: true,
        state: clonePlain(nextState) as unknown as OpeningMatchState,
        events: clonePlain(this.events) as OpeningMatchEvent[],
        trace: copyPlainArray(this.trace),
        nextEntityOrdinal: this.nextEntityOrdinal,
        triggerEvents: copyPlainArray(this.triggerEvents)
      }
    } catch (error) {
      return this.resolutionFailure(error)
    }
  }

  /** Automatic plays retain the selected copy's enhancements and use legal random inputs. */
  private playDiscoveredCopy(participantId: PlayerId, template: OpeningCard): void {
    const player = this.player(participantId)
    const definition = cardDefinition(template.cardId)
    if (!definition || (definition.type === 'Spell' && definition.quest)) return
    if (definition.type === 'Minion' && player.board.length >= MAX_BOARD_SIZE) return
    if (
      definition.keywords.includes('secret') &&
      ((player.secrets?.length ?? 0) >= 5 ||
        player.secrets?.some((secret) => secret.cardId === definition.id))
    )
      return
    const card: DraftCard = {
      ...(clonePlain(template) as DraftCard),
      instanceId: this.allocateId(`${participantId}:automatic-copy`),
      startedInDeck: false,
      ownerId: participantId,
      controllerId: participantId,
      zone: 'hand',
      revealed: true
    }
    // This staging entry is consumed synchronously, never presented or counted as hand generation.
    player.hand.push(card)
    this.automaticChoiceDepth += 1
    try {
      const count = this.choiceCountFor(definition, participantId)
      const choice = count ? Math.floor(this.rng.next() * count) : undefined
      const input = this.playInput(participantId, card.instanceId, choice, true)
      if (!input) return
      const source: EntityRef = {
        instanceId: card.instanceId,
        kind: 'card',
        participantId,
        zone: 'hand',
        cardId: card.cardId
      }
      const chosenTargets = this.randomTargetAssignment(
        input.randomizedTargetSelectors ?? input.targetSelectors,
        {
          ...this.frameFor(source, null, []),
          choiceIndex: choice,
          prospectiveCardPlay: true
        }
      )
      if (!chosenTargets) return
      this.resolveValidatedPlay(
        {
          state: this.draft as unknown as OpeningMatchState,
          participantId,
          cardInstanceId: card.instanceId,
          ...(definition.type === 'Minion' ? { position: player.board.length } : {}),
          ...(choice === undefined ? {} : { choice })
        },
        { card, definition, source, chosenTargets, input: { ...input, currentCost: 0 } }
      )
    } finally {
      this.automaticChoiceDepth -= 1
      // Illegal automatic plays fizzle without occupying hand space.
      player.hand = player.hand.filter((entry) => entry.instanceId !== card.instanceId)
    }
  }

  private afterDiscover(
    pending: NonNullable<DraftState['pendingDiscover']>,
    selectedInstanceId: string
  ): void {
    const participantId = pending.participantId
    if (this.player(participantId).quest?.goal === 'discover-card')
      this.advanceAdditionalQuest(participantId)
    const player = this.player(participantId)
    const weapon = player.weapon
    if (
      pending.fromHeroPower ||
      !weapon ||
      weapon.cardId !== 'journey_to_ungoro_the_origin_stone' ||
      weapon.durability <= 0
    )
      return
    const ref: EntityRef = {
      instanceId: weapon.instanceId,
      kind: 'weapon',
      participantId,
      zone: 'weapon',
      cardId: weapon.cardId
    }
    // Reserve this trigger's charge before any nested Discover can fire again.
    if (this.applyWeaponDurabilityLoss(ref, 1)) this.queueWeaponDeath(ref)
    for (const candidate of pending.candidates) {
      if (candidate.instanceId !== selectedInstanceId)
        this.playDiscoveredCopy(participantId, candidate)
      if (this.draft.players.some((entry) => entry.hero.health <= 0)) break
    }
  }

  private selectDiscoverCandidate(
    pending: NonNullable<DraftState['pendingDiscover']>,
    options: Pick<PendingDiscoverRuntimeOptions, 'participantId' | 'cardInstanceId'>
  ): EntityRef | null {
    const player = this.player(options.participantId)
    const selectedCandidate = pending.candidates.find(
      (card) => card.instanceId === options.cardInstanceId
    )!
    if (pending.drawChosen) {
      const source = this.findEntity(
        pending.sourceCardInstanceId,
        options.participantId
      ) ?? {
        instanceId: pending.sourceCardInstanceId,
        kind: 'card' as const,
        participantId: options.participantId,
        zone: 'discarded' as const,
        cardId: pending.publicSourceCardId
      }
      const ref: EntityRef = {
        instanceId: selectedCandidate.instanceId,
        kind: 'card',
        participantId: options.participantId,
        zone: 'deck',
        cardId: selectedCandidate.cardId
      }
      if (!this.currentCard(ref))
        throw new ResolutionInputError(
          'stale-target',
          'The selected minion is no longer in the deck.'
        )
      const drawn = this.drawOne(
        options.participantId,
        this.frameFor(source, null, []),
        'discover.draw',
        ref
      )
      if (drawn && pending.temporary) {
        const card = this.currentCard(drawn)
        if (card) card.temporaryUntilTurn = this.draft.turnNumber
        this.updateDrawnCardEvent(drawn)
      }
      this.afterDiscover(pending, selectedCandidate.instanceId)
      return drawn
    }
    const candidatesAreCopies =
      pending.origin === 'generated' ||
      pending.origin === 'deck-copy' ||
      pending.origin === 'dead-minions' ||
      pending.origin === 'opponent-deck' ||
      pending.origin === 'opponent-deck-guess'
    let selectedRef: EntityRef | null = null
    for (const candidate of pending.candidates) {
      const candidateRef: EntityRef = {
        instanceId: candidate.instanceId,
        kind: 'card',
        participantId: options.participantId,
        zone: 'revealed',
        cardId: candidate.cardId
      }
      const card = this.currentCard(candidateRef)
      if (!card || card.zone !== 'revealed')
        throw new ResolutionInputError(
          'stale-target',
          'A Discover candidate is no longer available.'
        )
      const removed = this.removeCard(candidateRef)
      if (!removed)
        throw new ResolutionInputError(
          'stale-target',
          'A Discover candidate is no longer available.'
        )
      if (candidate.instanceId === selectedCandidate.instanceId) {
        if (pending.setChosenCost !== undefined) {
          removed.currentCost = pending.setChosenCost
          removed.costAdjustments = [
            {
              id: this.allocateId('discover-cost'),
              sourceInstanceId: pending.sourceCardInstanceId,
              amount:
                pending.setChosenCost -
                (removed.baseCost ?? cardDefinition(removed.cardId)?.cost ?? 0)
            }
          ]
        }
        if (pending.destination === 'board') {
          const source = this.findEntity(
            pending.sourceCardInstanceId,
            options.participantId
          ) ?? {
            instanceId: pending.sourceCardInstanceId,
            kind: 'card' as const,
            participantId: options.participantId,
            zone: 'discarded' as const,
            cardId: pending.publicSourceCardId
          }
          // A full board consumes the selection without adding or burning a hand card.
          selectedRef = this.createMinion(
            options.participantId,
            removed.cardId,
            this.frameFor(source, null, []),
            'discover.summon',
            removed.instanceId,
            undefined,
            undefined,
            removed
          )
        } else if (pending.origin === 'dead-minions') {
          selectedRef = candidateRef
        } else if (
          pending.origin === 'opponent-deck-guess' &&
          candidate.instanceId !== pending.correctCandidateInstanceId
        ) {
          selectedRef = null
        } else if (player.hand.length >= MAX_HAND_SIZE) {
          this.addToDiscardedCards(player, {
            ...removed,
            zone: 'discarded',
            revealed: false
          })
          this.events.push({
            type: 'card-burned',
            participantId: options.participantId,
            card: clonePlain({
              ...removed,
              zone: 'discarded',
              revealed: false
            }) as OpeningCard
          })
        } else {
          const handCard: DraftCard = {
            ...removed,
            zone: 'hand',
            revealed: true,
            knownTo: [options.participantId]
          }
          this.applyCardZones(
            player,
            insertCardIntoPlayer(
              player as unknown as OpeningPlayerState,
              handCard,
              'hand'
            ) as DraftPlayer
          )
          this.recordCardAddedToHand(options.participantId, handCard.cardId)
          selectedRef = {
            instanceId: handCard.instanceId,
            kind: 'card',
            participantId: options.participantId,
            zone: 'hand',
            cardId: handCard.cardId
          }
          this.events.push({
            type: 'card-drawn',
            participantId: options.participantId,
            card: clonePlain(handCard) as OpeningCard
          })
          if (selectedRef.cardId) {
            const source = this.findEntity(
              pending.sourceCardInstanceId,
              options.participantId
            ) ?? {
              instanceId: pending.sourceCardInstanceId,
              kind: 'hero-power' as const,
              participantId: options.participantId,
              zone: 'hero-power' as const
            }
            this.advanceQuestForAddedCard(
              options.participantId,
              selectedRef.cardId,
              this.frameFor(source, null, [])
            )
          }
        }
      } else if (!candidatesAreCopies) {
        this.addToDiscardedCards(player, {
          ...removed,
          zone: 'discarded',
          revealed: false
        })
      }
    }
    this.afterDiscover(pending, selectedCandidate.instanceId)
    return selectedRef
  }

  resolvePendingDiscoverChoice(
    options: PendingDiscoverRuntimeOptions
  ): EffectResolutionResult {
    this.historyRecorder = new HistoryRecorder(
      this.draft as unknown as OpeningMatchState
    )
    try {
      const pending = this.draft.pendingDiscover
      if (!pending)
        throw new ResolutionInputError(
          'missing-input',
          'No Discover choice is pending.'
        )
      if (
        pending.participantId !== options.participantId ||
        !pending.candidates.some((card) => card.instanceId === options.cardInstanceId)
      )
        throw new ResolutionInputError(
          'invalid-target',
          'The selected card is not a Discover candidate.'
        )
      const selectedRef = this.selectDiscoverCandidate(pending, options)

      const queuedNext =
        pending.queued && pending.queued.length > 0
          ? {
              ...pending.queued[0]!,
              ...(pending.queued.length > 1 ? { queued: pending.queued.slice(1) } : {})
            }
          : undefined
      this.draft.pendingDiscover = undefined
      const continuation = pending.continuation
      if (continuation) {
        const source =
          this.findEntity(
            continuation.source.instanceId,
            continuation.source.participantId
          ) ?? (continuation.source as EntityRef)
        const continuationFrame = {
          ...this.frameFor(
            source,
            continuation.event
              ? (continuation.event as unknown as SemanticEvent)
              : null,
            continuation.chosenTargets as EntityRef[]
          ),
          choiceIndex: continuation.choiceIndex
        }
        if (continuation.storeAs && selectedRef)
          continuationFrame.stored.set(continuation.storeAs, [selectedRef])
        this.runActions(
          continuation.actions,
          continuationFrame,
          continuation.actionPath
        )
      }
      if (
        !this.draft.pendingDiscover &&
        this.draft.pendingCardChoice?.resolution?.type === 'effect-actions'
      )
        this.announcePendingCardChoice()
      const nestedPending = (
        this.draft as unknown as {
          pendingDiscover?: Mutable<PendingDiscoverChoice>
        }
      ).pendingDiscover
      if (nestedPending) {
        if (queuedNext)
          nestedPending.queued = [
            ...(nestedPending.queued ?? []),
            queuedNext as unknown as Mutable<Omit<PendingDiscoverChoice, 'queued'>>
          ]
      } else {
        this.draft.pendingDiscover = queuedNext as DraftState['pendingDiscover']
        if (queuedNext)
          this.events.push({
            type: 'discover-started',
            participantId: queuedNext.participantId,
            sourceCardInstanceId: queuedNext.sourceCardInstanceId,
            candidates: clonePlain(queuedNext.candidates) as OpeningCard[]
          })
      }
      this.processDeaths()
      const nextState = this.commitResolution()
      return {
        accepted: true,
        state: nextState,
        events: clonePlain(this.events) as OpeningMatchEvent[],
        trace: copyPlainArray(this.trace),
        nextEntityOrdinal: this.nextEntityOrdinal,
        triggerEvents: copyPlainArray(this.triggerEvents)
      }
    } catch (error) {
      return this.resolutionFailure(error)
    }
  }

  private advancePendingCardChoice(
    pending: NonNullable<DraftState['pendingCardChoice']>
  ): void {
    const [next, ...queued] = pending.queued ?? []
    this.draft.pendingCardChoice = next
      ? { ...next, ...(queued.length > 0 ? { queued } : {}) }
      : undefined
  }

  private liveAdaptTargets(
    targetInstanceIds: readonly string[],
    participantId: PlayerId
  ): EntityRef[] {
    return targetInstanceIds.flatMap((instanceId) => {
      const target = this.findEntity(instanceId, participantId)
      return target?.kind === 'minion' &&
        target.zone === 'board' &&
        (this.currentMinion(target)?.health ?? 0) > 0
        ? [target]
        : []
    })
  }

  private createAdaptChoice(
    participantId: PlayerId,
    targetInstanceIds: readonly string[],
    sourceCardId: CardId,
    remaining: number,
    historySource?: { readonly instanceId: string; readonly cardId: CardId }
  ): Omit<PendingCardChoice, 'queued'> {
    const names = [
      'crackling_shield',
      'flaming_claws',
      'living_spores',
      'lightning_speed',
      'liquid_membrane',
      'massive',
      'volcanic_might',
      'rocky_carapace',
      'shrouding_mist',
      'poison_spit'
    ]
    const options = this.shuffle(
      names.map((name) => CARD_CATALOG.require(`journey_to_ungoro_${name}`))
    ).slice(0, 3)
    return {
      participantId,
      sourceCardInstanceId: targetInstanceIds[0]!,
      sourceCardId,
      options: options.map((definition, choice) => ({
        choice,
        label: definition.name,
        presentationCardId: definition.id
      })),
      resolution: {
        type: 'adapt',
        targetInstanceIds,
        remaining,
        historySource,
        ...(sourceCardId === 'journey_to_ungoro_ashalon_ridge_guardian'
          ? { appliesToFutureMinions: true }
          : {})
      }
    }
  }

  private effectChoiceSelectors(
    actions: readonly unknown[]
  ): readonly Readonly<Record<string, unknown>>[] {
    const selectors: { selector: Readonly<Record<string, unknown>>; path: string }[] =
      []
    collectTargetSelectors(actions, '', selectors)
    return selectors.map((entry) => entry.selector)
  }

  private announcePendingCardChoice(): void {
    let pending = this.draft.pendingCardChoice
    while (
      pending?.resolution?.type === 'adapt' &&
      !this.liveAdaptTargets(
        pending.resolution.targetInstanceIds,
        pending.participantId
      ).length
    ) {
      this.advancePendingCardChoice(pending)
      pending = this.draft.pendingCardChoice
    }
    if (!pending || this.draft.pendingDiscover) return
    if (pending.resolution?.type === 'effect-actions') {
      const resolution = pending.resolution
      if (resolution.battlecry) {
        this.events.push(clonePlain(resolution.battlecry))
        delete resolution.battlecry
      }
      const frame = this.frameFor(resolution.source as EntityRef, null, [])
      pending.options = pending.options.map((option) => ({
        ...option,
        legalTargetOptions:
          this.targetRandomizerCount() > 0
            ? []
            : this.effectChoiceSelectors(resolution.actions[option.choice]!).map(
                (selector) =>
                  this.legalInputCandidates(selector, frame)
                    .map(publicTarget)
                    .filter((target): target is CardPlayTargetRef => target !== null)
              )
      }))
    }
    this.events.push({
      type: 'card-choice-started',
      participantId: pending.participantId,
      sourceCardInstanceId: pending.sourceCardInstanceId,
      sourceCardId: pending.sourceCardId,
      options: clonePlain(pending.options),
      ...(pending.prompt ? { prompt: pending.prompt } : {})
    })
  }

  resolvePendingCardChoice(
    options: PendingCardChoiceRuntimeOptions
  ): EffectResolutionResult {
    this.historyRecorder = new HistoryRecorder(
      this.draft as unknown as OpeningMatchState
    )
    try {
      const pending = this.draft.pendingCardChoice
      if (!pending)
        throw new ResolutionInputError('missing-input', 'No card choice is pending.')
      if (
        pending.participantId !== options.participantId ||
        pending.sourceCardInstanceId !== options.sourceCardInstanceId
      )
        throw new ResolutionInputError(
          'wrong-controller',
          'Only the pending Choice owner may select this option.'
        )
      if (!pending.options.some((option) => option.choice === options.choice))
        throw new ResolutionInputError('extra-input', 'The selected choice is invalid.')
      if (pending.resolution?.type === 'effect-actions') {
        const resolution = pending.resolution
        const actions = resolution.actions[options.choice]!
        const frame = this.frameFor(resolution.source as EntityRef, null, [])
        const candidates = this.effectChoiceSelectors(actions).map((selector) =>
          this.legalInputCandidates(selector, frame)
        )
        const empty = candidates.some((entries) => entries.length === 0)
        const randomized = this.targetRandomizerCount() > 0
        if (randomized && options.targets?.length)
          throw new ResolutionInputError('extra-input', 'Targets are chosen randomly.')
        const requested =
          randomized && !empty
            ? candidates.map((entries) =>
                publicTarget(entries[Math.floor(this.rng.next() * entries.length)]!)!
              )
            : (options.targets ?? [])
        if (requested.length !== (empty ? 0 : candidates.length))
          throw new ResolutionInputError(
            'missing-input',
            'The choice requires its legal targets.'
          )
        const chosen = requested.map((target, index) => {
          const entity = findRequestedTarget(this, target)
          if (
            !entity ||
            !candidates[index]!.some(
              (candidate) => entityKey(candidate) === entityKey(entity)
            )
          )
            throw new ResolutionInputError('illegal-target', 'Invalid choice target.')
          return entity
        })
        this.advancePendingCardChoice(pending)
        if (!empty)
          this.runActions(
            actions,
            this.frameFor(resolution.source as EntityRef, null, chosen),
            resolution.actionPath + '.choice[' + options.choice + ']'
          )
        this.processDeaths()
        this.announcePendingCardChoice()
        return {
          accepted: true,
          state: this.commitResolution(),
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }
      if ((options.targets?.length ?? 0) > 0)
        throw new ResolutionInputError(
          'extra-input',
          'This choice does not accept targets.'
        )
      if (pending.resolution?.type === 'adapt') {
        const selected = pending.options.find(
          (option) => option.choice === options.choice
        )
        const definition = selected?.presentationCardId
          ? CARD_CATALOG.get(selected.presentationCardId)
          : undefined
        const targets = this.liveAdaptTargets(
          pending.resolution.targetInstanceIds,
          pending.participantId
        )
        if (!definition)
          throw new ResolutionInputError(
            'extra-input',
            'The Adapt option is unavailable.'
          )
        for (const target of targets) {
          const frame = this.frameFor(target, null, [target])
          this.runCardBlocks(definition, 'cast', frame, 'pending-choice.adapt')
        }
        if (pending.resolution.appliesToFutureMinions)
          this.player(pending.participantId).futureAdaptations = [
            ...(this.player(pending.participantId).futureAdaptations ?? []),
            definition.id
          ]
        this.processDeaths()
        const remainingTargets = this.liveAdaptTargets(
          pending.resolution.targetInstanceIds,
          pending.participantId
        )
        if (pending.resolution.remaining > 1 && remainingTargets.length > 0) {
          const nextAdapt = clonePlain(
            this.createAdaptChoice(
              pending.participantId,
              remainingTargets.map((target) => target.instanceId),
              pending.sourceCardId,
              pending.resolution.remaining - 1,
              pending.resolution.historySource
            )
          ) as NonNullable<DraftState['pendingCardChoice']>
          this.draft.pendingCardChoice = {
            ...nextAdapt,
            ...(pending.queued?.length ? { queued: pending.queued } : {})
          }
        } else this.advancePendingCardChoice(pending)
        this.announcePendingCardChoice()
        const nextState = this.commitResolution()
        return {
          accepted: true,
          state: nextState,
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }
      if (pending.resolution?.type === 'build-a-beast') {
        const resolution = pending.resolution
        const selected = pending.options.find(
          (option) => option.choice === options.choice
        )?.presentationCardId
        if (!selected)
          throw new ResolutionInputError(
            'stale-target',
            'The selected Beast is unavailable.'
          )
        if (resolution.stage === 'first') {
          const offers = zombeastPoolOffers(CARD_CATALOG.all, 'second', () =>
            this.rng.next()
          )
          this.draft.pendingCardChoice = {
            ...pending,
            prompt: `Build-a-Beast: Combine ${CARD_CATALOG.require(selected).name} with a second Beast`,
            options: offers.map((card, choice) => ({
              choice,
              label: card.name,
              presentationCardId: card.id
            })),
            resolution: { ...resolution, stage: 'second', firstBeast: selected }
          }
        } else {
          if (!resolution.firstBeast)
            throw new ResolutionInputError(
              'stale-target',
              'The first Beast is unavailable.'
            )
          const cardId = zombeastId(resolution.firstBeast, selected)
          if (!CARD_CATALOG.get(cardId))
            throw new ResolutionInputError(
              'resolution-failed',
              'The selected Beasts have no recipe.'
            )
          const source: EntityRef = {
            instanceId: pending.sourceCardInstanceId,
            kind: 'hero',
            participantId: pending.participantId,
            zone: 'hero',
            cardId: pending.sourceCardId
          }
          this.advancePendingCardChoice(pending)
          this.addCardToHand(
            pending.participantId,
            cardId,
            {
              ...this.frameFor(source, null, []),
              isHeroPower: true
            },
            'pending-choice.build-a-beast'
          )
          this.processDeaths()
        }
        this.announcePendingCardChoice()
        const nextState = this.commitResolution()
        return {
          accepted: true,
          state: nextState,
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }
      if (pending.resolution?.type === 'kazakus-potion') {
        const resolution = pending.resolution
        const selected = pending.options.find(
          (option) => option.choice === options.choice
        )
        if (!selected)
          throw new ResolutionInputError(
            'extra-input',
            'The selected choice is invalid.'
          )
        if (resolution.stage === 'cost') {
          const costOption = resolution.costOptions[options.choice]
          if (!costOption)
            throw new ResolutionInputError(
              'stale-target',
              'The potion cost is unavailable.'
            )
          const nextPending = firstPotionIngredientChoice(
            pending,
            resolution.costOptions,
            costOption,
            this.rng
          )
          this.draft.pendingCardChoice =
            nextPending as unknown as DraftState['pendingCardChoice']
          this.events.push({
            type: 'card-choice-started',
            participantId: pending.participantId,
            sourceCardInstanceId: pending.sourceCardInstanceId,
            sourceCardId: pending.sourceCardId,
            options: nextPending.options
          })
          const nextState = this.commitResolution()
          return {
            accepted: true,
            state: nextState,
            events: clonePlain(this.events) as OpeningMatchEvent[],
            trace: copyPlainArray(this.trace),
            nextEntityOrdinal: this.nextEntityOrdinal,
            triggerEvents: copyPlainArray(this.triggerEvents)
          }
        }
        if (resolution.stage === 'first-ingredient') {
          const firstIngredient = resolution.firstIngredientOffers?.[options.choice]
          const costOption = resolution.selectedCostOption
          if (!firstIngredient || !costOption)
            throw new ResolutionInputError(
              'stale-target',
              'The first potion ingredient is unavailable.'
            )
          const offers = potionIngredientOffers(
            costOption.ingredientPool.filter((cardId) => cardId !== firstIngredient),
            this.rng
          )
          if (offers.length < 1)
            throw new ResolutionInputError(
              'resolution-failed',
              'The potion has no valid second ingredient.'
            )
          const nextPending: Omit<PendingCardChoice, 'queued'> = {
            ...pending,
            options: ingredientChoiceOptions(offers),
            resolution: {
              type: 'kazakus-potion',
              stage: 'second-ingredient',
              costOptions: resolution.costOptions,
              selectedCostOption: costOption,
              firstIngredientOffers: resolution.firstIngredientOffers,
              selectedFirstIngredient: firstIngredient,
              secondIngredientOffers: offers
            }
          }
          this.draft.pendingCardChoice =
            nextPending as unknown as DraftState['pendingCardChoice']
          this.events.push({
            type: 'card-choice-started',
            participantId: pending.participantId,
            sourceCardInstanceId: pending.sourceCardInstanceId,
            sourceCardId: pending.sourceCardId,
            options: nextPending.options
          })
          const nextState = this.commitResolution()
          return {
            accepted: true,
            state: nextState,
            events: clonePlain(this.events) as OpeningMatchEvent[],
            trace: copyPlainArray(this.trace),
            nextEntityOrdinal: this.nextEntityOrdinal,
            triggerEvents: copyPlainArray(this.triggerEvents)
          }
        }
        const secondIngredient = resolution.secondIngredientOffers?.[options.choice]
        const firstIngredient = resolution.selectedFirstIngredient
        const costOption = resolution.selectedCostOption
        if (!firstIngredient || !secondIngredient || !costOption)
          throw new ResolutionInputError(
            'stale-target',
            'The selected potion ingredients are unavailable.'
          )
        const recipe = costOption.recipes.find(
          (candidate) =>
            candidate.ingredients.length === 2 &&
            candidate.ingredients.includes(firstIngredient) &&
            candidate.ingredients.includes(secondIngredient)
        )
        if (!recipe)
          throw new ResolutionInputError(
            'resolution-failed',
            'The selected potion ingredients have no recipe.'
          )
        const source = this.findEntity(
          pending.sourceCardInstanceId,
          pending.participantId
        ) ?? {
          instanceId: pending.sourceCardInstanceId,
          kind: 'minion' as const,
          participantId: pending.participantId,
          zone: 'graveyard' as const,
          cardId: pending.sourceCardId
        }
        this.advancePendingCardChoice(pending)
        this.addCardToHand(
          pending.participantId,
          recipe.cardId,
          this.frameFor(source, null, []),
          'pending-choice.kazakus-potion'
        )
        this.processDeaths()
        this.announcePendingCardChoice()
        const nextState = this.commitResolution()
        return {
          accepted: true,
          state: nextState,
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }

      if (pending.resolution?.type === 'hero-power-use') {
        const player = this.player(options.participantId)
        if (player.heroPower.id !== pending.resolution.heroPowerId)
          throw new ResolutionInputError(
            'stale-target',
            'The selected hero power is no longer available.'
          )
        this.draft.pendingCardChoice = undefined
        return this.resolveHeroPower({
          state: this.draft as unknown as OpeningMatchState,
          rng: this.rng,
          participantId: options.participantId,
          choice: options.choice,
          nextEntityOrdinal: this.nextEntityOrdinal,
          recordTrace: this.recordTrace
        })
      }

      if (pending.resolution?.type === 'hero-power') {
        const powerId = pending.resolution.heroPowerIds[options.choice]
        const definition = powerId ? HERO_POWER_CATALOG.get(powerId) : undefined
        if (!definition)
          throw new ResolutionInputError(
            'stale-target',
            'The selected hero power is unavailable.'
          )
        const player = this.player(options.participantId)
        const previous = player.heroPower
        player.heroPower = {
          id: definition.id,
          creationOrdinal: previous.creationOrdinal,
          cost: definition.cost,
          baseCost: definition.cost,
          available: true,
          usesThisTurn: 0,
          targetType: definition.targeting,
          targetingGranted: definition.targeting,
          enchantments: []
        }
        this.events.push({
          type: 'hero-power-replaced',
          participantId: options.participantId,
          previousHeroPowerId: previous.id,
          heroPowerId: definition.id,
          sourceInstanceId: pending.sourceCardInstanceId,
          sourceCardId: pending.sourceCardId
        })
        this.advancePendingCardChoice(pending)
        this.announcePendingCardChoice()
        const nextState = this.commitResolution()
        return {
          accepted: true,
          state: clonePlain(nextState) as OpeningMatchState,
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }
      const definition = cardDefinition(pending.sourceCardId)
      if (!definition)
        throw new ResolutionInputError(
          'stale-target',
          'The Choice source is unavailable.'
        )
      if (pending.resolution?.type === 'bonus-spell') {
        this.advancePendingCardChoice(pending)
        const source: EntityRef = {
          instanceId: pending.sourceCardInstanceId,
          kind: 'card',
          participantId: options.participantId,
          zone: 'hand',
          cardId: pending.sourceCardId
        }
        const frame = {
          ...this.frameFor(source, null, []),
          choiceIndex: options.choice
        }
        for (const [index, block] of definition.effects.entries()) {
          if (block.trigger === 'cast' && block.choice)
            this.runBlock(block, frame, `turn-bonus.cast[${index}]`)
        }
        if (this.draft.pendingDiscover)
          this.draft.pendingDiscover.publicSourceCardId = pending.sourceCardId
        this.processDeaths()
        return {
          accepted: true,
          state: clonePlain(this.commitResolution()) as OpeningMatchState,
          events: clonePlain(this.events) as OpeningMatchEvent[],
          trace: copyPlainArray(this.trace),
          nextEntityOrdinal: this.nextEntityOrdinal,
          triggerEvents: copyPlainArray(this.triggerEvents)
        }
      }
      const source = this.findEntity(
        options.sourceCardInstanceId,
        options.participantId
      )
      if (!source || source.kind !== 'minion')
        throw new ResolutionInputError(
          'stale-target',
          'The minion awaiting a Choice is no longer in play.'
        )
      this.draft.pendingCardChoice =
        pending.queued && pending.queued.length > 0
          ? {
              ...pending.queued[0]!,
              ...(pending.queued.length > 1 ? { queued: pending.queued.slice(1) } : {})
            }
          : undefined
      const frame = {
        ...this.frameFor(source, null, []),
        choiceIndex: options.choice
      }
      for (const [index, block] of definition.effects.entries()) {
        if (block.trigger === 'battlecry' && block.choice) {
          this.runBlock(block, frame, `pending-choice.battlecry[${index}]`)
        }
      }
      this.processDeaths()
      const nextState = this.commitResolution()
      return {
        accepted: true,
        state: clonePlain(nextState) as OpeningMatchState,
        events: clonePlain(this.events) as OpeningMatchEvent[],
        trace: copyPlainArray(this.trace),
        nextEntityOrdinal: this.nextEntityOrdinal,
        triggerEvents: copyPlainArray(this.triggerEvents)
      }
    } catch (error) {
      return this.resolutionFailure(error)
    }
  }
}

function findRequestedTarget(
  runtime: EffectRuntime,
  requested: CardPlayTargetRef
): EntityRef | null {
  const instanceId =
    requested.kind === 'hero' ? `${requested.participantId}:hero` : requested.instanceId
  const current = runtime.findEntity(instanceId, requested.participantId)
  if (
    !current ||
    current.kind !== requested.kind ||
    current.participantId !== requested.participantId
  )
    return null
  return current
}

export function applyDrawScalingBuff(
  card: DraftCard,
  counters: Readonly<Record<string, number>> | undefined
): Readonly<Record<string, number>> {
  const key = card.scalingCounter
  if (!key) return counters ?? {}
  const amount = Math.max(1, Math.floor(counters?.[key] ?? 1))
  const definition = cardDefinition(card.cardId)
  const baseAttack = definition?.type === 'Minion' ? definition.attack : 0
  const baseHealth = definition?.type === 'Minion' ? definition.health : 1
  card.attack = (card.attack ?? baseAttack) + amount
  card.health = (card.health ?? baseHealth) + amount
  const enchantmentId = `${card.instanceId}:${key}`
  const enchantments = [...(card.enchantments ?? [])]
  const existingIndex = enchantments.findIndex((entry) => entry.id === enchantmentId)
  const previousDelta =
    existingIndex >= 0 ? (enchantments[existingIndex].attackDelta ?? 0) : 0
  const totalDelta = previousDelta + amount
  const enchantment: Mutable<RuntimeEnchantment> = {
    id: enchantmentId,
    sourceInstanceId: card.instanceId,
    sourceCardId: card.cardId,
    attackDelta: totalDelta,
    healthDelta: totalDelta,
    maximumHealthDelta: totalDelta,
    duration: 'permanent'
  }
  if (existingIndex >= 0) enchantments[existingIndex] = enchantment
  else enchantments.push(enchantment)
  card.enchantments = enchantments as unknown as DraftCard['enchantments']
  return { ...(counters ?? {}), [key]: amount + 1 }
}

export function resolveCardPlay(options: EffectRuntimeOptions): EffectResolutionResult {
  return new EffectRuntime(
    options.state,
    options.rng ?? createSeededRng(options.state.revision + 1),
    options.nextEntityOrdinal,
    options.recordTrace
  ).resolveCardPlay(options)
}

export function resolvePendingCardChoice(
  options: PendingCardChoiceRuntimeOptions
): EffectResolutionResult {
  return new EffectRuntime(
    options.state,
    options.rng ?? createSeededRng(options.state.revision + 1),
    options.nextEntityOrdinal,
    options.recordTrace
  ).resolvePendingCardChoice(options)
}

export function resolvePendingDiscoverChoice(
  options: PendingDiscoverRuntimeOptions
): EffectResolutionResult {
  return new EffectRuntime(
    options.state,
    options.rng ?? createSeededRng(options.state.revision + 1),
    options.nextEntityOrdinal,
    options.recordTrace
  ).resolvePendingDiscoverChoice(options)
}

export function resolveAttack(options: AttackRuntimeOptions): EffectResolutionResult {
  return new EffectRuntime(
    options.state,
    options.rng ?? createSeededRng(options.state.revision + 1),
    options.nextEntityOrdinal,
    options.recordTrace
  ).resolveAttack(options)
}

export function resolveBoardObject(
  options: BoardObjectRuntimeOptions
): EffectResolutionResult {
  return new EffectRuntime(
    options.state,
    options.rng ?? createSeededRng(options.state.revision + 1),
    options.nextEntityOrdinal,
    options.recordTrace
  ).resolveBoardObject(options)
}

export function resolveCardTrade(
  options: CardTradeRuntimeOptions
): EffectResolutionResult {
  return new EffectRuntime(
    options.state,
    options.rng ?? createSeededRng(options.state.revision + 1),
    options.nextEntityOrdinal,
    options.recordTrace
  ).resolveCardTrade(options)
}

export function resolveHeroPower(
  options: HeroPowerRuntimeOptions
): EffectResolutionResult {
  return new EffectRuntime(
    options.state,
    options.rng ?? createSeededRng(options.state.revision + 1),
    options.nextEntityOrdinal,
    options.recordTrace
  ).resolveHeroPower(options)
}

export function resolveTurnTransition(
  options: TurnTransitionRuntimeOptions
): EffectResolutionResult {
  return new EffectRuntime(
    options.state,
    options.rng ?? createSeededRng(options.state.revision + 1),
    options.nextEntityOrdinal,
    options.recordTrace
  ).resolveTurnTransition(options)
}

export function getPlayInput(
  state: OpeningMatchState,
  participantId: PlayerId,
  cardInstanceId: string,
  choice?: number
): PlayCardInput | null {
  return new EffectRuntime(state).getPlayInput(participantId, cardInstanceId, choice)
}

export function getMatchLegality(
  state: OpeningMatchState,
  participantId: PlayerId
): MatchLegality {
  return new EffectRuntime(state).getMatchLegality(participantId)
}

export function getDerivedState(state: OpeningMatchState): OpeningMatchState {
  return new EffectRuntime(state).getDerivedState()
}

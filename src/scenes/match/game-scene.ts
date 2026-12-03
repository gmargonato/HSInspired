import type { HealingAssets } from '../../visual-components/assets/healing-assets'
import type { MatchControlAssets } from '../../visual-components/assets/match-control-assets'
import { prewarmMinionStatus } from './loading/minion-status-warmup'
import { prewarmWindfury } from './loading/windfury-warmup'
import { prewarmCardPlay } from './loading/card-play-warmup'
import { prewarmCombatImpact } from './loading/combat-impact-warmup'
import { prewarmMatchResult } from './loading/match-result-warmup'
import { prewarmHealing, prewarmProjectiles } from './loading/spell-vfx-warmup'
import {
  MatchVisualResources,
  matchVisualTextures
} from './loading/match-visual-resources'
import { TableView } from './board/table-view'
import { Graphics, type Texture } from 'pixi.js'
import { GAME_HEIGHT, GAME_WIDTH } from '../../visual-components/layout'
import type { RendererLogger } from '../../application/contracts/logger'
import { TABLE_CORNERS } from '../../visual-components/assets/table-corners'
import { hasPremiumHeroPortrait } from '../../visual-components/hero-portrait-appearance'
import { GameLoadingView } from './loading/game-loading-view'
import { OPENING_TIMING } from './presentation/game-presentation-timing'
import { selectRandomBoardTexture } from './board/board-selection'
import { prewarmShatter } from '../../visual-components/effects/shatter'
import type { AppLogger, DialogService } from '../../application/services'
import type {
  AppRoute,
  GameRoute,
  SceneRouter
} from '../../application/navigation/router'
import type { DeckStore } from '../../application/contracts/deck-store'
import type { PlayerStatsStore } from '../../application/contracts/player-stats-store'
import type { ProgressionStore } from '../../application/contracts/progression-store'
import type { ArenaStore } from '../../application/contracts/arena-store'
import { createMatchSeed } from '../../application/match-seed'
import { createRestartGameRoute } from '../../application/navigation/game-route'
import {
  ASSET_BUNDLE_IDS,
  type GameBoardAssets,
  type GameLoadingAssets,
  type DeckPresentationAssets,
  type DeckSelectionAssets,
  type GameAssets,
  type HeroAssets
} from '../../visual-components/assets'
import {
  pickRankMedalTextures,
  type RankMedalTextures
} from '../../visual-components/assets/rank-medals'
import type { Deck } from '../../game-rules/decks'
import { GameBoardView } from './board/game-board-view'
import { prebuildMinionOutlineShape } from './board/minion-outline-shape'
import type {
  DevCommand,
  DevCardPickerAction,
  DevDeckAction,
  DevMatchTarget
} from '../../desktop/contracts/dev-menu'
import { Scene } from '../../visual-components/lifecycle/scene'
import type { MatchEndedEvent } from '../../game-rules/match'
import type { ConstructedMatchResult } from '../../game-rules/ranking/constructed-ranking'
import { isArenaRunComplete } from '../../game-rules/arena'
import { HERO_CATALOG } from '../../game-rules/content/heroes'
import {
  classifyArenaMatchResult,
  shouldRecordClassWin
} from './results/match-win-tracking'
import { GameBoardSession } from './game-board-session'
import { AiTurnController, AI_CONVERSATION_LIMITS } from './ai/ai-turn-controller'
import { MatchRecorder, logObject } from './history/match-recorder'
import type { MatchLogsApi } from '../../desktop/contracts/ipc/match-logs'
import type { WindowAttentionApi } from '../../desktop/contracts/ipc/window-attention'
import {
  DEFAULT_AI_DIFFICULTY,
  type PreferencesApi,
  type Preferences
} from '../../desktop/contracts/ipc/preferences'
import type { ExpertDeckStrategyBinding } from '../../game-rules/decks/expert-deck-strategy'
import type { ExpertAiDecisionApi } from './ai/expert-ai-decision-api'
import { createLocalAiDecisionApi } from './ai/expert-ai-decision-api'
import {
  effectiveLocalAiDifficulty,
  resolveLocalAiBudget
} from './ai/local-ai-resources'
import { EXPERT_AI_POLICY_REVISION } from './ai/expert-ai-worker-protocol'
import type { AiDecisionApi } from '../../desktop/contracts/ipc/ai'

/** Seconds for each half of the restart dip to black. */
const RESTART_FADE_SECONDS = 0.28

/** Full-screen route adapter for the first playable opening sequence. */
export class GameScene extends Scene {
  private readonly deckStore: DeckStore
  private readonly visualResources = new MatchVisualResources()
  private readonly route: GameRoute
  private readonly logger?: AppLogger
  private view: GameBoardView | null = null
  private loadingView: GameLoadingView | null = null
  private tableAssets?: GameBoardAssets
  private selectedCorner: string | null = null
  private loadingTable?: TableView
  private expertAiApi: ExpertAiDecisionApi | null = null
  private recorder?: MatchRecorder
  private rewardMatchId = crypto.randomUUID()
  private matchEnded = false
  private controls3dEnabled = false
  /** Route, decks, and warmed resources kept for in-place match restarts. */
  private activeMatchRoute: GameRoute | null = null
  private resolvedDecks: readonly Deck[] | null = null
  private matchAssets: {
    readonly gameAssets: GameAssets
    readonly healingAssets: HealingAssets
    readonly controlAssets?: MatchControlAssets
    readonly heroAssets: HeroAssets
    readonly rankMedals?: RankMedalTextures
  } | null = null
  private deckStrategy: ExpertDeckStrategyBinding | undefined
  private windowStateListenersAttached = false
  private restarting = false

  get are3dElementsEnabled(): boolean {
    return this.controls3dEnabled
  }
  private activeAiSettings: Pick<
    Preferences,
    'aiDifficulty' | 'aiCheatsEnabled'
  > | null = null

  get matchAiSettings(): Pick<Preferences, 'aiDifficulty' | 'aiCheatsEnabled'> {
    if (!this.activeAiSettings) throw new Error('Match settings are not ready.')
    return this.activeAiSettings
  }

  get hasMatchEnded(): boolean {
    return this.matchEnded
  }

  private statisticsAttempted = false
  private opponentLeftShown = false
  private readonly recordWindowFocus = (): void => this.recordWindowState('focus')
  private readonly recordWindowBlur = (): void => this.recordWindowState('blur')
  private readonly recordVisibilityChange = (): void =>
    this.recordWindowState('visibilitychange')

  private recordWindowState(event: string): void {
    this.recorder?.record(
      'decisions',
      'window-state',
      {
        event,
        focused: document.hasFocus(),
        visibilityState: document.visibilityState
      },
      ''
    )
  }

  constructor(
    route: GameRoute,
    deckStore: DeckStore,
    private readonly playerStatsStore: PlayerStatsStore,
    private readonly arenaStore: ArenaStore,
    logger?: AppLogger,
    private readonly router?: SceneRouter,
    private readonly matchLogs?: MatchLogsApi,
    private readonly reportLogError: (
      message: string,
      retry?: () => void
    ) => void = console.error,
    private readonly progression?: ProgressionStore,
    private readonly dialogs?: DialogService,
    private readonly preferences?: PreferencesApi,
    private readonly windowAttention?: WindowAttentionApi,
    /** Local-only fixture injection used by the rendering performance harness. */
    private readonly localAiOverride?: AiDecisionApi
  ) {
    super()
    this.route = route
    this.deckStore = deckStore
    this.logger = logger
    // Root destruction also runs on initialization failure, before asset release.
    this.root.once('destroyed', () => this.visualResources.dispose())
  }

  async init(): Promise<void> {
    const restoreCursor = this.sceneManager.cursor?.suppressVisibility()
    try {
      await this.showLoadingScreen()
      await this.initMatch()
      await this.reportLoading(1, 'Starting match')
      await new Promise<void>((resolve) => {
        this.tweenTo(this.loadingView!.panel.scale, {
          x: 0,
          y: 0,
          duration: OPENING_TIMING.loadingPanelShrink,
          ease: 'power2.in',
          onComplete: resolve,
          onInterrupt: resolve
        })
      })
    } catch (error) {
      this.recorder?.record('events', 'error', {
        message: 'Match initialization failed.',
        error
      })
      this.recorder?.finish('interrupted')
      throw error
    } finally {
      this.loadingView?.destroy({ children: true })
      this.loadingView = null
      restoreCursor?.()
    }
  }

  get boardCorners(): {
    options: readonly { id: string; label: string }[]
    selected: string | null
  } {
    return {
      options: TABLE_CORNERS.map((corner) => ({
        ...corner,
        label: `Board #${corner.label}`
      })),
      selected: this.selectedCorner
    }
  }

  setBoardCorner(id: string): void {
    if (!TABLE_CORNERS.some((corner) => corner.id === id)) return
    this.selectedCorner = id
    this.view?.setBoardCorner(id)
  }

  private async showLoadingScreen(): Promise<void> {
    this.selectedCorner = TABLE_CORNERS.length
      ? selectRandomBoardTexture(TABLE_CORNERS).id
      : null
    // Settle both acquisitions before failure cleanup releases the scene's scope.
    const results = await Promise.allSettled([
      this.assetScope.acquire<GameBoardAssets>(ASSET_BUNDLE_IDS.gameTable),
      this.assetScope.acquire<GameLoadingAssets>(ASSET_BUNDLE_IDS.gameLoading)
    ])
    const [boardResult, loadingResult] = results
    if (boardResult.status === 'rejected') throw boardResult.reason
    if (loadingResult.status === 'rejected') throw loadingResult.reason
    const board = boardResult.value
    const loading = loadingResult.value
    this.tableAssets = board
    this.loadingTable = new TableView(board, this.selectedCorner)
    this.loadingView = new GameLoadingView(
      this.loadingTable,
      loading.overlay,
      loading.noise
    )
    this.root.addChild(this.loadingView)
    this.sceneManager.presentLoadingRoot?.(this.root)
    await this.reportLoading(0.03, 'Setting up decks')
  }

  private async reportLoading(progress: number, status?: string): Promise<void> {
    await this.loadingView?.report(progress, status)
  }

  private async initMatch(): Promise<void> {
    await this.progression?.load()
    this.logger?.info('[GameScene] init start', this.route)
    if (!this.route.deckSnapshots) {
      await this.deckStore.load()
      this.logger?.info(
        '[GameScene] deckStore loaded',
        this.deckStore.getDecks().map((d) => d.id)
      )
    }

    const deckCandidates = this.route.deckSnapshots ?? this.deckStore.getDecks()
    const decks = this.route.setup.participants.map((participant) => {
      const deck = deckCandidates.find(
        (candidate) => candidate.id === participant.deckId
      )
      if (!deck)
        throw new Error(`The selected deck ${participant.deckId} is unavailable.`)
      return deck
    })
    this.resolvedDecks = decks
    this.logger?.info(
      '[GameScene] decks resolved',
      decks.map((d) => `${d.id} â€” ${d.heroId}`)
    )

    const aiPreferences = await this.readMatchPreferences()
    this.activeAiSettings = {
      aiDifficulty: effectiveLocalAiDifficulty(
        aiPreferences.aiDifficulty,
        this.route.mode
      ),
      aiCheatsEnabled: aiPreferences.aiCheatsEnabled
    }
    const profileId = this.route.curatedOpponent?.expertStrategyProfileId
    const aiParticipantId = this.route.setup.participants.find(
      (participant) => participant.controllerKind === 'ai'
    )?.participantId
    this.deckStrategy =
      !this.route.mode && profileId && aiParticipantId
        ? { participantId: aiParticipantId, profileId, version: 1 }
        : undefined
    this.activeMatchRoute = {
      ...this.route,
      setup: {
        ...this.route.setup,
        aiHeroPowerBonusEnabled: aiPreferences.aiCheatsEnabled
      }
    }

    await this.reportLoading(0.08, 'Loading game assets')
    const gameAssets = await this.assetScope.acquire<GameAssets>(ASSET_BUNDLE_IDS.game)
    const healingAssets = await this.assetScope.acquire<HealingAssets>(
      ASSET_BUNDLE_IDS.healingVfx
    )
    const controlAssets =
      aiPreferences.enable3dElements !== false
        ? await this.assetScope.acquire<MatchControlAssets>(
            ASSET_BUNDLE_IDS.gameControls
          )
        : undefined
    this.controls3dEnabled = Boolean(controlAssets)
    this.logger?.info('[GameScene] game assets acquired')
    await this.reportLoading(0.2, 'Loading hero assets')
    const deckPresentationAssets =
      await this.assetScope.acquire<DeckPresentationAssets>(
        ASSET_BUNDLE_IDS.deckPresentation
      )
    const heroAssets = { ...deckPresentationAssets, ...gameAssets }
    const rankMedals =
      this.route.mode === undefined
        ? pickRankMedalTextures(
            await this.assetScope.acquire<DeckSelectionAssets>(
              ASSET_BUNDLE_IDS.deckSelection
            )
          )
        : undefined
    this.matchAssets = {
      gameAssets,
      healingAssets,
      controlAssets,
      heroAssets,
      rankMedals
    }
    await this.playerStatsStore.load()
    const local = this.route.setup.participants.find(
      (p) => p.controllerKind === 'human'
    )
    this.loadingTable?.setGoldenFrames(
      !!local && hasPremiumHeroPortrait(this.playerStatsStore, local.heroId),
      false
    )
    this.logger?.info('[GameScene] hero assets acquired')
    await this.reportLoading(0.26, 'Loading card frames')
    const cardAssets = await this.assetScope.acquire<Record<string, Texture>>(
      ASSET_BUNDLE_IDS.cardRendering
    )
    this.logger?.info('[GameScene] card rendering bundle acquired')
    await this.reportLoading(0.3, 'Preparing match textures')
    await this.visualResources.prepare(
      this.appInstance.renderer,
      Object.values(cardAssets),
      [
        ...matchVisualTextures(heroAssets, this.tableAssets!.board),
        ...Object.values(healingAssets),
        ...Object.values(this.tableAssets!)
      ],
      (progress) =>
        this.reportLoading(0.3 + progress * 0.04, 'Preparing match textures')
    )
    this.logger?.info('[GameScene] match textures uploaded')
    await this.reportLoading(0.34, 'Loading fonts')

    await this.waitForFonts()
    this.logger?.info('[GameScene] fonts ready')
    await this.reportLoading(0.38, 'Preparing outlines')

    // Building the shared minion outline field is a GPU readback plus a large
    // CPU transform; pay it during load instead of on the first outline in play.
    try {
      prebuildMinionOutlineShape(this.appInstance.renderer)
    } catch (error) {
      // Outlines still build lazily on first use.
      this.logger?.warn('[GameScene] minion outline prebuild failed', error)
    }

    await this.reportLoading(0.43, 'Loading shaders')
    try {
      prewarmShatter(this.appInstance.renderer)
    } catch (error) {
      // Keep match loading resilient; the first death can still initialize Shatter.
      this.logger?.warn('[GameScene] shatter warm-up failed', error)
    }

    try {
      prewarmWindfury(this.appInstance.renderer, gameAssets)
    } catch (error) {
      this.logger?.warn('[GameScene] Windfury warm-up failed', error)
    }

    try {
      prewarmCardPlay(this.appInstance.renderer, gameAssets)
    } catch (error) {
      this.logger?.warn('[GameScene] card play warm-up failed', error)
    }

    try {
      prewarmCombatImpact(this.appInstance.renderer, gameAssets)
    } catch (error) {
      this.logger?.warn('[GameScene] combat impact warm-up failed', error)
    }

    try {
      prewarmMinionStatus(this.appInstance.renderer, gameAssets)
    } catch (error) {
      this.logger?.warn('[GameScene] minion status warm-up failed', error)
    }

    try {
      prewarmMatchResult(this.appInstance.renderer, gameAssets)
    } catch (error) {
      this.logger?.warn('[GameScene] match result warm-up failed', error)
    }

    try {
      prewarmHealing(this.appInstance.renderer, healingAssets)
    } catch (error) {
      this.logger?.warn('[GameScene] healing warm-up failed', error)
    }
    try {
      prewarmProjectiles(this.appInstance.renderer, gameAssets)
    } catch (error) {
      this.logger?.warn('[GameScene] projectile warm-up failed', error)
    }
    await this.reportLoading(0.46, 'Building game board')
    await this.buildBoardView()
  }

  /**
   * Creates the match session, AI runtime, and board view for the active route.
   * Shared by the initial scene load and in-place restarts, which reuse the
   * scene's warmed assets instead of re-acquiring and re-uploading them.
   */
  private async buildBoardView(): Promise<void> {
    const route = this.activeMatchRoute
    const decks = this.resolvedDecks
    const assets = this.matchAssets
    if (!route || !decks || !assets) {
      const missing = [
        route ? null : 'route',
        decks ? null : 'decks',
        assets ? null : 'assets'
      ].filter((value): value is string => value !== null)
      throw new Error(`Match resources are not ready (missing: ${missing.join(', ')}).`)
    }

    const runtime = this.createMatchRuntime()
    this.attachWindowStateListeners()
    this.recordWindowState('initial')
    const view = new GameBoardView({
      controlAssets: assets.controlAssets,
      tableAssets: this.tableAssets,
      cornerId: this.selectedCorner,
      onLoadProgress: (progress) =>
        this.reportLoading(
          0.46 + progress * 0.52,
          progress >= 0.4 ? 'Preparing card artwork' : 'Preparing card visuals'
        ),
      route,
      decks,
      gameAssets: assets.gameAssets,
      healingAssets: assets.healingAssets,
      heroAssets: assets.heroAssets,
      playerStats: this.playerStatsStore,
      rankMedals: assets.rankMedals,
      renderer: this.appInstance.renderer,
      cursor: this.sceneManager.cursor,
      logger: runtime.logger,
      ai: runtime.api,
      aiRuntime: { session: runtime.session, controller: runtime.controller },
      windowAttention: this.windowAttention,
      onMatchEnded: (event) => this.recordMatchResult(event),
      onMatchComplete: () => this.router?.navigate(this.createExitRoute()),
      onOpponentLeft: () => this.handleOpponentLeft()
    })
    this.logger?.info('[GameScene] GameBoardView created')
    try {
      await view.mount()
      this.view = view
      this.logger?.info('[GameScene] view mounted')
      this.root.addChildAt(view, 0)
      this.logger?.info('[GameScene] view added to root')
    } catch (error) {
      this.logger?.error('[GameScene] view mount failed', error)
      view.dispose()
      throw error
    }
  }

  /** Builds the engine session, AI runtime, and recorder for the active route. */
  private createMatchRuntime(): {
    readonly session: GameBoardSession
    readonly controller: AiTurnController
    readonly api: AiDecisionApi
    readonly logger: RendererLogger
  } {
    const route = this.activeMatchRoute
    const decks = this.resolvedDecks
    const aiDifficulty = this.activeAiSettings?.aiDifficulty
    if (!route || !decks || !aiDifficulty) {
      const missing = [
        route ? null : 'route',
        decks ? null : 'decks',
        aiDifficulty ? null : 'aiDifficulty'
      ].filter((value): value is string => value !== null)
      throw new Error(`Match resources are not ready (missing: ${missing.join(', ')}).`)
    }

    const aiResources = resolveLocalAiBudget(
      aiDifficulty,
      aiDifficulty === 'auto' ? this.playerStatsStore.getRank() : undefined
    )
    const recorder = new MatchRecorder(
      this.matchLogs,
      logObject({
        mode: this.route.mode ?? 'standard',
        ...(this.route.curatedOpponent
          ? { curatedOpponent: this.route.curatedOpponent }
          : {}),
        aiRuntimeSettings: { ...AI_CONVERSATION_LIMITS },
        aiDifficulty,
        aiResources,
        aiEngine: {
          modelId: 'hardware-local-v2',
          policyRevision: EXPERT_AI_POLICY_REVISION
        },
        expertDeckStrategy: {
          enabled: true,
          applied: Boolean(this.deckStrategy),
          profileId: this.deckStrategy?.profileId ?? null,
          version: this.deckStrategy?.version ?? null,
          deckId: this.route.curatedOpponent?.deckId ?? null
        },
        aiHeroPowerBonusEnabled: route.setup.aiHeroPowerBonusEnabled
      }),
      this.reportLogError
    )
    this.recorder = recorder
    const logger = recorder.logger(
      this.logger ?? {
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined
      }
    )
    const session = new GameBoardSession({
      setup: route.setup,
      decks,
      opponentStrategy: this.route.curatedOpponent?.strategy,
      opponentDeckStrategy: this.deckStrategy,
      recorder
    })
    const api =
      this.localAiOverride ??
      (this.expertAiApi = createLocalAiDecisionApi(session, aiResources))
    const controller = new AiTurnController({
      api,
      candidates: this.expertAiApi ?? undefined,
      session,
      logger,
      recorder
    })
    return { session, controller, api, logger }
  }

  private attachWindowStateListeners(): void {
    if (this.windowStateListenersAttached) return
    this.windowStateListenersAttached = true
    window.addEventListener('focus', this.recordWindowFocus)
    window.addEventListener('blur', this.recordWindowBlur)
    document.addEventListener('visibilitychange', this.recordVisibilityChange)
  }

  private async readMatchPreferences(): Promise<Preferences> {
    const preferences =
      this.preferences ??
      (typeof window !== 'undefined' ? window.api?.preferences : undefined)
    if (!preferences)
      return {
        lastPlayedDeckId: null,
        aiDifficulty: DEFAULT_AI_DIFFICULTY,
        cursorScale: 1,
        enable3dElements: true,
        enableShadows: true,
        aiCheatsEnabled: true
      }
    try {
      return await preferences.get()
    } catch (error) {
      this.logger?.warn(
        '[GameScene] AI difficulty preference unavailable; using Auto.',
        error
      )
      return {
        lastPlayedDeckId: null,
        aiDifficulty: DEFAULT_AI_DIFFICULTY,
        cursorScale: 1,
        enable3dElements: true,
        enableShadows: true,
        aiCheatsEnabled: true
      }
    }
  }

  private async waitForFonts(): Promise<void> {
    if (typeof document === 'undefined' || !document.fonts) return

    const fontLoads = Promise.all([
      document.fonts.load('700 47px Belwe'),
      document.fonts.load('normal 44px "Franklin Gothic Condensed"'),
      document.fonts.load('bold 44px "Franklin Gothic Condensed"')
    ])

    // Fonts are not critical for board visibility; a hanging load (e.g. blocked
    // @font-face, CSP, or missing file) would otherwise leave the fade overlay
    // black forever because SceneManager.fadeImmediate awaits scene.load which
    // awaits this. Race against a short timeout so the match remains playable
    // with fallback fonts and the board is not stuck blank.
    const timeout = new Promise<void>((resolve) => {
      setTimeout(resolve, 2500)
    })

    try {
      await Promise.race([fontLoads, timeout])
      // If the race resolved via timeout, the real loads may still settle later.
      // Swallow their eventual rejection so it does not surface as an unhandled
      // rejection that could be mistaken for a mount failure.
      void fontLoads.catch((error) => {
        this.logger?.warn('[GameScene] font load rejected after timeout', error)
      })
    } catch (error) {
      this.logger?.warn(
        '[GameScene] font loading failed, continuing with fallback',
        error
      )
    }
  }

  private handleOpponentLeft(): void {
    if (this.opponentLeftShown) return
    this.opponentLeftShown = true
    this.dialogs?.abandon('Your opponent left.', () => {
      if (this.isLoaded) void this.router?.navigate(this.createExitRoute())
    })
  }

  private async recordMatchResult(event: MatchEndedEvent): Promise<number> {
    this.matchEnded = true
    await this.sceneManager.dismissOverlaysAbove?.(this)
    const human = this.route.setup.participants.find(
      (participant) => participant.controllerKind === 'human'
    )
    if (!human) return 0

    if (!this.statisticsAttempted) {
      this.statisticsAttempted = true
      await this.recordStatistics(event)
    }
    const result =
      event.winnerId === null
        ? 'draw'
        : event.winnerId === human.participantId
          ? 'win'
          : 'defeat'
    await this.recordConstructedRank(result)
    if (!this.progression) return 0
    const receipt = await this.progression.reward({
      matchId: this.rewardMatchId,
      mode: this.route.mode ?? 'constructed',
      result,
      reason: event.reason
    })
    return receipt.earned
  }

  /** Arena and Tavern Brawl do not affect the constructed ladder. */
  private async recordConstructedRank(result: ConstructedMatchResult): Promise<void> {
    if (this.route.mode !== undefined) return
    try {
      await this.playerStatsStore.recordConstructedResult({
        matchId: this.rewardMatchId,
        result
      })
    } catch (error) {
      this.logger?.warn('Failed to update the constructed rank.', error)
    }
  }

  private async recordStatistics(event: MatchEndedEvent): Promise<void> {
    const human = this.route.setup.participants.find(
      (participant) => participant.controllerKind === 'human'
    )
    if (!human) return

    try {
      if (this.route.mode === 'arena') {
        const result = classifyArenaMatchResult(event, human.participantId)
        if (result) await this.arenaStore.recordResult(result)
        return
      }

      if (!shouldRecordClassWin(event, human.participantId)) return
      if (this.route.mode === 'tavern-brawl') {
        await this.playerStatsStore.recordTavernBrawlWin()
        return
      }

      const classId = HERO_CATALOG.require(human.heroId).classId
      await this.playerStatsStore.recordWin(classId)
      this.view?.refreshHeroPremiumAppearance()
    } catch (error) {
      this.logger?.warn('Failed to save the match result.', error)
    }
  }

  protected override onInputBlocked(blocked: boolean): void {
    this.view?.setInputBlocked(blocked)
  }

  update(deltaMS: number): void {
    this.view?.updateFrame(deltaMS)
  }

  playOpeningReveal(): Promise<void> {
    return this.view?.playOpeningReveal() ?? Promise.resolve()
  }

  async devConfirmMulligan(): Promise<void> {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    await this.view.devConfirmMulligan()
  }

  async devAddCard(cardId: string, target: DevMatchTarget = 'local'): Promise<void> {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    await this.view.devAddCard(cardId, target)
  }

  async devSummonMinion(cardId: string, target: DevMatchTarget): Promise<void> {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    await this.view.devSummonMinion(cardId, target)
  }

  async devExerciseHandInteraction(): Promise<void> {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    await this.view.devExerciseHandInteraction()
  }

  devGetHandInteractionSnapshot(): ReturnType<
    GameBoardView['devGetHandInteractionSnapshot']
  > {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    return this.view.devGetHandInteractionSnapshot()
  }

  async devWaitForPresentationIdle(): Promise<void> {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    await this.view.devWaitForPresentationIdle()
  }

  concede(): void {
    if (!this.view) throw new Error('Game view is not ready for match actions.')
    this.view.concede()
  }

  /**
   * Restarts the current match in place: a fresh seed and mulligan against the
   * already-warmed board, with a short dip to black instead of a scene reload.
   */
  async restartMatchInPlace(): Promise<void> {
    if (this.restarting || !this.isLoaded) return
    if (!this.activeMatchRoute || !this.view) return
    const arenaRun = this.arenaStore.getSnapshot()
    if (this.route.mode === 'arena' && arenaRun && isArenaRunComplete(arenaRun)) {
      await this.router?.navigate({ id: 'arena' })
      return
    }

    this.restarting = true
    const restoreCursor = this.sceneManager.cursor?.suppressVisibility()
    const fade = this.createRestartFadeOverlay()
    try {
      await this.fadeRestartOverlay(fade, 1)
      this.activeMatchRoute = createRestartGameRoute(
        this.activeMatchRoute,
        this.nextMatchSeed()
      )
      this.rewardMatchId = crypto.randomUUID()
      this.recorder?.finish('abandoned')
      this.expertAiApi?.dispose()
      this.expertAiApi = null
      this.matchEnded = false
      this.statisticsAttempted = false
      this.opponentLeftShown = false
      const runtime = this.createMatchRuntime()
      const view = this.view
      await view.restartMatch(runtime)
      await Promise.all([
        this.fadeRestartOverlay(fade, 0),
        view.presentRestartedMulliganIntro()
      ])
      fade.destroy()
      await view.dealRestartedMulligan()
      this.logger?.info('[GameScene] match restarted in place')
    } catch (error) {
      this.logger?.error(
        '[GameScene] in-place restart failed; rebuilding the board',
        error
      )
      await this.rebuildAfterRestartFailure(fade)
    } finally {
      if (!fade.destroyed) fade.destroy()
      this.restarting = false
      restoreCursor?.()
    }
  }

  /** Full rebuild used only if the in-place reset throws, so play is never stuck. */
  private async rebuildAfterRestartFailure(fade: Graphics): Promise<void> {
    if (this.view) {
      this.root.removeChild(this.view)
      this.view.dispose()
      this.view = null
    }
    this.recorder?.finish('abandoned')
    this.expertAiApi?.dispose()
    this.expertAiApi = null
    await this.fadeRestartOverlay(fade, 0).catch(() => undefined)
    if (!fade.destroyed) fade.destroy()
    await this.buildBoardView()
    await this.playOpeningReveal()
  }

  private createRestartFadeOverlay(): Graphics {
    const overlay = new Graphics()
    overlay.label = 'game.restart-fade'
    overlay.rect(0, 0, GAME_WIDTH, GAME_HEIGHT)
    overlay.fill({ color: 0x000000 })
    overlay.eventMode = 'static'
    overlay.alpha = 0
    this.root.addChild(overlay)
    return overlay
  }

  private fadeRestartOverlay(overlay: Graphics, alpha: number): Promise<void> {
    return new Promise<void>((resolve) => {
      this.tweenTo(overlay, {
        alpha,
        duration: RESTART_FADE_SECONDS,
        ease: 'power2.inOut',
        onComplete: resolve,
        onInterrupt: resolve
      })
    })
  }

  private nextMatchSeed(): number {
    let seed = createMatchSeed()
    const previous = this.activeMatchRoute?.setup.seed
    if (previous !== undefined && seed === previous) seed = (seed + 1) >>> 0
    return seed
  }

  createExitRoute(): AppRoute {
    return this.route.mode === 'arena'
      ? { id: 'arena' }
      : this.route.mode === 'tavern-brawl'
        ? { id: 'tavern-brawl' }
        : { id: 'deck-selection' }
  }

  openCardPicker(target: DevMatchTarget, action: DevCardPickerAction): void {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    this.view.openCardPicker(target, action)
  }

  async devEndMatch(outcome: 'win' | 'lose'): Promise<void> {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    await this.view.devEndMatch(outcome)
  }

  async devModifyDeck(target: DevMatchTarget, action: DevDeckAction): Promise<void> {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    await this.view.devModifyDeck(target, action)
  }

  toggleDeckTracker(): void {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    this.view.toggleDeckTracker()
  }

  setDeckTracker(
    visibility: 'hidden' | 'local',
    sortMode: 'cost' | 'alphabetical' | 'draw-order'
  ): void {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    this.view.setDeckTracker(visibility, sortMode)
  }

  async runDevCommand(command: DevCommand): Promise<void> {
    if (!this.view) throw new Error('Game view is not ready for dev commands.')
    await this.view.runDevCommand(command)
  }

  protected onExit(): void {
    window.removeEventListener('focus', this.recordWindowFocus)
    window.removeEventListener('blur', this.recordWindowBlur)
    document.removeEventListener('visibilitychange', this.recordVisibilityChange)
    this.windowStateListenersAttached = false
    this.recorder?.finish('abandoned')
    this.expertAiApi?.dispose()
    this.expertAiApi = null
    if (!this.view) return
    this.root.removeChild(this.view)
    this.view.dispose()
    this.view = null
  }
}

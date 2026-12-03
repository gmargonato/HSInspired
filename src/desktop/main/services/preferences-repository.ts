import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  DEFAULT_AI_DIFFICULTY,
  parseGraphicsEnabled,
  parseAiDifficulty,
  parseAiCheatsEnabled,
  parseCursorScale,
  parseLastPlayedDeckId,
  type AiDifficulty,
  type Preferences
} from '../../contracts/ipc/preferences'

const PREFERENCES_FILE_VERSION = 3

interface PersistedPreferences {
  readonly version: typeof PREFERENCES_FILE_VERSION
  readonly lastPlayedDeckId: string | null
  readonly cursorScale: number
  readonly enable3dElements: boolean
  readonly enableShadows: boolean
  readonly aiDifficulty: AiDifficulty
  readonly aiCheatsEnabled: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

function readAiDifficulty(preferences: Record<string, unknown>): AiDifficulty {
  if (preferences.version === PREFERENCES_FILE_VERSION) {
    const difficulty = preferences.aiDifficulty
    if (difficulty === 'auto' || difficulty === 'easy' || difficulty === 'expert')
      return difficulty
  }
  if (preferences.version === 2) {
    if (preferences.aiMode === 'hardware') return 'easy'
    if (preferences.aiMode === 'hardware-v2' || preferences.aiMode === 'api')
      return 'expert'
  }
  return DEFAULT_AI_DIFFICULTY
}

function clonePreferences(preferences: Preferences): Preferences {
  return {
    enable3dElements: preferences.enable3dElements,
    enableShadows: preferences.enableShadows,
    lastPlayedDeckId: preferences.lastPlayedDeckId,
    cursorScale: preferences.cursorScale,
    aiCheatsEnabled: preferences.aiCheatsEnabled,
    aiDifficulty: preferences.aiDifficulty
  }
}

/** Small main-process repository for app-level player preferences. */
export class PreferencesRepository {
  private preferences: Preferences | null = null
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(private readonly filePath: string) {}

  async get(): Promise<Preferences> {
    await this.ensureLoaded()
    return clonePreferences(
      this.preferences ?? {
        lastPlayedDeckId: null,
        aiDifficulty: DEFAULT_AI_DIFFICULTY,
        cursorScale: 1,
        enable3dElements: true,
        enableShadows: true,
        aiCheatsEnabled: true
      }
    )
  }

  async set(preferences: Preferences): Promise<void> {
    parseLastPlayedDeckId(preferences.lastPlayedDeckId)
    parseGraphicsEnabled(preferences.enable3dElements)
    parseGraphicsEnabled(preferences.enableShadows)
    parseAiDifficulty(preferences.aiDifficulty)
    parseAiCheatsEnabled(preferences.aiCheatsEnabled)
    parseCursorScale(preferences.cursorScale)
    await this.ensureLoaded()
    await this.persist(preferences)
    this.preferences = clonePreferences(preferences)
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    if (this.loadPromise) return this.loadPromise
    this.loadPromise = this.readPersistedPreferences().finally(() => {
      this.loadPromise = null
    })
    return this.loadPromise
  }

  private async readPersistedPreferences(): Promise<void> {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as unknown
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        this.loaded = true
        return
      }
      console.warn('Could not read saved preferences; using safe defaults.', error)
      this.loaded = true
      return
    }

    if (
      isRecord(parsed) &&
      (parsed.version === 1 ||
        parsed.version === 2 ||
        parsed.version === PREFERENCES_FILE_VERSION)
    ) {
      try {
        this.preferences = {
          enable3dElements:
            typeof parsed.enable3dElements === 'boolean'
              ? parsed.enable3dElements
              : true,
          enableShadows:
            typeof parsed.enableShadows === 'boolean' ? parsed.enableShadows : true,
          lastPlayedDeckId: parseLastPlayedDeckId(parsed.lastPlayedDeckId),
          aiCheatsEnabled:
            typeof parsed.aiCheatsEnabled === 'boolean' ? parsed.aiCheatsEnabled : true,
          cursorScale:
            typeof parsed.cursorScale === 'number' &&
            Number.isFinite(parsed.cursorScale) &&
            parsed.cursorScale >= 0.5 &&
            parsed.cursorScale <= 1
              ? parsed.cursorScale
              : 1,
          aiDifficulty: readAiDifficulty(parsed)
        }
      } catch {
        console.warn('Saved preferences were invalid; using safe defaults.')
      }
    } else {
      console.warn('Saved preferences were invalid; using safe defaults.')
    }
    this.loaded = true
  }

  private async persist(preferences: Preferences): Promise<void> {
    const payload: PersistedPreferences = {
      version: PREFERENCES_FILE_VERSION,
      enable3dElements: preferences.enable3dElements,
      enableShadows: preferences.enableShadows,
      lastPlayedDeckId: preferences.lastPlayedDeckId,
      cursorScale: preferences.cursorScale,
      aiCheatsEnabled: preferences.aiCheatsEnabled,
      aiDifficulty: preferences.aiDifficulty
    }
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`
    const write = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(this.filePath), { recursive: true })
        try {
          await writeFile(
            temporaryPath,
            `${JSON.stringify(payload, null, 2)}\n`,
            'utf8'
          )
          await rename(temporaryPath, this.filePath)
        } finally {
          await unlink(temporaryPath).catch(() => undefined)
        }
      })
    this.writeQueue = write
    await write
  }
}

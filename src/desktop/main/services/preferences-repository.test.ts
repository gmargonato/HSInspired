import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  parsePreferences,
  parsePreferencesUpdateRequest
} from '../../contracts/ipc/preferences'
import { PreferencesRepository } from './preferences-repository'

const temporaryDirectories: string[] = []

async function createRepository(): Promise<{
  readonly directory: string
  readonly filePath: string
  readonly repository: PreferencesRepository
}> {
  const directory = await mkdtemp(join(tmpdir(), 'hsinspired-preferences-'))
  temporaryDirectories.push(directory)
  const filePath = join(directory, 'preferences.json')
  return {
    directory,
    filePath,
    repository: new PreferencesRepository(filePath)
  }
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe('PreferencesRepository', () => {
  it('persists disabled AI cheats and retains them through unrelated updates', async () => {
    const { repository, filePath } = await createRepository()
    expect((await repository.get()).aiCheatsEnabled).toBe(true)
    await repository.set({ ...(await repository.get()), aiCheatsEnabled: false })
    const reloaded = new PreferencesRepository(filePath)
    expect((await reloaded.get()).aiCheatsEnabled).toBe(false)
    await reloaded.set({ ...(await reloaded.get()), cursorScale: 0.75 })
    expect((await new PreferencesRepository(filePath).get()).aiCheatsEnabled).toBe(
      false
    )
  })

  it('accepts only boolean AI cheat updates and defaults old responses to On', () => {
    for (const enabled of [true, false]) {
      expect(parsePreferencesUpdateRequest({ aiCheatsEnabled: enabled })).toEqual({
        aiCheatsEnabled: enabled
      })
    }
    for (const value of [null, 0, 1, 'true', 'false', {}]) {
      expect(() => parsePreferencesUpdateRequest({ aiCheatsEnabled: value })).toThrow()
    }
    expect(
      parsePreferences({ lastPlayedDeckId: null, aiDifficulty: 'expert' })
        .aiCheatsEnabled
    ).toBe(true)
  })

  it('persists cursor size without changing other preferences', async () => {
    const { repository, filePath } = await createRepository()
    await repository.set({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'expert',
      aiCheatsEnabled: true,
      cursorScale: 0.75
    })
    expect(await new PreferencesRepository(filePath).get()).toEqual({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'expert',
      aiCheatsEnabled: true,
      cursorScale: 0.75
    })
  })

  it.each([undefined, null, '2', 0.25, 1.5, 2, 3])(
    'defaults invalid stored scale %s without losing preferences',
    async (cursorScale) => {
      const { repository, filePath } = await createRepository()
      await writeFile(
        filePath,
        JSON.stringify({
          version: 3,
          lastPlayedDeckId: 'deck-123',
          aiDifficulty: 'expert',
          cursorScale
        })
      )
      expect(await repository.get()).toEqual({
        lastPlayedDeckId: 'deck-123',
        enable3dElements: true,
        enableShadows: true,
        aiDifficulty: 'expert',
        aiCheatsEnabled: true,
        cursorScale: 1
      })
    }
  )

  it('validates cursor scale updates', () => {
    for (const cursorScale of [0.5, 0.75, 1]) {
      expect(parsePreferencesUpdateRequest({ cursorScale })).toEqual({ cursorScale })
    }
    for (const cursorScale of [0.25, 1.5, 2, NaN, Infinity, '2', null]) {
      expect(() => parsePreferencesUpdateRequest({ cursorScale })).toThrow()
    }
  })

  it('defaults to Auto and no last played deck when no file exists', async () => {
    const { repository } = await createRepository()

    expect(await repository.get()).toEqual({
      lastPlayedDeckId: null,
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'auto',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
  })

  it('persists the last played deck id across repository reloads', async () => {
    const { repository, filePath } = await createRepository()

    await repository.set({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'expert',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
    expect(await new PreferencesRepository(filePath).get()).toEqual({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'expert',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
  })

  it('clears the last played deck id back to null', async () => {
    const { repository, filePath } = await createRepository()

    await repository.set({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'easy',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
    await repository.set({
      lastPlayedDeckId: null,
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'easy',
      aiCheatsEnabled: true,
      cursorScale: 1
    })

    const persisted = JSON.parse(await readFile(filePath, 'utf8'))
    expect(persisted.version).toBe(3)
    expect(await new PreferencesRepository(filePath).get()).toEqual({
      lastPlayedDeckId: null,
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'easy',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
  })

  it.each(['auto', 'easy', 'expert'] as const)(
    'persists %s AI difficulty across repository reloads',
    async (aiDifficulty) => {
      const { repository, filePath } = await createRepository()

      await repository.set({
        lastPlayedDeckId: 'deck-123',
        enable3dElements: true,
        enableShadows: true,
        aiDifficulty,
        aiCheatsEnabled: true,
        cursorScale: 1
      })

      expect(JSON.parse(await readFile(filePath, 'utf8'))).toMatchObject({
        enable3dElements: true,
        enableShadows: true,
        version: 3,
        aiDifficulty,
        aiCheatsEnabled: true,
        cursorScale: 1
      })
      expect(await new PreferencesRepository(filePath).get()).toEqual({
        lastPlayedDeckId: 'deck-123',
        enable3dElements: true,
        enableShadows: true,
        aiDifficulty,
        aiCheatsEnabled: true,
        cursorScale: 1
      })
    }
  )

  it('ignores the retired deck strategy preference while preserving current settings', async () => {
    const { repository, filePath } = await createRepository()
    await writeFile(
      filePath,
      JSON.stringify({
        version: 3,
        lastPlayedDeckId: 'deck-123',
        aiDifficulty: 'expert',
        expertDeckStrategyEnabled: false
      }),
      'utf8'
    )

    const preferences = await repository.get()
    expect(preferences).toEqual({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'expert',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
    expect(parsePreferencesUpdateRequest({ expertDeckStrategyEnabled: false })).toEqual(
      {}
    )
    await repository.set(preferences)
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({
      version: 3,
      ...preferences
    })
  })

  it('rejects invalid deck ids without modifying the saved file', async () => {
    const { repository, filePath } = await createRepository()
    await repository.set({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'expert',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
    const saved = await readFile(filePath, 'utf8')

    await expect(
      repository.set({
        lastPlayedDeckId: '',
        enable3dElements: true,
        enableShadows: true,
        aiDifficulty: 'expert',
        aiCheatsEnabled: true,
        cursorScale: 1
      })
    ).rejects.toThrow()
    await expect(
      repository.set({
        lastPlayedDeckId: '   ' as string,
        enable3dElements: true,
        enableShadows: true,
        aiDifficulty: 'expert',
        aiCheatsEnabled: true,
        cursorScale: 1
      })
    ).rejects.toThrow()
    expect(await repository.get()).toEqual({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'expert',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
    expect(await readFile(filePath, 'utf8')).toBe(saved)
  })

  it('falls back to safe defaults when saved data is malformed', async () => {
    const { filePath, repository } = await createRepository()
    await writeFile(filePath, '{not valid json', 'utf8')

    expect(await repository.get()).toEqual({
      lastPlayedDeckId: null,
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'auto',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
    await repository.set({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'expert',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
    expect(await new PreferencesRepository(filePath).get()).toEqual({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'expert',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
  })

  it('falls back to safe defaults when the last played id is not a string', async () => {
    const { filePath } = await createRepository()
    await writeFile(
      filePath,
      JSON.stringify({ version: 1, lastPlayedDeckId: 42 }),
      'utf8'
    )

    expect(await new PreferencesRepository(filePath).get()).toEqual({
      lastPlayedDeckId: null,
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'auto',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
  })

  it('migrates version 1 preferences and preserves the deck id', async () => {
    const { filePath, repository } = await createRepository()
    await writeFile(
      filePath,
      JSON.stringify({ version: 1, lastPlayedDeckId: 'deck-123' }),
      'utf8'
    )

    expect(await repository.get()).toEqual({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'auto',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
    await repository.set({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'easy',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
    expect(await new PreferencesRepository(filePath).get()).toEqual({
      lastPlayedDeckId: 'deck-123',
      enable3dElements: true,
      enableShadows: true,
      aiDifficulty: 'easy',
      aiCheatsEnabled: true,
      cursorScale: 1
    })
  })

  it.each(['unknown', undefined])(
    'uses Auto for a saved AI difficulty of %s and keeps the deck id',
    async (aiDifficulty) => {
      const { filePath, repository } = await createRepository()
      await writeFile(
        filePath,
        JSON.stringify({
          version: 3,
          lastPlayedDeckId: 'deck-123',
          aiDifficulty
        }),
        'utf8'
      )

      expect(await repository.get()).toEqual({
        lastPlayedDeckId: 'deck-123',
        enable3dElements: true,
        enableShadows: true,
        aiDifficulty: 'auto',
        aiCheatsEnabled: true,
        cursorScale: 1
      })
    }
  )

  it.each([
    ['hardware', 'easy'],
    ['hardware-v2', 'expert'],
    ['api', 'expert'],
    ['unknown', 'auto'],
    [undefined, 'auto']
  ] as const)(
    'migrates legacy mode %s to %s without losing preferences',
    async (aiMode, aiDifficulty) => {
      const { filePath, directory, repository } = await createRepository()
      const legacy = {
        version: 2,
        lastPlayedDeckId: 'deck-123',
        cursorScale: 0.75,
        aiCheatsEnabled: false,
        enable3dElements: false,
        enableShadows: false,
        aiMode
      }
      const keyPath = join(directory, 'ai-key.local.txt')
      const otherKeyPath = join(directory, 'openrouter-key.local.txt')
      await writeFile(filePath, JSON.stringify(legacy))
      await writeFile(keyPath, 'user-owned-placeholder')
      await writeFile(otherKeyPath, 'other-user-owned-placeholder')
      const preferences = await repository.get()
      expect(preferences).toEqual({
        lastPlayedDeckId: 'deck-123',
        cursorScale: 0.75,
        aiCheatsEnabled: false,
        enable3dElements: false,
        enableShadows: false,
        aiDifficulty
      })
      await repository.set(preferences)
      expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({
        version: 3,
        ...preferences
      })
      expect(await new PreferencesRepository(filePath).get()).toEqual(preferences)
      expect(await readFile(keyPath, 'utf8')).toBe('user-owned-placeholder')
      expect(await readFile(otherKeyPath, 'utf8')).toBe('other-user-owned-placeholder')
    }
  )

  it('accepts all AI difficulties in preferences requests and responses', () => {
    for (const aiDifficulty of ['auto', 'easy', 'expert'] as const) {
      expect(parsePreferencesUpdateRequest({ aiDifficulty })).toEqual({ aiDifficulty })
      expect(parsePreferences({ lastPlayedDeckId: null, aiDifficulty })).toEqual({
        lastPlayedDeckId: null,
        enable3dElements: true,
        enableShadows: true,
        aiDifficulty,
        aiCheatsEnabled: true,
        cursorScale: 1
      })
    }
    for (const aiDifficulty of ['unknown', 'hardware', 'hardware-v2', 'api']) {
      expect(() => parsePreferencesUpdateRequest({ aiDifficulty })).toThrow()
    }
    expect(() =>
      parsePreferences({ lastPlayedDeckId: null, aiDifficulty: 'unknown' })
    ).toThrow()
  })
})

describe('graphics preferences', () => {
  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false]
  ])(
    'persists independent 3D=%s and shadows=%s settings',
    async (enable3dElements, enableShadows) => {
      const { repository, filePath } = await createRepository()
      await repository.set({
        ...(await repository.get()),
        enable3dElements,
        enableShadows
      })
      const reloaded = new PreferencesRepository(filePath)
      await reloaded.set({ ...(await reloaded.get()), cursorScale: 0.75 })
      expect(await new PreferencesRepository(filePath).get()).toMatchObject({
        enable3dElements,
        enableShadows,
        cursorScale: 0.75
      })
    }
  )
  it('defaults missing graphics fields and rejects nonboolean updates', () => {
    expect(
      parsePreferences({ lastPlayedDeckId: null, aiDifficulty: 'expert' })
    ).toMatchObject({
      enable3dElements: true,
      enableShadows: true
    })
    for (const key of ['enable3dElements', 'enableShadows']) {
      for (const value of [null, 0, 'false', {}]) {
        expect(() => parsePreferencesUpdateRequest({ [key]: value })).toThrow()
      }
      expect(parsePreferencesUpdateRequest({ [key]: false })).toEqual({ [key]: false })
    }
  })
})

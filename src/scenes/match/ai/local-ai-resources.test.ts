import { describe, expect, it } from 'vitest'
import { applyConstructedResult } from '../../../game-rules/ranking/constructed-ranking'
import {
  effectiveLocalAiDifficulty,
  LOCAL_AI_RESOURCE_PROFILES,
  resolveLocalAiBudget
} from './local-ai-resources'

const seasonKey = '2026-12'

describe('Auto AI resources', () => {
  it('increases the turn and cumulative search budgets at every numbered rank', () => {
    let previousSearchBudget = 0
    for (let rank = 25; rank >= 1; rank--) {
      const budget = resolveLocalAiBudget('auto', { tier: 'rank', rank, seasonKey })
      expect(budget.turnBudgetMs).toBe(10_000 + (25 - rank) * 2_000)
      expect(budget.searchBudgetMs).toBeGreaterThan(previousSearchBudget)
      previousSearchBudget = budget.searchBudgetMs
    }
  })

  it.each([999, 1])('uses the exact Expert profile at Legend %s', (legendRank) => {
    expect(
      resolveLocalAiBudget('auto', { tier: 'legend', legendRank, seasonKey })
    ).toBe(LOCAL_AI_RESOURCE_PROFILES.expert)
  })

  it('uses the updated rank for the next match', () => {
    const rank = { tier: 'rank', rank: 25, seasonKey } as const
    const firstMatchBudget = resolveLocalAiBudget('auto', rank)
    const nextRank = applyConstructedResult(rank, 'win')

    expect(firstMatchBudget).toBe(LOCAL_AI_RESOURCE_PROFILES.easy)
    expect(resolveLocalAiBudget('auto', nextRank).turnBudgetMs).toBe(12_000)
    expect(firstMatchBudget.turnBudgetMs).toBe(10_000)
  })

  it.each([undefined, 'arena', 'tavern-brawl'] as const)(
    'keeps manual choices fixed for mode %s and scales Auto only in Constructed',
    (mode) => {
      const rank = { tier: 'rank', rank: 15, seasonKey } as const
      for (const difficulty of ['easy', 'expert'] as const) {
        expect(
          resolveLocalAiBudget(effectiveLocalAiDifficulty(difficulty, mode), rank)
        ).toBe(LOCAL_AI_RESOURCE_PROFILES[difficulty])
      }
      const auto = resolveLocalAiBudget(effectiveLocalAiDifficulty('auto', mode), rank)
      if (mode === undefined) expect(auto.turnBudgetMs).toBe(30_000)
      else expect(auto).toBe(LOCAL_AI_RESOURCE_PROFILES.expert)
    }
  )
})

import type { GameRoute } from '../../../application/navigation/game-route'
import type { AiDifficulty } from '../../../desktop/contracts/ipc/preferences'
import {
  CONSTRUCTED_START_RANK,
  CONSTRUCTED_TOP_RANK,
  type ConstructedRankState
} from '../../../game-rules/ranking/constructed-ranking'
import {
  EXPERT_AI_DEFAULT_BUDGET,
  expertAiBudgetForTurn,
  type ExpertAiBudget
} from './expert-ai-worker-protocol'

export type LocalAiDifficulty = 'easy' | 'expert'

/**
 * Difficulty changes only the search allowance. Both profiles use the same
 * Expert policy, fair information, deck strategy, worker and safety checks.
 * Easy is an initial resource reduction, not a calibrated strength target.
 */
export const LOCAL_AI_RESOURCE_PROFILES: Readonly<
  Record<LocalAiDifficulty, ExpertAiBudget>
> = {
  easy: expertAiBudgetForTurn(10_000),
  // Keep this exact object and its values as the production Expert baseline.
  expert: EXPERT_AI_DEFAULT_BUDGET
}

export function effectiveLocalAiDifficulty(
  difficulty: AiDifficulty,
  mode: GameRoute['mode']
): AiDifficulty {
  return difficulty === 'auto' && mode !== undefined ? 'expert' : difficulty
}

export function resolveLocalAiBudget(
  difficulty: AiDifficulty,
  currentRank?: ConstructedRankState
): ExpertAiBudget {
  if (difficulty !== 'auto') return LOCAL_AI_RESOURCE_PROFILES[difficulty]

  const { easy, expert } = LOCAL_AI_RESOURCE_PROFILES
  if (currentRank?.tier === 'legend') return expert

  const steps = CONSTRUCTED_START_RANK - (currentRank?.rank ?? CONSTRUCTED_START_RANK)
  if (steps === 0) return easy

  const ladderSteps = CONSTRUCTED_START_RANK - CONSTRUCTED_TOP_RANK + 1
  const progress = steps / ladderSteps
  return expertAiBudgetForTurn(
    Math.round(easy.turnBudgetMs + (expert.turnBudgetMs - easy.turnBudgetMs) * progress)
  )
}

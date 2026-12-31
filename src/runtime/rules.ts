import type { RuleCandidate } from './opportunity'
import type { SingleSequence } from './single'

// Standalone media lookup for an already selected, immutable release target.
export interface RuntimeRules {
  revision: number
  candidates: RuleCandidate[]
  resolve: (rule: RuleCandidate) => Promise<SingleSequence | undefined>
}

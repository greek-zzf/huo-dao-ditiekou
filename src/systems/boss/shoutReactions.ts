import type { BossShoutReactionType } from '../../types';
import type { BossShoutReactionContext, BossShoutReactionOutcome } from './types';

type ShoutReactionHandler = (ctx: BossShoutReactionContext) => BossShoutReactionOutcome;

const SHOUT_REACTION_HANDLERS: Record<BossShoutReactionType, ShoutReactionHandler> = {
  extend_telegraph: ({ moves, reaction }) => {
    const extraSec = reaction.extraSec;
    let affectedCount = 0;
    for (const move of moves) {
      if (move.extendTelegraph(extraSec)) {
        affectedCount += 1;
      }
    }
    return {
      triggered: affectedCount > 0,
      label:
        affectedCount > 0
          ? `预警 +${extraSec.toFixed(1)}s`
          : '无当前预警',
      affectedCount,
    };
  },
};

export function applyBossShoutReaction(
  ctx: BossShoutReactionContext,
): BossShoutReactionOutcome {
  const handler = SHOUT_REACTION_HANDLERS[ctx.reaction.type];
  if (!handler) {
    return { triggered: false, label: '', affectedCount: 0 };
  }
  return handler(ctx);
}

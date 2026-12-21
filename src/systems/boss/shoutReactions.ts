import type { BossShoutReactionType } from '../../types';
import type { BossShoutReactionContext, BossShoutReactionOutcome } from './types';

type ShoutReactionHandler = (ctx: BossShoutReactionContext) => BossShoutReactionOutcome;

const SHOUT_REACTION_HANDLERS: Record<BossShoutReactionType, ShoutReactionHandler> = {
  extend_telegraph: ({ moves, reaction }) => {
    if (reaction.type !== 'extend_telegraph') {
      return { triggered: false, label: '', affectedCount: 0 };
    }
    const extraSec = reaction.extraSec;
    let affectedCount = 0;
    for (const move of moves) {
      if (move.extendTelegraph(extraSec)) {
        affectedCount += 1;
      }
    }
    return {
      triggered: affectedCount > 0,
      label: affectedCount > 0 ? `预警 +${extraSec.toFixed(1)}s` : '无当前预警',
      affectedCount,
    };
  },
  widen_gap: ({ moves, reaction }) => {
    if (reaction.type !== 'widen_gap') {
      return { triggered: false, label: '', affectedCount: 0 };
    }
    // Widen the leading active/telegraphing formation column's gap (110px -> 160px)
    let affectedCount = 0;
    for (const move of moves) {
      if (move.widenGap?.(reaction.widenedGapPx)) {
        affectedCount += 1;
        break;
      }
    }
    if (affectedCount > 0) {
      return {
        triggered: true,
        label: `缺口变宽 ${Math.round(reaction.widenedGapPx)}px！`,
        affectedCount,
      };
    }
    // Outside formation waves (e.g. Phase 3 aimed dashes), extend telegraph slightly so shout stays useful
    const fallbackSec = reaction.fallbackExtraSec ?? 0;
    if (fallbackSec > 0) {
      let extended = 0;
      for (const move of moves) {
        if (move.extendTelegraph(fallbackSec)) {
          extended += 1;
        }
      }
      if (extended > 0) {
        return {
          triggered: true,
          label: `骑手避让！预警 +${fallbackSec.toFixed(1)}s`,
          affectedCount: extended,
        };
      }
    }
    return {
      triggered: false,
      label: '暂无可让路列队',
      affectedCount: 0,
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

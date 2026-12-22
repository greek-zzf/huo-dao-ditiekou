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
  repel: ({ moves, reaction, playerX, playerY }) => {
    if (reaction.type !== 'repel') return { triggered: false, label: '', affectedCount: 0 };
    let repelled = 0;
    for (const move of moves) {
      if (move.widenGap?.(reaction.widenedGapPx)) {
        return { triggered: true, label: '不用！缺口变宽', affectedCount: 1, repelled: 1 };
      }
      repelled += move.repel?.(playerX, playerY, reaction.radius, reaction.backOffSec) ?? 0;
    }
    if (repelled > 0) {
      return { triggered: true, label: `不用！赶开 ${repelled} 个`, affectedCount: repelled, repelled };
    }
    let extended = 0;
    for (const move of moves) {
      if (move.extendTelegraph(reaction.fallbackExtraSec)) extended += 1;
    }
    return {
      triggered: extended > 0,
      label: extended > 0 ? `预警 +${reaction.fallbackExtraSec.toFixed(1)}s` : '不用！',
      affectedCount: extended,
    };
  },
  cancel_wave: ({ moves, reaction, playerX, playerY }) => {
    if (reaction.type !== 'cancel_wave') return { triggered: false, label: '', affectedCount: 0 };
    const waves = moves
      .filter((m) => m.distanceToFront && (m.isTelegraphing() || m.isActive()))
      .sort((a, b) => a.distanceToFront!(playerX, playerY) - b.distanceToFront!(playerX, playerY));
    for (const wave of waves) {
      if (wave.cancelWave?.()) {
        return { triggered: true, label: '盖过喇叭！声波没了', affectedCount: 1, wavesCancelled: 1 };
      }
    }
    let extended = 0;
    for (const move of moves) {
      if (move.extendTelegraph(reaction.fallbackExtraSec)) extended += 1;
    }
    return {
      triggered: extended > 0,
      label: extended > 0 ? `预警 +${reaction.fallbackExtraSec.toFixed(1)}s` : '',
      affectedCount: extended,
    };
  },
  // The flash itself lives in BossDirector, which handles it before asking here
  cancel_flash: ({ moves, reaction }) => {
    if (reaction.type !== 'cancel_flash') return { triggered: false, label: '', affectedCount: 0 };
    let extended = 0;
    for (const move of moves) {
      if (move.extendTelegraph(reaction.fallbackExtraSec)) extended += 1;
    }
    return {
      triggered: extended > 0,
      label: extended > 0 ? `预警 +${reaction.fallbackExtraSec.toFixed(1)}s` : '',
      affectedCount: extended,
    };
  },
  hold_gap: ({ moves, reaction, arena }) => {
    if (reaction.type !== 'hold_gap') {
      return { triggered: false, label: '', affectedCount: 0 };
    }
    // During the final race the closing gap stays open longer; earlier phases just buy warning time
    if (arena?.delayClosing(reaction.holdSec)) {
      return {
        triggered: true,
        label: `缝晚 ${reaction.holdSec.toFixed(0)} 秒关！`,
        affectedCount: 1,
      };
    }
    let extended = 0;
    for (const move of moves) {
      if (move.extendTelegraph(reaction.fallbackExtraSec)) extended += 1;
    }
    return {
      triggered: extended > 0,
      label: extended > 0 ? `预警 +${reaction.fallbackExtraSec.toFixed(1)}s` : '无当前预警',
      affectedCount: extended,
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

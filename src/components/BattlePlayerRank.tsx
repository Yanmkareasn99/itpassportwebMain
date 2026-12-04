import { useEffect, useState } from 'react';
import { Coins } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { formatCoinAmount, languageLocales, translate } from '../i18n';
import { getRankProgress, PLACEMENT_MATCH_COUNT } from '../lib/ranks';
import { supabase } from '../lib/supabase';
import BattleAvatar from './BattleAvatar';
import RankBadge from './RankBadge';

interface PlayerRank {
  rating: number;
  placement_matches_completed: number;
  wins: number;
  losses: number;
  matches_played: number;
  current_win_streak: number;
}

export default function BattlePlayerRank({ playerName, avatarUrl, balance, online }: {
  playerName: string;
  avatarUrl?: string | null;
  balance: number | null;
  online: boolean;
}) {
  const { language } = useLanguage();
  const [rank, setRank] = useState<PlayerRank | 'unavailable' | null>(null);

  useEffect(() => {
    if (!online) return;
    let current = true;

    async function loadRank() {
      try {
        const { data, error } = await supabase.rpc('get_battle_player_stats').maybeSingle<PlayerRank>();
        if (error) throw error;
        if (current) setRank(data ?? 'unavailable');
      } catch {
        if (current) setRank('unavailable');
      }
    }

    void loadRank();
    return () => { current = false; };
  }, [online]);

  const locale = languageLocales[language];
  const stats = rank === 'unavailable' ? null : rank;
  const placing = stats && stats.placement_matches_completed < PLACEMENT_MATCH_COUNT;
  const progress = stats && !placing ? getRankProgress(stats.rating) : null;
  const progressLabel = stats && (placing ? translate(language, 'rank.placementProgress', {
    completed: stats.placement_matches_completed, total: PLACEMENT_MATCH_COUNT,
  }) : progress ? translate(language, 'battleUi.nextRank', {
    points: progress.pointsNeeded.toLocaleString(locale), rank: translate(language, `rank.${progress.nextRank}`),
  }) : translate(language, 'battleUi.topRank'));
  const progressPercent = placing && stats ? 100 * stats.placement_matches_completed / PLACEMENT_MATCH_COUNT : progress?.percent ?? 100;

  return (
    <section aria-label={translate(language, 'battleUi.rankedMatch')}
      className="flex min-w-0 flex-col justify-center gap-5 rounded-[1.75rem] border border-indigo-100 bg-white p-5 text-indigo-950 shadow-sm sm:p-6 dark:border-indigo-400/20 dark:bg-[#121830] dark:text-white">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <BattleAvatar url={avatarUrl} className="h-14 w-14" />
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-lg font-extrabold">{playerName}</h2>
          {stats && <RankBadge rating={stats.rating} placementMatchesCompleted={stats.placement_matches_completed} />}
        </div>
        {balance !== null && <span aria-label={translate(language, 'ui.points')}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-amber-100/80 px-2.5 py-2 text-sm font-bold tabular-nums text-amber-950 dark:bg-amber-300/10 dark:text-amber-200">
          <Coins aria-hidden="true" className="h-4 w-4" />{formatCoinAmount(language, balance)}
        </span>}
      </div>
      {rank === 'unavailable' && <p role="status" className="text-sm text-slate-600 dark:text-slate-300">{translate(language, 'rank.unavailable')}</p>}
      {stats && (
        <>
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="text-2xl font-black tabular-nums">{translate(language, 'rank.amount', { count: stats.rating.toLocaleString(locale) })}</p>
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">{progressLabel}</p>
            </div>
            <div role="progressbar" aria-label={progressLabel ?? undefined} aria-valuenow={progressPercent} aria-valuemin={0} aria-valuemax={100}
              className="mt-2 h-2 overflow-hidden rounded-full bg-indigo-100 dark:bg-white/10">
              <div className="h-full rounded-full bg-gradient-to-r from-indigo-600 to-violet-500 dark:from-cyan-400 dark:to-indigo-400" style={{ width: `${progressPercent}%` }} />
            </div>
          </div>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {([
              ['ui.wins', stats.wins.toLocaleString(locale)],
              ['battleUi.losses', stats.losses.toLocaleString(locale)],
              ['battleUi.winRate', (stats.matches_played ? stats.wins / stats.matches_played : 0).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })],
              ['battleUi.winStreak', stats.current_win_streak.toLocaleString(locale)],
            ] as const).map(([label, value]) => (
              <div key={label} className="min-w-0 rounded-xl bg-indigo-50 p-2.5 dark:bg-white/5">
                <dt className="break-words text-xs font-semibold text-slate-600 dark:text-slate-300">{translate(language, label)}</dt>
                <dd className="mt-0.5 text-lg font-black tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </section>
  );
}

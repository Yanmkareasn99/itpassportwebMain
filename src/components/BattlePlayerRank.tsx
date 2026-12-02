import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { languageLocales, translate } from '../i18n';
import { PLACEMENT_MATCH_COUNT } from '../lib/ranks';
import { supabase } from '../lib/supabase';
import RankBadge from './RankBadge';

interface PlayerRank {
  rating: number;
  placement_matches_completed: number;
}

export default function BattlePlayerRank() {
  const { language } = useLanguage();
  const [rank, setRank] = useState<PlayerRank | 'unavailable' | null>(null);

  useEffect(() => {
    let current = true;

    async function loadRank() {
      try {
        const { data, error } = await supabase.rpc('get_player_rating').maybeSingle<PlayerRank>();
        if (error) throw error;
        if (current) setRank(data ?? 'unavailable');
      } catch {
        if (current) setRank('unavailable');
      }
    }

    void loadRank();
    return () => { current = false; };
  }, []);

  if (rank === 'unavailable') {
    return <p role="status" className="text-center text-xs text-slate-600 dark:text-slate-300">{translate(language, 'rank.unavailable')}</p>;
  }
  if (!rank) return null;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl bg-white px-4 py-3 ring-1 ring-indigo-100 dark:bg-[#0f1530] dark:ring-indigo-400/15">
      <div>
        <p className="text-xs font-medium text-slate-600 dark:text-slate-400">{translate(language, 'rank.rankPoints')}</p>
        <p className="font-bold tabular-nums text-indigo-950 dark:text-white">
          {translate(language, 'rank.amount', { count: rank.rating.toLocaleString(languageLocales[language]) })}
        </p>
      </div>
      <RankBadge rating={rank.rating} placementMatchesCompleted={rank.placement_matches_completed} />
      {rank.placement_matches_completed < PLACEMENT_MATCH_COUNT && (
        <p className="text-xs text-slate-600 dark:text-slate-300">
          {translate(language, 'rank.placementProgress', { completed: rank.placement_matches_completed, total: PLACEMENT_MATCH_COUNT })}
        </p>
      )}
    </div>
  );
}

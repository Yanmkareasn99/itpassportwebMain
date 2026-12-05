import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { languageLocales, translate } from '../i18n';
import { supabase } from '../lib/supabase';
import BattleAvatar from './BattleAvatar';
import RankBadge from './RankBadge';

interface LeaderboardRow {
  ranking_position: number;
  user_id: string;
  name: string;
  avatar_url: string | null;
  rating: number;
}

interface HistoryRow {
  match_id: string;
  mode: 'ranked' | 'private' | 'legacy';
  played_at: string;
  opponent_name: string | null;
  player_score: number | null;
  opponent_score: number | null;
  outcome: 'win' | 'loss' | 'draw' | 'forfeit_win' | 'forfeit_loss' | null;
}

const outcomeLabel = {
  win: 'ui.victory', forfeit_win: 'ui.victory', loss: 'ui.defeat', forfeit_loss: 'ui.defeat', draw: 'ui.draw',
} as const;

type Records =
  | { mode: 'leaderboard'; rows: LeaderboardRow[] }
  | { mode: 'history'; rows: HistoryRow[] };

export default function BattleRecords({ mode }: { mode: Records['mode'] }) {
  const { language } = useLanguage();
  const [data, setData] = useState<Records | 'failed' | null>(null);
  const [retry, setRetry] = useState(0);
  const locale = languageLocales[language];

  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const { data: rows, error } = await supabase.rpc(mode === 'leaderboard' ? 'get_ranked_leaderboard' : 'get_battle_history', { page_size: 10 });
        if (error) throw error;
        if (current) setData(mode === 'leaderboard'
          ? { mode, rows: (rows ?? []) as LeaderboardRow[] }
          : { mode, rows: (rows ?? []) as HistoryRow[] });
      } catch { if (current) setData('failed'); }
    }
    void load();
    return () => { current = false; };
  }, [mode, retry]);

  return (
    <section id="battle-records" aria-labelledby="battle-records-panel-title"
      className="rounded-[1.75rem] border border-indigo-100 bg-white p-5 text-indigo-950 dark:border-indigo-400/20 dark:bg-[#121830] dark:text-white">
      <h2 id="battle-records-panel-title" className="text-xl font-extrabold">{translate(language, `battleUi.${mode}`)}</h2>
      {!data && <p role="status" className="mt-3 text-sm">{translate(language, 'ui.loadingRanking')}</p>}
      {data === 'failed' && <div className="mt-3 flex flex-wrap items-center gap-3">
        <p role="alert" className="text-sm">{translate(language, 'battleUi.recordsError')}</p>
        <button type="button" className="battle-lobby-action px-3" onClick={() => { setData(null); setRetry(value => value + 1); }}>
          {translate(language, 'battleUi.retry')}
        </button>
      </div>}
      {data && data !== 'failed' && data.rows.length === 0 && <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
        {translate(language, mode === 'leaderboard' ? 'ui.noRanking' : 'battleUi.historyEmpty')}
      </p>}
      {data && data !== 'failed' && (
        <ul className="mt-3 divide-y divide-indigo-100 dark:divide-indigo-400/15">
          {data.mode === 'leaderboard' ? data.rows.map(row => (
            <li key={row.user_id} className="flex flex-wrap items-center gap-2.5 py-2.5 text-sm">
              <span className="min-w-7 font-bold tabular-nums">#{row.ranking_position}</span>
              <BattleAvatar url={row.avatar_url} className="h-9 w-9" />
              <span className="min-w-20 flex-1 break-words font-semibold">{row.name}</span>
              <RankBadge rating={row.rating} placementMatchesCompleted={5} />
              <span className="font-bold tabular-nums">{translate(language, 'rank.amount', { count: row.rating.toLocaleString(locale) })}</span>
            </li>
          )) : data.rows.map(row => (
            <li key={row.match_id} className="flex flex-wrap justify-between gap-2 py-3 text-sm">
              <div>
                <p className="break-words font-bold">{row.opponent_name ?? translate(language, 'ui.opponent')}</p>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {translate(language, row.mode === 'ranked' ? 'battleUi.rankedMatch' : `battleUi.${row.mode}`)} ·{' '}
                  <time dateTime={row.played_at}>{new Date(row.played_at).toLocaleDateString(locale)}</time>
                </p>
              </div>
              <div className="text-end">
                <p className="font-bold">{translate(language, row.outcome ? outcomeLabel[row.outcome] : 'onlineBattle.closed')}</p>
                {row.player_score !== null && row.opponent_score !== null && <p className="tabular-nums">{row.player_score} – {row.opponent_score}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

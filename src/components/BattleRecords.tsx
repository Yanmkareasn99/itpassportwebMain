import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { formatCoinAmount, languageLocales, translate } from '../i18n';
import {
  BATTLE_RECORDS_PAGE_SIZE, battleHistoryModes, battleHistoryResults, formatBattleWinRate,
  getBattleHistoryPage, getRankedLeaderboardPage, getRankedPlayerProfile,
  type BattleHistoryMode, type BattleHistoryResult, type BattleHistoryRow,
  type RankedLeaderboardRow, type RankedPlayerProfile,
} from '../lib/battleRecords';
import { PLACEMENT_MATCH_COUNT } from '../lib/ranks';
import BattleAvatar from './BattleAvatar';
import RankBadge from './RankBadge';

const modeLabels = { ranked: 'battleUi.rankedMatch', private: 'battleUi.private', legacy: 'battleUi.legacy' } as const;
const resultLabels = {
  win: 'battleRecords.win', loss: 'battleRecords.loss', draw: 'ui.draw', cancelled: 'battleRecords.cancelled',
  forfeit_win: 'battleRecords.forfeitWin', forfeit_loss: 'battleRecords.forfeitLoss',
} as const;
const filterLabels = { ...modeLabels, ...resultLabels };
const historyFilters = [
  { name: 'mode', label: 'battleRecords.modeFilter', all: 'battleRecords.allModes', options: battleHistoryModes },
  { name: 'outcome', label: 'battleRecords.resultFilter', all: 'battleRecords.allResults', options: battleHistoryResults },
] as const;

function RecordsError({ onRetry }: { onRetry: () => void }) {
  const { language } = useLanguage();
  return (
    <div className="flex flex-wrap items-center gap-3 py-2">
      <p role="alert" className="text-sm text-rose-800 dark:text-rose-200">{translate(language, 'battleUi.recordsError')}</p>
      <button type="button" className="battle-lobby-action" onClick={onRetry}>{translate(language, 'battleUi.retry')}</button>
    </div>
  );
}

function RankedProfile() {
  const { language } = useLanguage();
  const [profile, setProfile] = useState<RankedPlayerProfile | 'unavailable' | 'failed' | null>(null);
  const [retry, setRetry] = useState(0);
  const locale = languageLocales[language];

  useEffect(() => {
    let current = true;
    getRankedPlayerProfile().then(data => {
      if (current) setProfile(data ?? 'unavailable');
    }).catch(() => {
      if (current) setProfile('failed');
    });
    return () => { current = false; };
  }, [retry]);

  const rp = (value: number) => translate(language, 'rank.amount', { count: value.toLocaleString(locale) });
  const profileStats = profile && profile !== 'failed' && profile !== 'unavailable' ? profile : null;

  return (
    <section aria-labelledby="ranked-profile-title" className="min-w-0 rounded-2xl border border-indigo-100 bg-indigo-50/70 p-4 dark:border-indigo-400/20 dark:bg-indigo-400/10">
      <h3 id="ranked-profile-title" className="text-lg font-extrabold">{translate(language, 'battleRecords.playerStats')}</h3>
      {!profile && <p role="status" className="mt-3 text-sm">{translate(language, 'battleRecords.loading')}</p>}
      {profile === 'unavailable' && <p className="mt-3 text-sm">{translate(language, 'rank.unavailable')}</p>}
      {profile === 'failed' && <RecordsError onRetry={() => { setProfile(null); setRetry(value => value + 1); }} />}
      {profileStats && (
        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3 text-sm">
          <div>
            <dt className="font-semibold">{translate(language, 'battleRecords.currentRank')}</dt>
            <dd className="mt-1"><RankBadge rating={profileStats.rating} placementMatchesCompleted={profileStats.placement_matches_completed} /></dd>
          </div>
          <div>
            <dt className="font-semibold">{translate(language, 'battleRecords.highestRank')}</dt>
            <dd className="mt-1"><RankBadge rating={profileStats.highest_placed_rating ?? profileStats.rating}
              placementMatchesCompleted={profileStats.placement_matches_completed} /></dd>
          </div>
          <div className="col-span-2 rounded-xl bg-white p-2.5 dark:bg-white/10">
            <dt className="font-semibold">{translate(language, 'battleRecords.position')}</dt>
            <dd className="mt-0.5 font-black tabular-nums">
              {profileStats.ranking_position === null ? '—' : `#${profileStats.ranking_position.toLocaleString(locale)}`}
            </dd>
            {profileStats.placement_matches_completed < PLACEMENT_MATCH_COUNT && (
              <dd className="mt-1 text-xs text-slate-600 dark:text-slate-300">{translate(language, 'rank.placementProgress', {
                completed: profileStats.placement_matches_completed, total: PLACEMENT_MATCH_COUNT,
              })}</dd>
            )}
          </div>
          {([
            ['rank.rankPoints', rp(profileStats.rating)],
            ['battleRecords.highestRP', rp(profileStats.highest_rating)],
            ['ui.wins', profileStats.wins.toLocaleString(locale)],
            ['battleUi.losses', profileStats.losses.toLocaleString(locale)],
            ['battleRecords.draws', profileStats.draws.toLocaleString(locale)],
            ['battleRecords.matches', profileStats.matches_played.toLocaleString(locale)],
            ['battleUi.winRate', formatBattleWinRate(language, profileStats.wins, profileStats.matches_played)],
            ['battleUi.winStreak', profileStats.current_win_streak.toLocaleString(locale)],
            ['battleRecords.longestStreak', profileStats.longest_win_streak.toLocaleString(locale)],
            ['battleRecords.netCoins', formatCoinAmount(language, profileStats.net_ranked_coins, profileStats.net_ranked_coins !== 0)],
          ] as const).map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs leading-snug text-slate-600 dark:text-slate-300">{translate(language, label)}</dt>
              <dd className="mt-0.5 break-words font-bold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function LeaderboardRows({ rows, playerId }: { rows: RankedLeaderboardRow[]; playerId?: string }) {
  const { language } = useLanguage();
  const locale = languageLocales[language];

  return (
    <ol className="space-y-2">
      {rows.map(row => {
        const yours = row.user_id === playerId;
        return (
          <li key={row.user_id} className={`grid min-w-0 gap-2 rounded-xl border p-2.5 text-sm sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]
            sm:items-center ${yours ? 'border-indigo-300 bg-indigo-50 dark:border-indigo-300/40 dark:bg-indigo-400/10'
              : 'border-indigo-100 dark:border-indigo-400/20'}`}>
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-8 font-extrabold tabular-nums">#{row.ranking_position.toLocaleString(locale)}</span>
              <BattleAvatar url={row.avatar_url} className="h-9 w-9" />
              <div className="min-w-0">
                <p className="font-bold [overflow-wrap:anywhere]">{row.name}{yours && <span className="ms-1 text-xs font-semibold text-indigo-700 dark:text-indigo-200">{translate(language, 'ui.you')}</span>}</p>
                <div className="mt-0.5"><RankBadge rating={row.rating} placementMatchesCompleted={PLACEMENT_MATCH_COUNT} /></div>
              </div>
            </div>
            <dl className="grid min-w-0 grid-cols-3 gap-1.5 border-t border-indigo-100 pt-2 text-center sm:border-t-0 sm:pt-0 dark:border-indigo-400/20">
              {([
                ['rank.rankPoints', translate(language, 'rank.amount', { count: row.rating.toLocaleString(locale) })],
                ['battleUi.winRate', formatBattleWinRate(language, row.wins, row.matches_played)],
                ['battleRecords.completedMatches', row.matches_played.toLocaleString(locale)],
              ] as const).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">{translate(language, label)}</dt>
                  <dd className="font-bold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          </li>
        );
      })}
    </ol>
  );
}

function HistoryRows({ rows }: { rows: BattleHistoryRow[] }) {
  const { language } = useLanguage();
  const dateFormat = new Intl.DateTimeFormat(languageLocales[language], { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <ul className="space-y-2">
      {rows.map(row => {
        const outcome = row.outcome ? resultLabels[row.outcome] : row.state === 'cancelled' || row.state === 'expired'
          ? 'battleRecords.cancelled' : 'battleRecords.unknownResult';
        return (
          <li key={row.match_id} className="grid min-w-0 gap-2 rounded-xl border border-indigo-100 p-3 text-sm sm:grid-cols-2 sm:items-center dark:border-indigo-400/20">
            <div className="min-w-0 space-y-1">
              <p className="font-bold [overflow-wrap:anywhere]">{row.opponent_name ?? translate(language, 'battleRecords.opponentUnavailable')}</p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-semibold dark:bg-indigo-400/15">{translate(language, modeLabels[row.mode])}</span>
                <span className="font-semibold">{translate(language, outcome)}</span>
                {row.played_at && <time className="text-slate-600 dark:text-slate-300" dateTime={row.played_at}>{dateFormat.format(new Date(row.played_at))}</time>}
              </div>
            </div>
            <dl className="grid min-w-0 grid-cols-3 gap-2 border-t border-indigo-100 pt-2 text-center sm:border-t-0 sm:pt-0 dark:border-indigo-400/20">
              {([
                ['battleUi.finalScore', row.player_score == null || row.opponent_score == null ? '—' : `${row.player_score} – ${row.opponent_score}`],
                ['battleRecords.rpChange', row.rating_delta == null ? '—' : translate(language, 'rank.amount', {
                  count: row.rating_delta.toLocaleString(languageLocales[language], { signDisplay: 'exceptZero' }),
                })],
                ['battleRecords.mcChange', row.coin_delta == null ? '—' : formatCoinAmount(language, row.coin_delta, row.coin_delta !== 0)],
              ] as const).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">{translate(language, label)}</dt>
                  <dd className="font-bold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          </li>
        );
      })}
    </ul>
  );
}

type Records = { mode: 'leaderboard'; rows: RankedLeaderboardRow[] } | { mode: 'history'; rows: BattleHistoryRow[] };

export default function BattleRecords({ mode, playerId }: { mode: Records['mode']; playerId?: string }) {
  const { language } = useLanguage();
  const [data, setData] = useState<Records | 'failed' | null>(null);
  const [page, setPage] = useState(0);
  const [modeFilter, setModeFilter] = useState<BattleHistoryMode | ''>('');
  const [outcomeFilter, setOutcomeFilter] = useState<BattleHistoryResult | ''>('');
  const [retry, setRetry] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const result = data === 'failed' ? null : data;
  const hasNext = (result?.rows.length ?? 0) > BATTLE_RECORDS_PAGE_SIZE;

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: 'start' });
  }, []);
  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const next: Records = mode === 'leaderboard'
          ? { mode, rows: await getRankedLeaderboardPage(page) }
          : { mode, rows: await getBattleHistoryPage(page, modeFilter, outcomeFilter) };
        if (current) setData(next);
      } catch { if (current) setData('failed'); }
    }
    void load();
    return () => { current = false; };
  }, [mode, page, modeFilter, outcomeFilter, retry]);

  function changePage(next: number) {
    setData(null);
    setPage(next);
  }

  function navigatePage(next: number) {
    changePage(next);
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: 'start' });
  }

  return (
    <section id="battle-records" aria-labelledby="battle-records-panel-title"
      className="rounded-[1.75rem] border border-indigo-100 bg-white p-4 text-indigo-950 sm:p-5 dark:border-indigo-400/20 dark:bg-[#121830] dark:text-white">
      <h2 ref={heading} tabIndex={-1} id="battle-records-panel-title" className="scroll-mt-24 text-xl font-extrabold focus:outline-none">
        {translate(language, `battleUi.${mode}`)}
      </h2>
      {mode === 'history' && <div className="my-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {historyFilters.map(filter => (
          <label key={filter.name} className="min-w-0 text-sm font-semibold">
            {translate(language, filter.label)}
            <select value={filter.name === 'mode' ? modeFilter : outcomeFilter}
              className="mt-1 block min-h-11 w-full rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 dark:border-indigo-400/25 dark:bg-[#171e3e]"
              onChange={event => {
                if (event.target.value === (filter.name === 'mode' ? modeFilter : outcomeFilter)) return;
                changePage(0);
                if (filter.name === 'mode') setModeFilter(event.target.value as BattleHistoryMode | '');
                else setOutcomeFilter(event.target.value as BattleHistoryResult | '');
              }}>
              <option value="">{translate(language, filter.all)}</option>
              {filter.options.map(option => <option key={option} value={option}>
                {translate(language, filterLabels[option])}
              </option>)}
            </select>
          </label>
        ))}
      </div>}
      <div className={`mt-3 grid min-w-0 gap-4 ${mode === 'leaderboard' ? 'lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start' : ''}`}>
        {mode === 'leaderboard' && <div className="lg:col-start-2 lg:row-start-1"><RankedProfile /></div>}
        <div className="min-w-0 space-y-3 lg:col-start-1 lg:row-start-1">
          {!data && <p role="status" className="text-sm">{translate(language, 'battleRecords.loading')}</p>}
          {data === 'failed' && <RecordsError onRetry={() => { setData(null); setRetry(value => value + 1); }} />}
          {result && result.rows.length === 0 && <p className="text-sm text-slate-600 dark:text-slate-300">
            {translate(language, mode === 'leaderboard' ? 'ui.noRanking' : modeFilter || outcomeFilter ? 'battleRecords.noMatches' : 'battleUi.historyEmpty')}
          </p>}
          {result?.mode === 'leaderboard' && <LeaderboardRows rows={result.rows.slice(0, BATTLE_RECORDS_PAGE_SIZE)} playerId={playerId} />}
          {result?.mode === 'history' && <HistoryRows rows={result.rows.slice(0, BATTLE_RECORDS_PAGE_SIZE)} />}
          {(page > 0 || hasNext) && (
            <nav aria-label={translate(language, 'battleRecords.pagination')} className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" className="battle-lobby-action" disabled={page === 0 || !data} onClick={() => navigatePage(page - 1)}>
                <ChevronLeft aria-hidden="true" className="h-4 w-4" />{translate(language, 'battleRecords.previous')}
              </button>
              <p role="status" className="text-sm font-semibold tabular-nums">{translate(language, 'battleRecords.page', { count: page + 1 })}</p>
              <button type="button" className="battle-lobby-action" disabled={!hasNext} onClick={() => navigatePage(page + 1)}>
                {translate(language, 'battleRecords.next')}<ChevronRight aria-hidden="true" className="h-4 w-4" />
              </button>
            </nav>
          )}
        </div>
      </div>
    </section>
  );
}

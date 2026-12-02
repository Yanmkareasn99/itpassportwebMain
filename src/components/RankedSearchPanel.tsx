import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { languageLocales, translate } from '../i18n';
import type { RankedMatchmakingStatus } from '../lib/rankedMatchmaking';
import RankBadge from './RankBadge';

type SearchStatus = Extract<RankedMatchmakingStatus, { status: 'searching' }>;

export default function RankedSearchPanel({ search, busy, error, requeued, onCancel, onTraining }: {
  search: SearchStatus;
  busy: boolean;
  error: boolean;
  requeued: boolean;
  onCancel: () => void;
  onTraining: () => void;
}) {
  const { language } = useLanguage();
  const [elapsed, setElapsed] = useState(search.elapsed_seconds);
  const [continued, setContinued] = useState(false);
  const locale = languageLocales[language];
  const timeout = elapsed >= 60 && !continued;

  useEffect(() => {
    const started = performance.now() - search.elapsed_seconds * 1000;
    const update = () => setElapsed(Math.max(search.elapsed_seconds, Math.floor((performance.now() - started) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [search.elapsed_seconds]);

  const button = 'rounded-full px-4 py-2.5 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:opacity-50';

  return (
    <section aria-labelledby="ranked-search-title" className="rounded-3xl bg-white px-5 py-7 text-center text-indigo-950 ring-1 ring-indigo-100 dark:bg-[#0f1530] dark:text-white dark:ring-indigo-400/20">
      <div className="relative mx-auto mb-5 grid h-16 w-16 place-items-center">
        <span className="absolute inset-0 animate-ping rounded-full bg-violet-400/30 motion-reduce:animate-none" />
        <span className="relative grid h-16 w-16 place-items-center rounded-full bg-gradient-to-br from-violet-500 to-indigo-600">
          <Users aria-hidden="true" className="h-8 w-8 text-white" />
        </span>
      </div>
      <h2 id="ranked-search-title" className="text-xl font-extrabold">{translate(language, 'matchmaking.searching')}</h2>
      <div className="mt-3 flex flex-wrap items-center justify-center gap-2 text-sm font-semibold">
        <RankBadge rating={search.rating} placementMatchesCompleted={search.placements} />
        <span>{translate(language, 'rank.amount', { count: search.rating.toLocaleString(locale) })}</span>
      </div>
      <div className="mt-4 space-y-1 text-sm tabular-nums text-slate-600 dark:text-slate-300">
        <p>{translate(language, 'matchmaking.elapsed', { count: elapsed.toLocaleString(locale) })}</p>
        <p>{translate(language, 'matchmaking.range', { count: search.rating_range.toLocaleString(locale) })}</p>
      </div>
      <p role="status" className="mt-4 text-sm text-slate-600 dark:text-slate-300">
        {translate(language, requeued ? 'matchmaking.requeued' : timeout ? 'matchmaking.noOpponent' : 'matchmaking.searchHelp')}
      </p>
      {error && <p role="alert" className="mt-3 text-sm text-rose-700 dark:text-rose-300">{translate(language, 'matchmaking.connectionError')}</p>}
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {timeout && <button type="button" disabled={busy} className={`${button} bg-indigo-600 text-white`} onClick={() => setContinued(true)}>
          {translate(language, 'matchmaking.continue')}
        </button>}
        <button type="button" disabled={busy} className={`${button} bg-indigo-50 text-indigo-700 dark:bg-indigo-900 dark:text-indigo-100`} onClick={onCancel}>
          {translate(language, 'battlePage.cancelMatchmaking')}
        </button>
        {elapsed >= 60 && <button type="button" disabled={busy} className={`${button} bg-indigo-50 text-indigo-700 dark:bg-indigo-900 dark:text-indigo-100`} onClick={onTraining}>
          {translate(language, 'matchmaking.training')}
        </button>}
      </div>
    </section>
  );
}

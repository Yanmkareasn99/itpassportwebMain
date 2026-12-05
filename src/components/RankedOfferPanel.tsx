import { useEffect, useRef, useState } from 'react';
import { Check, Clock3 } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { formatCoinAmount, languageLocales, translate, type Language } from '../i18n';
import { getRankedMatchOffer, respondToRankedOffer, type RankedMatchOffer, type RankedOfferPlayer } from '../lib/rankedOffers';
import BattleAvatar from './BattleAvatar';
import RankBadge from './RankBadge';

const terminalStates = new Set(['completed', 'forfeited', 'cancelled', 'expired']);
const outcomeRows = [
  ['win', 'ui.victory'],
  ['loss', 'ui.defeat'],
  ['draw', 'ui.draw'],
] as const;

function formatRating(language: Language, rating: number, signed = false) {
  return translate(language, 'rank.amount', {
    count: rating.toLocaleString(languageLocales[language], { signDisplay: signed ? 'exceptZero' : 'auto' }),
  });
}

function OfferPlayer({ player, fallback, accepted, language }: {
  player: RankedOfferPlayer; fallback: string; accepted: boolean; language: Language;
}) {
  const StatusIcon = accepted ? Check : Clock3;
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-2 text-center">
      <BattleAvatar url={player.avatar_url} className="h-14 w-14 sm:h-[4.5rem] sm:w-[4.5rem]" />
      <p className="w-full break-words text-sm font-extrabold [overflow-wrap:anywhere] sm:text-lg">{player.name ?? fallback}</p>
      <RankBadge rating={player.rating} placementMatchesCompleted={player.placements} />
      <span className="text-sm font-semibold tabular-nums text-indigo-50">{formatRating(language, player.rating)}</span>
      <p className={`inline-flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-bold ${accepted
        ? 'bg-teal-300/15 text-teal-100' : 'bg-white/10 text-indigo-50'}`}>
        <StatusIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />{translate(language, accepted ? 'battleUi.ready' : 'battleUi.pending')}
      </p>
    </div>
  );
}

export default function RankedOfferPanel() {
  const [offer, setOffer] = useState<RankedMatchOffer | null>(null);
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState(false);
  const matchId = offer?.match_id;
  const terminal = Boolean(offer && terminalStates.has(offer.state));

  useEffect(() => {
    if (terminal || responding) return;
    let current = true;
    let loading = false;

    async function refresh() {
      if (loading) return;
      loading = true;
      try {
        const data = await getRankedMatchOffer(matchId);
        if (current) setOffer(data);
      } catch {
        if (current && matchId) setError(true);
      } finally {
        loading = false;
      }
    }

    void refresh();
    const poll = matchId ? window.setInterval(refresh, 1000) : undefined;
    return () => { current = false; window.clearInterval(poll); };
  }, [matchId, responding, terminal]);

  if (!offer) return null;

  async function respond(accept: boolean) {
    if (!matchId || responding) return;
    setResponding(true);
    setError(false);
    try {
      setOffer(await respondToRankedOffer(matchId, accept));
    } catch {
      setError(true);
    } finally {
      setResponding(false);
    }
  }

  return <RankedOfferDetails offer={offer} responding={responding} error={error} onResponse={respond} />;
}

export function RankedOfferDetails({ offer, responding, error, onResponse }: {
  offer: RankedMatchOffer;
  responding: boolean;
  error: boolean;
  onResponse: (accept: boolean) => void;
}) {
  const { language } = useLanguage();
  const [seconds, setSeconds] = useState(() =>
    Math.max(0, Math.ceil((Date.parse(offer.expires_at) - Date.parse(offer.server_time)) / 1000)),
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const expiresAt = offer.state === 'awaiting_acceptance' ? offer.expires_at : undefined;
  const serverTime = offer.server_time;

  useEffect(() => { heading.current?.focus(); }, [offer.match_id]);
  useEffect(() => {
    if (!expiresAt) return;
    const localDeadline = performance.now() + Date.parse(expiresAt) - Date.parse(serverTime);
    const update = () => setSeconds(Math.max(0, Math.ceil((localDeadline - performance.now()) / 1000)));
    update();
    const timer = window.setInterval(update, 250);
    return () => window.clearInterval(timer);
  }, [expiresAt, serverTime]);

  const frame = 'space-y-4 rounded-[1.75rem] border border-indigo-100 bg-white p-4 text-indigo-950 sm:p-6 dark:border-indigo-400/20 dark:bg-[#121830] dark:text-white';

  if (offer.state === 'completed' || offer.state === 'forfeited') {
    const title = outcomeRows.find(([outcome]) => outcome === offer.outcome)?.[1];
    return (
      <section aria-label={translate(language, 'battlePage.battleResult')} className={frame}>
        <h2 className="font-bold">{translate(language, title ?? 'battlePage.battleResult')}</h2>
        {offer.net_mc !== null && <p>{translate(language, 'rankedOffer.netCoins')} <strong>{formatCoinAmount(language, offer.net_mc, offer.net_mc !== 0)}</strong></p>}
        {offer.net_rp !== null && <p>{translate(language, 'rank.rankPoints')} <strong>{formatRating(language, offer.net_rp, true)}</strong></p>}
      </section>
    );
  }

  if (offer.state !== 'awaiting_acceptance') {
    const status = offer.state === 'expired' ? 'rankedOffer.expired'
      : offer.cancellation_reason === 'offer_changed' ? 'rankedOffer.changed'
      : offer.state === 'cancelled' ? 'rankedOffer.cancelled' : 'rankedOffer.accepted';
    return <p role="status" className={frame}>{translate(language, status)}</p>;
  }

  return (
    <section aria-labelledby="ranked-offer-title" className={frame}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 ref={heading} tabIndex={-1} id="ranked-offer-title" className="text-xl font-black focus:outline-none sm:text-2xl">{translate(language, 'rankedOffer.title')}</h2>
        <span role="timer" className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-100 px-2.5 py-2 text-sm font-bold tabular-nums dark:bg-indigo-400/15">
          <Clock3 aria-hidden="true" className="h-4 w-4" />{translate(language, 'rankedOffer.timeLeft', { count: seconds })}
        </span>
      </div>
      <div className="flex items-center gap-2 overflow-hidden rounded-2xl border border-indigo-300/20 bg-[linear-gradient(115deg,#20356a,#171d3d_48%,#382858)] p-3 text-white sm:gap-4 sm:p-5">
        <OfferPlayer player={offer.player} fallback={translate(language, 'ui.you')} accepted={offer.you_accepted} language={language} />
        <span className="shrink-0 rounded-xl border border-white/20 bg-white/10 px-2 py-3 text-base font-black uppercase tracking-wide" aria-hidden="true">{translate(language, 'ui.versus')}</span>
        <OfferPlayer player={offer.opponent} fallback={translate(language, 'ui.opponent')} accepted={offer.opponent_accepted} language={language} />
      </div>
      <table aria-label={translate(language, 'rankedOffer.potentialChanges')} className="w-full text-sm tabular-nums">
        <caption className="pb-2 text-left text-sm font-extrabold">{translate(language, 'battleUi.offerPreview')}</caption>
        <thead className="text-xs">
          <tr><th scope="col" className="sr-only">{translate(language, 'battlePage.battleResult')}</th><th scope="col">{translate(language, 'rank.rankPoints')}</th><th scope="col">{translate(language, 'ui.points')}</th></tr>
        </thead>
        <tbody>
          {outcomeRows.map(([outcome, label]) => (
            <tr key={outcome} className="border-t border-indigo-100 text-center dark:border-indigo-400/20">
              <th scope="row" className="py-2 text-left font-medium">{translate(language, label)}</th>
              <td>{formatRating(language, offer[outcome].rp, true)}</td>
              <td>{formatCoinAmount(language, offer[outcome].mc, offer[outcome].mc !== 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {offer.reduced && <p className="text-xs font-semibold text-indigo-700 dark:text-indigo-200">{translate(language, 'rankedOffer.reduced')}</p>}
      <p role="status" className="sr-only">{translate(language, offer.opponent_accepted ? 'rankedOffer.opponentAccepted' : 'rankedOffer.waitingForOpponent')}</p>
      {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{translate(language, 'rankedOffer.responseError')}</p>}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="battle-lobby-action px-3" onClick={() => onResponse(false)} disabled={responding || seconds === 0}>
          {translate(language, 'rankedOffer.decline')}
        </button>
        <button type="button" className="battle-lobby-action !bg-indigo-700 !text-white" onClick={() => onResponse(true)} disabled={responding || offer.you_accepted || seconds === 0}>
          {translate(language, offer.you_accepted ? 'rankedOffer.accepted' : 'rankedOffer.accept')}
        </button>
      </div>
    </section>
  );
}

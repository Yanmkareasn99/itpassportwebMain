import { useEffect, useState } from 'react';
import { UserRound } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { formatCoinAmount, languageLocales, translate, type Language } from '../i18n';
import { getRankedMatchOffer, respondToRankedOffer, type RankedMatchOffer, type RankedOfferPlayer } from '../lib/rankedOffers';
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

function OfferPlayer({ player, fallback, language }: { player: RankedOfferPlayer; fallback: string; language: Language }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-2 text-center">
      {player.avatar_url ? (
        <img src={player.avatar_url} alt="" className="h-12 w-12 rounded-full object-cover" />
      ) : (
        <span className="grid h-12 w-12 place-items-center rounded-full bg-indigo-100 text-indigo-700 dark:bg-indigo-900 dark:text-indigo-100">
          <UserRound aria-hidden="true" className="h-5 w-5" />
        </span>
      )}
      <p className="w-full break-words text-sm font-bold">{player.name ?? fallback}</p>
      <RankBadge rating={player.rating} placementMatchesCompleted={player.placements} />
      <span className="text-xs tabular-nums">{formatRating(language, player.rating)}</span>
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
  const [seconds, setSeconds] = useState(0);
  const expiresAt = offer.state === 'awaiting_acceptance' ? offer.expires_at : undefined;
  const serverTime = offer.server_time;

  useEffect(() => {
    if (!expiresAt) return;
    const localDeadline = performance.now() + Date.parse(expiresAt) - Date.parse(serverTime);
    const update = () => setSeconds(Math.max(0, Math.ceil((localDeadline - performance.now()) / 1000)));
    update();
    const timer = window.setInterval(update, 250);
    return () => window.clearInterval(timer);
  }, [expiresAt, serverTime]);

  const frame = 'space-y-4 rounded-3xl bg-white p-4 text-indigo-950 ring-1 ring-indigo-100 sm:p-5 dark:bg-[#0f1530] dark:text-white dark:ring-indigo-400/20';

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

  const button = 'rounded-full px-4 py-2.5 text-sm font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:opacity-50';

  return (
    <section aria-labelledby="ranked-offer-title" className={frame}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ranked-offer-title" className="font-bold">{translate(language, 'rankedOffer.title')}</h2>
        <span role="timer" className="text-sm font-semibold tabular-nums">{translate(language, 'rankedOffer.timeLeft', { count: seconds })}</span>
      </div>
      <div className="flex items-center gap-3">
        <OfferPlayer player={offer.player} fallback={translate(language, 'ui.you')} language={language} />
        <span className="text-xs font-bold uppercase" aria-hidden="true">{translate(language, 'ui.versus')}</span>
        <OfferPlayer player={offer.opponent} fallback={translate(language, 'ui.opponent')} language={language} />
      </div>
      <table aria-label={translate(language, 'rankedOffer.potentialChanges')} className="w-full text-sm tabular-nums">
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
      <p role="status" className="text-xs">{translate(language, offer.opponent_accepted ? 'rankedOffer.opponentAccepted' : 'rankedOffer.waitingForOpponent')}</p>
      {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{translate(language, 'rankedOffer.responseError')}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={`${button} bg-indigo-50 dark:bg-indigo-900`} onClick={() => onResponse(false)} disabled={responding || seconds === 0}>
          {translate(language, 'rankedOffer.decline')}
        </button>
        <button type="button" className={`${button} bg-indigo-600 text-white`} onClick={() => onResponse(true)} disabled={responding || offer.you_accepted || seconds === 0}>
          {translate(language, offer.you_accepted ? 'rankedOffer.accepted' : 'rankedOffer.accept')}
        </button>
      </div>
    </section>
  );
}

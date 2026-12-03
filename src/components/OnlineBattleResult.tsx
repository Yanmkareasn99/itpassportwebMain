import { ChevronDown, Clock3, ListChecks, Swords, Trophy, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { formatCoinAmount, languageLocales, translate } from '../i18n';
import { getOnlineBattleReview, type BattleReviewRound, type OnlineBattleRound } from '../lib/onlineBattle';
import { getRankTier } from '../lib/ranks';
import { BattleScorePlayer } from './BattleRound';
import { AnswerChoiceContent, QuestionImage } from './QuestionMedia';
import RankBadge from './RankBadge';

const card = 'rounded-[1.75rem] border border-indigo-100 bg-white p-4 text-indigo-950 sm:p-6 dark:border-indigo-400/20 dark:bg-[#121830] dark:text-white';

function BattleChanges({ label, before, after, delta, amount }: {
  label: string; before?: number | null; after?: number | null; delta: number | null;
  amount: (value: number, signed?: boolean) => string;
}) {
  const { language } = useLanguage();
  if (before == null && after == null && delta === null) return null;
  return (
    <section aria-label={label} className="rounded-2xl bg-indigo-50 p-3.5 dark:bg-white/5">
      <h3 className="font-extrabold">{label}</h3>
      <dl className="mt-2 grid grid-cols-2 gap-3 text-sm">
        <div><dt>{translate(language, 'battleUi.balanceBefore')}</dt><dd className="break-words font-bold tabular-nums">{before == null ? '—' : amount(before)}</dd></div>
        <div><dt>{translate(language, 'battleUi.balanceAfter')}</dt><dd className="break-words font-bold tabular-nums">{after == null ? '—' : amount(after)}</dd></div>
        {delta !== null && <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 border-t border-indigo-200/70 pt-2 dark:border-white/10">
          <dt>{translate(language, 'battleUi.netChange')}</dt><dd className="font-black tabular-nums">{amount(delta, true)}</dd>
        </div>}
      </dl>
    </section>
  );
}

function AnswerReview({ matchId }: { matchId: string }) {
  const { language } = useLanguage();
  const [rounds, setRounds] = useState<BattleReviewRound[] | 'failed' | null>(null);
  const [retry, setRetry] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let current = true;
    getOnlineBattleReview(matchId, language).then(result => {
      if (current) setRounds(result);
    }).catch(() => {
      if (current) setRounds('failed');
    });
    return () => { current = false; };
  }, [matchId, language, retry]);

  return (
    <section id="battle-answer-review" className={`${card} space-y-3`} aria-labelledby="battle-review-heading">
      <h2 ref={heading} tabIndex={-1} id="battle-review-heading" className="text-xl font-extrabold focus:outline-none">
        {translate(language, 'trainingBattle.review')}
      </h2>
      {!rounds && <p role="status">{translate(language, 'onlineBattle.loading')}</p>}
      {rounds === 'failed' && <div className="space-y-2">
        <p role="alert">{translate(language, 'battleUi.reviewError')}</p>
        <button type="button" className="battle-lobby-action px-3" onClick={() => { setRounds(null); setRetry(value => value + 1); }}>
          {translate(language, 'battleUi.retry')}
        </button>
      </div>}
      {Array.isArray(rounds) && rounds.length === 0 && <p>{translate(language, 'battleUi.noReview')}</p>}
      {Array.isArray(rounds) && rounds.map(round => {
        const selected = round.question.choices.find(choice => choice.id === round.player_choice_id);
        const status = !selected ? 'battleUi.unanswered' : selected.is_correct ? 'ui.correct' : 'battleUi.incorrect';
        return (
          <details key={round.round_number} className="rounded-2xl border border-indigo-100 bg-indigo-50/70 dark:border-indigo-400/20 dark:bg-white/5">
            <summary className="flex min-h-12 cursor-pointer flex-wrap items-center justify-between gap-2 rounded-2xl p-3 font-semibold focus-visible:outline-indigo-500 [&::-webkit-details-marker]:hidden">
              <span>{translate(language, 'ui.questionNumber', { count: round.round_number })}</span>
              <span className="flex items-center gap-2 text-sm">{translate(language, status)}<ChevronDown aria-hidden="true" className="h-4 w-4" /></span>
            </summary>
            <div className="space-y-3 border-t border-indigo-100 px-3 pb-4 pt-3 dark:border-indigo-400/20">
              <p className="whitespace-pre-line font-semibold">{round.question.question_text}</p>
              <QuestionImage question={round.question} />
              <ul className="space-y-2">
                {round.question.choices.map((choice, index) => (
                  <li key={choice.id} className="rounded-xl bg-white p-3 dark:bg-[#151c3b]">
                    <AnswerChoiceContent question={round.question} choice={choice} displayIndex={index} />
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs font-bold">
                      {choice.is_correct && <span className="text-emerald-800 dark:text-emerald-200">{translate(language, 'battleUi.correctAnswer')}</span>}
                      {round.player_choice_id === choice.id && <span>{translate(language, 'battleUi.yourAnswer')}</span>}
                      {round.opponent_choice_id === choice.id && <span>{translate(language, 'onlineBattle.opponentAnswer')}</span>}
                    </div>
                  </li>
                ))}
              </ul>
              {round.explanation && <p className="whitespace-pre-wrap text-sm leading-relaxed">{round.explanation}</p>}
            </div>
          </details>
        );
      })}
    </section>
  );
}

export default function OnlineBattleResult({ battle, onExit, onFindAnother, rematch }: {
  battle: OnlineBattleRound;
  onExit: () => void;
  onFindAnother?: () => void;
  rematch?: ReactNode;
}) {
  const { language } = useLanguage();
  const [review, setReview] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const locale = languageLocales[language];
  const title = battle.outcome === 'win' ? 'ui.victory' : battle.outcome === 'loss' ? 'ui.defeat'
    : battle.outcome === 'draw' ? 'ui.draw' : 'onlineBattle.closed';
  const summary = battle.summary;
  const ranked = battle.mode === 'ranked';
  const elapsed = summary?.duration_seconds;
  const number = (value: number, signed = false) => value.toLocaleString(locale, { signDisplay: signed ? 'exceptZero' : 'auto' });
  const rating = (value: number, signed?: boolean) => translate(language, 'rank.amount', { count: number(value, signed) });
  const before = summary?.rp_before != null && summary.placements_before != null ? getRankTier(summary.rp_before, summary.placements_before) : null;
  const after = summary?.rp_after != null && summary.placements_after != null ? getRankTier(summary.rp_after, summary.placements_after) : null;
  const rankChanged = ranked && before && after && before !== after;
  const promoted = before === 'unranked' || (battle.net_rp ?? 0) > 0;
  const player = summary?.rp_after != null && summary.placements_after != null
    ? { ...battle.player, rating: summary.rp_after, placements: summary.placements_after } : battle.player;

  useEffect(() => { heading.current?.focus(); }, []);

  return (
    <div className="space-y-4">
      <section className={`${card} space-y-4`} aria-labelledby="online-battle-result">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl ${battle.outcome === 'win'
              ? 'bg-amber-100 text-amber-900 dark:bg-amber-300/15 dark:text-amber-200' : 'bg-indigo-100 text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-200'}`}>
              {battle.outcome === 'win' ? <Trophy aria-hidden="true" className="h-6 w-6" /> : <Swords aria-hidden="true" className="h-6 w-6" />}
            </span>
            <div>
              <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">{translate(language, ranked ? 'battleUi.rankedMatch' : 'battleUi.private')}</p>
              <h2 ref={heading} tabIndex={-1} id="online-battle-result" className="text-3xl font-black focus:outline-none sm:text-4xl">{translate(language, title)}</h2>
            </div>
          </div>
          {elapsed != null && <p className="inline-flex items-center gap-1.5 text-sm font-semibold tabular-nums">
            <Clock3 aria-hidden="true" className="h-4 w-4" />{translate(language, 'battleUi.duration')}{' '}
            {number(Math.floor(elapsed / 60))}:{(elapsed % 60).toLocaleString(locale, { minimumIntegerDigits: 2, useGrouping: false })}
          </p>}
        </div>
        {battle.termination_reason && <p className="rounded-xl bg-indigo-50 p-3 text-sm dark:bg-white/5">{translate(language, `battleRecovery.${battle.termination_reason}`)}</p>}
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-2xl bg-[#151c3b] p-3 text-white sm:gap-4 sm:p-5">
          <BattleScorePlayer name={battle.player_name ?? translate(language, 'ui.you')} score={battle.player_score} participant={player} side="player" />
          <span className="max-w-[5rem] text-center text-xs font-semibold text-indigo-100">{translate(language, 'battleUi.finalScore')}</span>
          <BattleScorePlayer name={battle.opponent_name ?? translate(language, 'ui.opponent')} score={battle.opponent_score} participant={battle.opponent} side="opponent" />
        </div>
        {ranked && <div className="grid gap-3 sm:grid-cols-2">
          <BattleChanges label={translate(language, 'rank.rankPoints')} before={summary?.rp_before} after={summary?.rp_after} delta={battle.net_rp} amount={rating} />
          <BattleChanges label={translate(language, 'ui.points')} before={summary?.mc_before} after={summary?.mc_after} delta={battle.net_mc}
            amount={(value, signed) => formatCoinAmount(language, value, signed && value !== 0)} />
        </div>}
        {rankChanged && !dismissed && summary?.rp_after != null && summary.placements_after != null && (
          <div role="status" className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3.5 ${promoted
            ? 'border-amber-300 bg-amber-50 motion-safe:animate-[battle-promotion_450ms_ease-out] dark:border-amber-400/40 dark:bg-amber-300/10'
            : 'border-indigo-200 bg-indigo-50 dark:border-indigo-400/25 dark:bg-white/5'}`}>
            <div className="space-y-1">
              <h3 className="font-extrabold">{translate(language, promoted ? 'battleUi.promotion' : 'battleUi.demotion')}</h3>
              <div className="flex flex-wrap items-center gap-2 font-bold">
                <RankBadge rating={summary.rp_after} placementMatchesCompleted={summary.placements_after} />{rating(summary.rp_after)}
              </div>
            </div>
            <button type="button" aria-label={translate(language, 'battleUi.dismissRankChange')} className="battle-lobby-action h-11 w-11"
              onClick={() => { setDismissed(true); heading.current?.focus(); }}><X aria-hidden="true" className="h-5 w-5" /></button>
          </div>
        )}
        {summary && <dl className="grid grid-cols-3 gap-2 rounded-2xl border border-indigo-100 p-3 text-center dark:border-indigo-400/20">
          {([['ui.correct', summary.correct], ['battleUi.incorrect', summary.incorrect], ['battleUi.unanswered', summary.unanswered]] as const).map(([label, count]) => (
            <div key={label}><dt className="break-words text-xs font-semibold">{translate(language, label)}</dt><dd className="text-xl font-extrabold tabular-nums">{number(count)}</dd></div>
          ))}
        </dl>}
        {rematch}
        <div className="flex flex-wrap gap-2.5">
          {onFindAnother && <button type="button" className="battle-lobby-action w-full !bg-indigo-700 !text-white sm:w-auto" onClick={onFindAnother}>
            <Swords aria-hidden="true" className="h-4 w-4" />{translate(language, 'battleUi.findAnother')}
          </button>}
          <button type="button" aria-expanded={review} aria-controls="battle-answer-review" className="battle-lobby-action flex-1 sm:flex-none"
            onClick={() => setReview(value => !value)}>
            <ListChecks aria-hidden="true" className="h-4 w-4" />{translate(language, 'trainingBattle.review')}
          </button>
          <button type="button" className="battle-lobby-action flex-1 sm:flex-none" onClick={onExit}>{translate(language, 'battleUi.returnLobby')}</button>
        </div>
      </section>
      {review && <AnswerReview matchId={battle.match_id} key={language} />}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { formatCoinAmount, languageLocales, translate } from '../i18n';
import { isOnlineBattleInProgress, type OnlineBattleRound } from '../lib/onlineBattle';
import { invalidatePracticeQuestionCache } from '../lib/practice';
import { notifyPracticeProgressChanged } from '../lib/practiceProgressEvents';
import { useOnlineBattle } from '../lib/useOnlineBattle';
import { BattleRoundQuestion, BattleScoreboard } from './BattleRound';
import { AnswerChoiceContent } from './QuestionMedia';

const panel = 'rounded-3xl bg-white p-5 text-indigo-950 ring-1 ring-indigo-100 dark:bg-[#0f1530] dark:text-white dark:ring-indigo-400/20';
const action = 'rounded-full bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white focus-visible:outline-indigo-500';

function OnlineBattleResult({ battle, onExit }: { battle: OnlineBattleRound; onExit: () => void }) {
  const { language } = useLanguage();
  const title = battle.outcome === 'win' ? 'ui.victory' : battle.outcome === 'loss' ? 'ui.defeat'
    : battle.outcome === 'draw' ? 'ui.draw' : 'onlineBattle.closed';
  return (
    <section className={`${panel} space-y-4 text-center`} aria-labelledby="online-battle-result">
      <h2 id="online-battle-result" className="text-3xl font-extrabold">{translate(language, title)}</h2>
      {battle.termination_reason && <p className="text-sm">{translate(language, `battleRecovery.${battle.termination_reason}`)}</p>}
      <div className="grid grid-cols-2 gap-3 rounded-2xl bg-indigo-50 p-3 dark:bg-white/5">
        <div><p>{battle.player_name ?? translate(language, 'ui.you')}</p><p className="text-2xl font-bold tabular-nums">{battle.player_score}</p></div>
        <div><p>{battle.opponent_name ?? translate(language, 'ui.opponent')}</p><p className="text-2xl font-bold tabular-nums">{battle.opponent_score}</p></div>
      </div>
      {battle.mode === 'ranked' && (battle.net_mc !== null || battle.net_rp !== null) && (
        <div className="flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm font-semibold">
          {battle.net_rp !== null && <p>{translate(language, 'rank.amount', {
            count: battle.net_rp.toLocaleString(languageLocales[language], { signDisplay: 'exceptZero' }),
          })}</p>}
          {battle.net_mc !== null && <p>{formatCoinAmount(language, battle.net_mc, battle.net_mc !== 0)}</p>}
        </div>
      )}
      <button type="button" className={action} onClick={onExit}>{translate(language, 'ui.backLobby')}</button>
    </section>
  );
}

function OnlineBattleExitControls({ countdown, ranked, busy, onConfirm }: {
  countdown: boolean;
  ranked: boolean;
  busy: boolean;
  onConfirm: (allowForfeit: boolean) => void;
}) {
  const { language } = useLanguage();
  const [confirmation, setConfirmation] = useState<'cancel' | 'surrender' | null>(null);
  return (
    <div className="space-y-3">
      <button type="button" disabled={busy} onClick={() => setConfirmation(countdown ? 'cancel' : 'surrender')}
        className="rounded-full px-4 py-2 text-sm font-semibold text-rose-700 ring-1 ring-rose-200 focus-visible:outline-rose-500 disabled:opacity-50 dark:text-rose-300 dark:ring-rose-800">
        {translate(language, countdown ? 'battleRecovery.cancel' : 'battleRecovery.surrenderAction')}
      </button>
      {confirmation && (
        <div role="alertdialog" aria-labelledby="battle-exit-confirmation" className={`${panel} space-y-3`}>
          <p id="battle-exit-confirmation" className="font-semibold">
            {translate(language, confirmation === 'cancel' ? 'battleRecovery.confirmCancel'
              : ranked ? 'battleRecovery.confirmSurrender' : 'battleRecovery.confirmPrivateSurrender')}
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <button type="button" className={action} onClick={() => setConfirmation(null)}>{translate(language, 'ui.goBack')}</button>
            <button type="button" className="rounded-full bg-rose-700 px-4 py-2 text-sm font-semibold text-white focus-visible:outline-rose-500"
              onClick={() => {
                onConfirm(confirmation === 'surrender');
                setConfirmation(null);
              }}>
              {translate(language, confirmation === 'cancel' ? 'battleRecovery.cancel' : 'battleRecovery.surrenderAction')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function OnlineBattleArena({ matchId, onExit }: { matchId: string; onExit: () => void }) {
  const { language } = useLanguage();
  const { view, syncFailed, submitting, actionError, answer, surrender, refresh } = useOnlineBattle(matchId, language);
  const battle = view?.battle;
  const phaseEndsAt = battle?.phase_ends_at;
  const [now, setNow] = useState(() => performance.now());

  useEffect(() => {
    if (!phaseEndsAt) return;
    const tick = () => setNow(performance.now());
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [phaseEndsAt]);

  const currentTime = view ? Date.parse(view.battle.server_time) + Math.max(0, now - view.localTime) : 0;
  const seconds = phaseEndsAt ? Math.max(0, Math.ceil((Date.parse(phaseEndsAt) - currentTime) / 1000)) : 0;
  useEffect(() => {
    if (phaseEndsAt && seconds === 0) refresh();
  }, [phaseEndsAt, refresh, seconds]);

  const settledRanked = battle?.mode === 'ranked' && !isOnlineBattleInProgress(battle.state);
  useEffect(() => {
    if (!settledRanked) return;
    invalidatePracticeQuestionCache();
    notifyPracticeProgressChanged();
  }, [settledRanked]);

  const connectionError = syncFailed && <p role="alert" className="text-sm font-semibold text-rose-700 dark:text-rose-300">{translate(language, 'onlineBattle.syncFailed')}</p>;
  if (!battle) {
    return (
      <section className={`${panel} space-y-4 text-center`}>
        <p role="status">{translate(language, 'onlineBattle.loading')}</p>
        {connectionError}
      </section>
    );
  }
  if (!isOnlineBattleInProgress(battle.state)) return <OnlineBattleResult battle={battle} onExit={onExit} />;
  const reconnectExpired = !!battle.you_reconnect_by && Date.parse(battle.you_reconnect_by) <= currentTime;
  const opponentSeconds = battle.opponent_reconnect_by ? Math.max(0, Math.ceil((Date.parse(battle.opponent_reconnect_by) - currentTime) / 1000)) : null;
  const presence = (reconnectExpired || opponentSeconds !== null) && (
    <p role="status" className="rounded-2xl bg-amber-50 p-3 text-sm font-medium text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">
      {reconnectExpired ? translate(language, 'battleRecovery.yourReconnectExpired')
        : opponentSeconds === 0 ? translate(language, 'battleRecovery.opponentReconnectExpired')
        : translate(language, 'battleRecovery.opponentDisconnected', { count: opponentSeconds ?? 0 })}
    </p>
  );
  const actionMessage = actionError && <p role="alert" className="text-sm font-semibold text-rose-700 dark:text-rose-300">{translate(language, `onlineBattle.${actionError}`)}</p>;
  const controls = <OnlineBattleExitControls countdown={battle.state === 'countdown'} ranked={battle.mode === 'ranked'} busy={submitting || syncFailed}
    onConfirm={allowForfeit => void surrender(allowForfeit)} />;
  if (battle.state === 'countdown' || !battle.question) {
    return (
      <section className={`${panel} space-y-4 text-center`}>
        <p className="text-sm font-semibold">{translate(language, 'onlineBattle.countdown')}</p>
        <p role="timer" className="text-6xl font-black tabular-nums text-indigo-600 dark:text-indigo-300">
          {seconds || translate(language, 'onlineBattle.start')}
        </p>
        {connectionError}
        {presence}
        {actionMessage}
        {controls}
      </section>
    );
  }

  const result = battle.round_result;
  const choices = battle.question.choices.map(choice => ({ ...choice, is_correct: result?.correct_choice_ids.includes(choice.id) ?? false }));
  const opponentIndex = choices.findIndex(choice => choice.id === result?.opponent_choice_id);
  const showStart = battle.round_number === 1 && battle.state === 'active' && battle.starts_at &&
    currentTime - Date.parse(battle.starts_at) < 1000;
  return (
    <div className="space-y-4">
      <BattleScoreboard playerName={battle.player_name ?? translate(language, 'ui.you')}
        opponentName={battle.opponent_name ?? translate(language, 'ui.opponent')}
        playerScore={battle.player_score} opponentScore={battle.opponent_score}
        secondsLeft={result ? 0 : seconds} roundSeconds={battle.round_seconds}
        questionNumber={battle.round_number} questionCount={battle.question_count} />
      {connectionError}
      {presence}
      {actionMessage}
      {!result && (
        <p role="status" className="text-center text-sm font-semibold text-slate-600 dark:text-slate-300">
          {translate(language, showStart ? 'onlineBattle.start' : battle.opponent_submitted ? 'onlineBattle.opponentAnswered'
            : battle.your_choice_id ? 'onlineBattle.answerLocked' : 'onlineBattle.chooseAnswer')}
        </p>
      )}
      <BattleRoundQuestion question={battle.question} choices={choices} questionNumber={battle.round_number} revealed={Boolean(result)}
        selectedChoiceId={battle.your_choice_id} locked={syncFailed || reconnectExpired || submitting || Boolean(battle.your_choice_id) || seconds === 0 || Boolean(result)}
        feedback={result && !battle.your_choice_id ? translate(language, 'trainingBattle.unanswered') : undefined}
        onAnswer={choiceId => void answer(choiceId)} />
      {result && (
        <section aria-label={translate(language, 'onlineBattle.roundFeedback')} className={`${panel} space-y-2 text-sm`}>
          <p className="font-semibold">{translate(language, 'onlineBattle.opponentAnswer')}</p>
          {opponentIndex >= 0
            ? <AnswerChoiceContent question={battle.question} choice={choices[opponentIndex]} displayIndex={opponentIndex} />
            : <p>{translate(language, 'trainingBattle.unanswered')}</p>}
          {result.explanation && <p className="whitespace-pre-wrap leading-relaxed">{result.explanation}</p>}
        </section>
      )}
      {controls}
    </div>
  );
}

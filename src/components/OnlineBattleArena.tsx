import { Check, Hourglass } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { translate } from '../i18n';
import { isOnlineBattleInProgress } from '../lib/onlineBattle';
import { invalidatePracticeQuestionCache } from '../lib/practice';
import { notifyPracticeProgressChanged } from '../lib/practiceProgressEvents';
import type { BattleSound } from '../lib/useBattleSound';
import { useOnlineBattle } from '../lib/useOnlineBattle';
import { BattleRoundQuestion, BattleScoreboard } from './BattleRound';
import OnlineBattleResult from './OnlineBattleResult';
import { AnswerChoiceContent } from './QuestionMedia';

const panel = 'rounded-3xl bg-white p-5 text-indigo-950 ring-1 ring-indigo-100 dark:bg-[#0f1530] dark:text-white dark:ring-indigo-400/20';
const action = 'rounded-full bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white focus-visible:outline-indigo-500';

function OnlineBattleExitControls({ countdown, ranked, busy, onConfirm }: {
  countdown: boolean;
  ranked: boolean;
  busy: boolean;
  onConfirm: (allowForfeit: boolean) => void;
}) {
  const { language } = useLanguage();
  const [confirmation, setConfirmation] = useState<'cancel' | 'surrender' | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const goBack = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirmation) goBack.current?.focus(); }, [confirmation]);

  function close() {
    setConfirmation(null);
    trigger.current?.focus();
  }

  return (
    <div className="space-y-3">
      <button ref={trigger} type="button" disabled={busy} aria-haspopup="dialog" aria-expanded={confirmation !== null}
        onClick={() => setConfirmation(countdown ? 'cancel' : 'surrender')}
        className="rounded-full px-4 py-2 text-sm font-semibold text-rose-700 ring-1 ring-rose-200 focus-visible:outline-rose-500 disabled:opacity-50 dark:text-rose-300 dark:ring-rose-800">
        {translate(language, countdown ? 'battleRecovery.cancel' : 'battleRecovery.surrenderAction')}
      </button>
      {confirmation && (
        <div role="alertdialog" aria-labelledby="battle-exit-confirmation" className={`${panel} space-y-3`}
          onKeyDown={event => { if (event.key === 'Escape') close(); }}>
          <p id="battle-exit-confirmation" className="font-semibold">
            {translate(language, confirmation === 'cancel' ? 'battleRecovery.confirmCancel'
              : ranked ? 'battleRecovery.confirmSurrender' : 'battleRecovery.confirmPrivateSurrender')}
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <button ref={goBack} type="button" className={action} onClick={close}>{translate(language, 'ui.goBack')}</button>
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

export default function OnlineBattleArena({ matchId, onExit, onFindAnother, rematch, soundControl, playSound }: {
  matchId: string;
  onExit: () => void;
  onFindAnother: () => void;
  rematch: ReactNode;
  soundControl: ReactNode;
  playSound: (cue: BattleSound) => void;
}) {
  const { language } = useLanguage();
  const { view, syncFailed, submitting, actionError, answer, surrender, refresh } = useOnlineBattle(matchId, language);
  const battle = view?.battle;
  const phaseEndsAt = battle?.phase_ends_at;
  const [now, setNow] = useState(() => performance.now());
  const lastPhase = useRef<string>();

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

  useEffect(() => {
    if (!battle) return;
    const current = `${battle.state}:${battle.round_number}`;
    if (lastPhase.current === current) return;
    const previous = lastPhase.current;
    lastPhase.current = current;
    if (!previous) return;
    if (battle.round_result) {
      playSound(battle.your_choice_id && battle.round_result.correct_choice_ids.includes(battle.your_choice_id) ? 'correct' : 'incorrect');
    } else if (battle.state === 'active') {
      playSound('start');
    } else if (!isOnlineBattleInProgress(battle.state)) {
      playSound(battle.outcome === 'win' ? 'victory' : 'result');
    }
  }, [battle, playSound]);

  const connectionError = syncFailed && <p role="alert" className="text-sm font-semibold text-rose-700 dark:text-rose-300">{translate(language, 'onlineBattle.syncFailed')}</p>;
  if (!battle) {
    return (
      <section className={`${panel} space-y-4 text-center`}>
        <p role="status">{translate(language, 'onlineBattle.loading')}</p>
        {connectionError}
      </section>
    );
  }
  if (!isOnlineBattleInProgress(battle.state)) return (
    <>
      <div className="flex justify-end">{soundControl}</div>
      <OnlineBattleResult battle={battle} onExit={onExit} onFindAnother={onFindAnother}
        rematch={battle.mode === 'private' && battle.state === 'completed' ? rematch : undefined} />
    </>
  );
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
  const controls = <div className="flex flex-wrap items-start justify-between gap-2">
    <OnlineBattleExitControls countdown={battle.state === 'countdown'} ranked={battle.mode === 'ranked'} busy={submitting || syncFailed}
      onConfirm={allowForfeit => void surrender(allowForfeit)} />
    {soundControl}
  </div>;
  const scoreboard = <BattleScoreboard playerName={battle.player_name ?? translate(language, 'ui.you')}
    opponentName={battle.opponent_name ?? translate(language, 'ui.opponent')} player={battle.player} opponent={battle.opponent}
    playerScore={battle.player_score} opponentScore={battle.opponent_score}
    secondsLeft={battle.round_result ? 0 : seconds} roundSeconds={battle.round_seconds}
    questionNumber={battle.round_number} questionCount={battle.question_count} countdown={battle.state === 'countdown'} />;
  if (battle.state === 'countdown' || !battle.question) {
    return (
      <section className="space-y-4">
        {scoreboard}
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
      {scoreboard}
      {connectionError}
      {presence}
      {actionMessage}
      {!result && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-indigo-50 px-3 py-2 text-sm font-semibold text-indigo-950 dark:bg-indigo-400/10 dark:text-indigo-100">
        <p role="status">{translate(language, showStart ? 'onlineBattle.start' : battle.your_choice_id ? 'onlineBattle.answerLocked' : 'onlineBattle.chooseAnswer')}</p>
        {opponentSeconds === null && <p role="status" className="flex items-center gap-1.5">
          {battle.opponent_submitted ? <Check aria-hidden="true" className="h-4 w-4" /> : <Hourglass aria-hidden="true" className="h-4 w-4" />}
          {translate(language, battle.opponent_submitted ? 'onlineBattle.opponentAnswered' : 'battleUi.answerPending')}
        </p>}
      </div>}
      <BattleRoundQuestion question={battle.question} choices={choices} questionNumber={battle.round_number} revealed={Boolean(result)}
        focusQuestion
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

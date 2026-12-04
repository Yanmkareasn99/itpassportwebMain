import { CheckCircle, XCircle } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { translate } from '../i18n';
import type { BattleParticipant } from '../lib/onlineBattle';
import type { ChoiceMediaData, QuestionMediaData } from '../lib/questionImages';
import BattleAvatar from './BattleAvatar';
import { AnswerChoiceContent, QuestionImage } from './QuestionMedia';
import RankBadge from './RankBadge';

const panel = 'rounded-3xl bg-white ring-1 ring-indigo-100 shadow-[0_2px_14px_rgba(99,102,241,0.08)] dark:bg-[#0f1530] dark:ring-indigo-400/15 dark:shadow-none';

export function BattleScoreboard({
  playerName, opponentName, playerScore, opponentScore, secondsLeft, roundSeconds, questionNumber, questionCount,
  player, opponent, computer = false, countdown = false,
}: {
  playerName: string;
  opponentName: string;
  playerScore: number;
  opponentScore: number;
  secondsLeft: number;
  roundSeconds: number;
  questionNumber: number;
  questionCount: number;
  player?: Partial<BattleParticipant> | null;
  opponent?: Partial<BattleParticipant> | null;
  computer?: boolean;
  countdown?: boolean;
}) {
  const { language } = useLanguage();
  const urgent = secondsLeft <= 10;
  const timePct = Math.max(0, Math.min(100, (secondsLeft / roundSeconds) * 100));

  return (
    <div className="overflow-hidden rounded-[1.75rem] border border-indigo-300/20 bg-[#151c3b] text-white shadow-md">
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2 px-3 py-4 sm:items-center sm:gap-4 sm:px-6">
        <BattleScorePlayer name={playerName} score={playerScore} participant={player} side="player" />
        <div className="flex flex-col items-center gap-2 pt-1 text-center sm:pt-0">
          <span role="timer" aria-label={translate(language, 'battleUi.secondsRemaining', { count: secondsLeft })}
            className={`grid h-11 min-w-11 place-items-center rounded-xl px-2 text-xl font-black tabular-nums ring-1 sm:h-14 sm:min-w-14 sm:text-2xl ${urgent && !countdown ? 'bg-rose-300/15 text-rose-100 ring-rose-200/40' : 'bg-indigo-400/15 ring-indigo-200/30'}`}>
            {countdown && secondsLeft === 0 ? translate(language, 'onlineBattle.start') : secondsLeft}
          </span>
          <p className="max-w-28 text-xs font-semibold text-indigo-100">
            {translate(language, countdown ? 'onlineBattle.countdown' : 'battleUi.round', { current: questionNumber, total: questionCount })}
          </p>
        </div>
        <BattleScorePlayer name={opponentName} score={opponentScore} participant={opponent} side="opponent" computer={computer} />
      </div>
      <div aria-hidden="true" className="flex gap-1 px-4 pb-3 sm:px-6">
        {Array.from({ length: questionCount }, (_, index) => (
          <span key={index} className={`h-1 flex-1 rounded-full ${index + 1 < questionNumber ? 'bg-indigo-300/70'
            : index + 1 === questionNumber ? 'bg-cyan-300' : 'bg-white/10'}`} />
        ))}
      </div>
      <div className="h-1.5 bg-white/10" role="progressbar" aria-label={translate(language, 'battleUi.questionTimer')}
        aria-valuemin={0} aria-valuemax={roundSeconds} aria-valuenow={Math.min(secondsLeft, roundSeconds)}>
        <div
          className={`h-full motion-safe:transition-[width] motion-safe:duration-1000 motion-safe:ease-linear ${urgent && !countdown ? 'bg-rose-400' : 'bg-gradient-to-r from-indigo-400 to-cyan-300'}`}
          style={{ width: `${timePct}%` }}
        />
      </div>
    </div>
  );
}

export function BattleScorePlayer({ name, score, participant, side, computer }: {
  name: string;
  score: number;
  participant?: Partial<BattleParticipant> | null;
  side: 'player' | 'opponent';
  computer?: boolean;
}) {
  const rival = side === 'opponent';
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 sm:items-center sm:gap-3 ${rival ? 'items-end text-end sm:flex-row-reverse' : 'items-start text-start sm:flex-row'}`}>
      <BattleAvatar url={participant?.avatar_url} computer={computer} className="h-10 w-10 sm:h-14 sm:w-14" />
      <div className="min-w-0">
        <p className="break-words text-sm font-bold [overflow-wrap:anywhere] sm:text-base">{name}</p>
        <p className={`text-3xl font-black leading-none tabular-nums sm:text-4xl ${rival ? 'text-violet-200' : 'text-cyan-200'}`}>{score}</p>
        {participant?.rating != null && participant.placements != null && (
          <div className="mt-1.5"><RankBadge rating={participant.rating} placementMatchesCompleted={participant.placements} /></div>
        )}
      </div>
    </div>
  );
}

export function BattleRoundQuestion({ question, choices, questionNumber, selectedChoiceId, locked, revealed, feedback, focusQuestion = false, onAnswer }: {
  question: QuestionMediaData | undefined;
  choices: (ChoiceMediaData & { id: string; is_correct: boolean })[];
  questionNumber: number;
  selectedChoiceId: string | null;
  locked: boolean;
  revealed: boolean;
  feedback?: string;
  focusQuestion?: boolean;
  onAnswer: (choiceId: string) => void;
}) {
  const { language } = useLanguage();
  const prompt = useRef<HTMLParagraphElement>(null);
  const answerGrid = useRef<HTMLDivElement>(null);
  const correct = choices.find(choice => choice.id === selectedChoiceId)?.is_correct ?? false;
  useEffect(() => {
    const focused = document.activeElement;
    if (focusQuestion && (focused === document.body || answerGrid.current?.contains(focused))) {
      prompt.current?.focus({ preventScroll: true });
    }
  }, [focusQuestion, questionNumber]);

  return (
    <>
      <div className={`${panel} p-4 sm:p-7`}>
        <p className="mb-3 inline-block rounded-full bg-indigo-100 px-3 py-1 text-xs font-bold text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200">
          {translate(language, 'ui.questionNumber', { count: questionNumber })}
        </p>
        <p ref={prompt} tabIndex={focusQuestion ? -1 : undefined}
          className="whitespace-pre-line text-lg font-medium leading-relaxed text-indigo-950 focus:outline-none dark:text-white">{question?.question_text}</p>
        <QuestionImage question={question} />
      </div>
      <div ref={answerGrid} className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3">
        {choices.map((choice, index) => {
          const selected = choice.id === selectedChoiceId;
          let style = 'bg-white ring-1 ring-indigo-200 hover:ring-violet-400 hover:bg-violet-50/50 dark:bg-[#0f1530] dark:ring-indigo-400/20 dark:hover:bg-indigo-500/10 dark:hover:ring-violet-400';
          let badge = 'bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-300';
          if (revealed) {
            if (choice.is_correct) {
              style = 'bg-emerald-50 ring-2 ring-emerald-500 dark:bg-emerald-500/15';
              badge = 'bg-emerald-500 text-white';
            } else if (selected) {
              style = 'bg-rose-50 ring-2 ring-rose-400 dark:bg-rose-500/15';
              badge = 'bg-rose-500 text-white';
            } else {
              style = 'bg-[#f8f7ff] ring-1 ring-indigo-50 opacity-50 dark:bg-white/5 dark:ring-white/5';
            }
          } else if (selected) {
            style = 'bg-violet-50 ring-2 ring-violet-500 dark:bg-violet-500/15';
            badge = 'bg-violet-500 text-white';
          }
          return (
            <button type="button" key={choice.id} onClick={() => onAnswer(choice.id)}
              disabled={locked} aria-pressed={selected}
              className={`[-webkit-tap-highlight-color:transparent] flex items-start gap-3 rounded-2xl p-3 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:cursor-default sm:p-4 ${style}`}>
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-sm font-extrabold ${badge}`}>
                {String.fromCharCode(65 + index)}
              </span>
              <span className="min-w-0 flex-1 pt-0.5 text-slate-800 dark:text-slate-100">
                <AnswerChoiceContent question={question} choice={choice} displayIndex={index} />
              </span>
              {revealed && choice.is_correct && <><span className="sr-only">{translate(language, 'battleUi.correctAnswer')}</span><CheckCircle aria-hidden="true" className="h-5 w-5 shrink-0 text-emerald-500" /></>}
              {revealed && !choice.is_correct && selected && <><span className="sr-only">{translate(language, 'battleUi.incorrect')}</span><XCircle aria-hidden="true" className="h-5 w-5 shrink-0 text-rose-500" /></>}
            </button>
          );
        })}
      </div>
      {revealed && (
        <div role="status" className={`rounded-2xl px-4 py-3 text-center text-sm font-bold ring-1 ${correct
          ? 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20'
          : 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20'}`}>
          {feedback ?? (correct ? translate(language, 'ui.correct') : translate(language, 'ui.incorrect', {
            answer: choices.find(choice => choice.is_correct)?.choice_text ?? '',
          }))}
        </div>
      )}
    </>
  );
}

import { CheckCircle, XCircle } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { translate } from '../i18n';
import type { ChoiceMediaData, QuestionMediaData } from '../lib/questionImages';
import { AnswerChoiceContent, QuestionImage } from './QuestionMedia';

const panel = 'rounded-3xl bg-white ring-1 ring-indigo-100 shadow-[0_2px_14px_rgba(99,102,241,0.08)] dark:bg-[#0f1530] dark:ring-indigo-400/15 dark:shadow-none';
const muted = 'text-slate-500 dark:text-slate-400';

export function BattleScoreboard({
  playerName, opponentName, playerScore, opponentScore, secondsLeft, roundSeconds, questionNumber, questionCount,
}: {
  playerName: string;
  opponentName: string;
  playerScore: number;
  opponentScore: number;
  secondsLeft: number;
  roundSeconds: number;
  questionNumber: number;
  questionCount: number;
}) {
  const urgent = secondsLeft <= 10;
  const timePct = Math.max(0, Math.min(100, (secondsLeft / roundSeconds) * 100));

  return (
    <div className={`${panel} overflow-hidden`}>
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 px-5 py-5 sm:px-8">
        <div className="min-w-0">
          <p className={`truncate text-sm font-semibold ${muted}`}>{playerName}</p>
          <p className="text-5xl font-black tabular-nums text-indigo-600 dark:text-indigo-300">{playerScore}</p>
        </div>
        <div className="flex flex-col items-center">
          <span className={`flex h-14 w-14 items-center justify-center rounded-full text-2xl font-black tabular-nums text-white ring-4 transition-colors ${urgent ? 'bg-rose-500 ring-rose-500/25' : 'bg-gradient-to-br from-violet-500 to-indigo-600 ring-violet-500/25'}`}>
            {secondsLeft}
          </span>
          <p className={`mt-2 text-xs font-semibold tabular-nums ${muted}`}>{questionNumber} / {questionCount}</p>
        </div>
        <div className="min-w-0 text-right">
          <p className={`truncate text-sm font-semibold ${muted}`}>{opponentName}</p>
          <p className="text-5xl font-black tabular-nums text-sky-500 dark:text-sky-300">{opponentScore}</p>
        </div>
      </div>
      <div className="h-1.5 bg-indigo-100 dark:bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={roundSeconds} aria-valuenow={secondsLeft}>
        <div
          className={`h-full transition-[width] duration-1000 ease-linear ${urgent ? 'bg-rose-500' : 'bg-gradient-to-r from-violet-500 to-sky-400'}`}
          style={{ width: `${timePct}%` }}
        />
      </div>
    </div>
  );
}

export function BattleRoundQuestion({ question, choices, questionNumber, selectedChoiceId, locked, revealed, feedback, onAnswer }: {
  question: QuestionMediaData | undefined;
  choices: (ChoiceMediaData & { id: string; is_correct: boolean })[];
  questionNumber: number;
  selectedChoiceId: string | null;
  locked: boolean;
  revealed: boolean;
  feedback?: string;
  onAnswer: (choiceId: string) => void;
}) {
  const { language } = useLanguage();
  const correct = choices.find(choice => choice.id === selectedChoiceId)?.is_correct ?? false;

  return (
    <>
      <div className={`${panel} p-6 sm:p-8`}>
        <p className="mb-4 inline-block rounded-full bg-indigo-100 px-3 py-1 text-xs font-bold text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200">
          {translate(language, 'ui.questionNumber', { count: questionNumber })}
        </p>
        <p className="whitespace-pre-line text-lg font-medium leading-relaxed text-indigo-950 dark:text-white">{question?.question_text}</p>
        <QuestionImage question={question} />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
              className={`[-webkit-tap-highlight-color:transparent] flex items-start gap-3 rounded-2xl p-4 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:cursor-default ${style}`}>
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-sm font-extrabold ${badge}`}>
                {String.fromCharCode(65 + index)}
              </span>
              <span className="min-w-0 flex-1 pt-0.5 text-slate-800 dark:text-slate-100">
                <AnswerChoiceContent question={question} choice={choice} displayIndex={index} />
              </span>
              {revealed && choice.is_correct && <CheckCircle aria-hidden="true" className="h-5 w-5 shrink-0 text-emerald-500" />}
              {revealed && !choice.is_correct && selected && <XCircle aria-hidden="true" className="h-5 w-5 shrink-0 text-rose-500" />}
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

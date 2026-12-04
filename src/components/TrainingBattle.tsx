import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, RotateCcw } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { translate } from '../i18n';
import { getLocalizedExplanation } from '../lib/localizedQuestion';
import { planComputerAnswer, type TrainingDifficulty } from '../lib/trainingBattle';
import type { BattleSound } from '../lib/useBattleSound';
import type { AnswerChoice, Question } from '../types';
import { BattleRoundQuestion, BattleScoreboard } from './BattleRound';
import BattleAvatar from './BattleAvatar';
import { AnswerChoiceContent, QuestionImage } from './QuestionMedia';

interface TrainingMatchProps {
  questions: Question[];
  difficulty: TrainingDifficulty;
  seconds: number;
  playerName: string;
  playerAvatar?: string | null;
  playSound: (cue: BattleSound) => void;
  loading: boolean;
  onLeave: () => void;
  onReplay: () => void;
}

interface RoundResult {
  playerChoice: AnswerChoice | null;
  computerChoice: AnswerChoice | null;
}

const frame = 'rounded-3xl bg-white p-5 text-indigo-950 ring-1 ring-indigo-100 dark:bg-[#0f1530] dark:text-white dark:ring-indigo-400/20';
const secondary = 'inline-flex items-center justify-center gap-2 rounded-full bg-indigo-50 px-4 py-2.5 text-sm font-semibold text-indigo-700 focus-visible:outline-indigo-500 dark:bg-white/10 dark:text-indigo-100';

function TrainingRound({ question, questionNumber, questionCount, difficulty, seconds, playerName, playerAvatar, playerScore, computerScore, onAdvance, playSound }: {
  question: Question;
  questionNumber: number;
  questionCount: number;
  difficulty: TrainingDifficulty;
  seconds: number;
  playerName: string;
  playerAvatar?: string | null;
  playerScore: number;
  computerScore: number;
  onAdvance: (result: RoundResult) => void;
  playSound: (cue: BattleSound) => void;
}) {
  const { language } = useLanguage();
  const [schedule] = useState(() => {
    const choices = [...(question.answer_choices ?? [])].sort((a, b) => a.sort_order - b.sort_order);
    const durationMs = seconds * 1000;
    const startedAt = performance.now();
    const plan = planComputerAnswer(choices, difficulty, durationMs);
    return { startedAt, deadline: startedAt + durationMs, computerAt: startedAt + plan.delayMs, computerChoice: plan.choice, choices };
  });
  const [now, setNow] = useState(schedule.startedAt);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const secondsLeft = Math.max(0, Math.ceil((schedule.deadline - now) / 1000));
  const playerChoice = schedule.choices.find(choice => choice.id === selectedId) ?? null;
  const playerFinished = playerChoice !== null || secondsLeft === 0;
  const computerFinished = now >= schedule.computerAt;
  const revealed = playerFinished && computerFinished;
  const sounded = useRef(false);

  useEffect(() => {
    if (revealed) return;
    const update = () => setNow(performance.now());
    const tick = window.setInterval(update, 1000);
    const until = (time: number) => Math.max(0, Math.ceil(time - performance.now()));
    const computerTimer = window.setTimeout(update, until(schedule.computerAt));
    const deadlineTimer = window.setTimeout(update, until(schedule.deadline));
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(tick);
      window.clearTimeout(computerTimer);
      window.clearTimeout(deadlineTimer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [revealed, schedule]);

  useEffect(() => {
    if (!revealed) return;
    if (!sounded.current) {
      sounded.current = true;
      playSound(playerChoice?.is_correct ? 'correct' : 'incorrect');
    }
  }, [playSound, playerChoice, revealed]);

  useEffect(() => {
    if (!revealed) return;
    const advance = window.setTimeout(() => onAdvance({ playerChoice, computerChoice: schedule.computerChoice }), 1000);
    return () => window.clearTimeout(advance);
  }, [onAdvance, playerChoice, revealed, schedule.computerChoice]);

  function answer(choiceId: string) {
    const answeredAt = performance.now();
    if (answeredAt < schedule.deadline) setSelectedId(previous => previous ?? choiceId);
    setNow(answeredAt);
  }

  const computerName = translate(language, 'trainingBattle.computer');
  return (
    <>
      <BattleScoreboard playerName={playerName} opponentName={computerName} questionNumber={questionNumber}
        questionCount={questionCount} roundSeconds={seconds} secondsLeft={secondsLeft} player={{ avatar_url: playerAvatar }} computer
        playerScore={playerScore + Number(revealed && Boolean(playerChoice?.is_correct))}
        opponentScore={computerScore + Number(revealed && Boolean(schedule.computerChoice?.is_correct))} />
      {!revealed && (
        <p role="status" className="text-center text-sm font-semibold text-slate-600 dark:text-slate-300">
          {translate(language, computerFinished ? 'trainingBattle.computerFinished' : 'trainingBattle.computerThinking')}
        </p>
      )}
      <BattleRoundQuestion question={question} choices={schedule.choices} questionNumber={questionNumber}
        focusQuestion
        selectedChoiceId={selectedId} locked={playerFinished} revealed={revealed} onAnswer={answer}
        feedback={translate(language, !playerChoice ? 'trainingBattle.unanswered' : playerChoice.is_correct ? 'ui.correct' : 'trainingBattle.incorrect')} />
    </>
  );
}

function TrainingBattleReview({ questions, results }: { questions: Question[]; results: RoundResult[] }) {
  const { language } = useLanguage();

  return (
    <section aria-labelledby="training-review" className={`${frame} space-y-3`}>
      <h2 id="training-review" className="text-xl font-bold">{translate(language, 'trainingBattle.review')}</h2>
      {results.map(({ playerChoice, computerChoice }, index) => {
        const question = questions[index];
        const explanation = getLocalizedExplanation(question, language)?.trim() || translate(language, 'trainingBattle.noExplanation');
        const choices = [...(question.answer_choices ?? [])].sort((a, b) => a.sort_order - b.sort_order);
        const reviewChoice = (choice: AnswerChoice) => (
          <AnswerChoiceContent key={choice.id} question={question} choice={choice} displayIndex={choices.indexOf(choice)} />
        );
        const noAnswer = translate(language, 'trainingBattle.unanswered');
        const status = !playerChoice ? noAnswer : translate(language, playerChoice.is_correct ? 'ui.correct' : 'trainingBattle.incorrect');

        return (
          <details key={`${question.id}-${index}`} className="rounded-2xl border border-indigo-100 p-3 dark:border-indigo-400/20">
            <summary className="cursor-pointer rounded-lg text-sm font-semibold focus-visible:outline-indigo-500">
              {translate(language, 'ui.questionNumber', { count: index + 1 })}
              <span className={`ml-2 ${playerChoice?.is_correct ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-600 dark:text-slate-300'}`}>{status}</span>
            </summary>
            <p className="mt-3 whitespace-pre-line text-sm leading-relaxed">{question.question_text}</p>
            <QuestionImage question={question} />
            <dl className="mt-3 space-y-2 text-sm">
              <div><dt className="font-semibold">{translate(language, 'trainingBattle.yourAnswer')}</dt><dd>{playerChoice ? reviewChoice(playerChoice) : noAnswer}</dd></div>
              <div><dt className="font-semibold">{translate(language, 'trainingBattle.computerAnswer')}</dt><dd>{computerChoice ? reviewChoice(computerChoice) : noAnswer}</dd></div>
              <div><dt className="font-semibold">{translate(language, 'practiceQuestionPage.correctAnswer')}</dt><dd>{choices.filter(choice => choice.is_correct).map(reviewChoice)}</dd></div>
            </dl>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-200">{explanation}</p>
          </details>
        );
      })}
    </section>
  );
}

export default function TrainingBattle({ questions, difficulty, seconds, playerName, playerAvatar, playSound, loading, onLeave, onReplay }: TrainingMatchProps) {
  const { language } = useLanguage();
  const [results, setResults] = useState<RoundResult[]>([]);
  const [startedAt] = useState(() => performance.now());
  const [elapsed, setElapsed] = useState(0);
  const recordRound = useCallback((result: RoundResult) => {
    setElapsed(Math.floor((performance.now() - startedAt) / 1000));
    setResults(previous => [...previous, result]);
  }, [startedAt]);
  const playerScore = results.filter(round => round.playerChoice?.is_correct).length;
  const computerScore = results.filter(round => round.computerChoice?.is_correct).length;
  const question = questions[results.length];
  const playedResult = useRef(false);
  useEffect(() => {
    if (!question && results.length && !playedResult.current) {
      playedResult.current = true;
      playSound(playerScore > computerScore ? 'victory' : 'result');
    }
  }, [computerScore, playSound, playerScore, question, results.length]);

  if (question) {
    return (
      <>
        <div className="flex justify-end">
          <button type="button" className={secondary} onClick={onLeave}>{translate(language, 'ui.leaveBattle')}</button>
        </div>
        <TrainingRound key={results.length} question={question} questionNumber={results.length + 1} questionCount={questions.length}
          difficulty={difficulty} seconds={seconds} playerName={playerName} playerAvatar={playerAvatar} playSound={playSound}
          playerScore={playerScore} computerScore={computerScore} onAdvance={recordRound} />
      </>
    );
  }

  const outcome = playerScore === computerScore ? 'ui.draw' : playerScore > computerScore ? 'ui.victory' : 'ui.defeat';
  return (
    <>
      <section className={`${frame} space-y-4 text-center`}>
        <h2 className="text-3xl font-extrabold">{translate(language, outcome)}</h2>
        <p className="text-sm font-semibold tabular-nums">{translate(language, 'battleUi.duration')} {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</p>
        <div className="grid grid-cols-2 gap-3 rounded-2xl bg-[#151c3b] p-4 text-sm text-white">
          <div><BattleAvatar url={playerAvatar} className="mx-auto mb-2 h-10 w-10" /><p className="break-words font-semibold">{playerName}</p>
            <p className="text-2xl font-bold tabular-nums text-cyan-200">{playerScore} / {questions.length}</p></div>
          <div><BattleAvatar computer className="mx-auto mb-2 h-10 w-10" /><p className="break-words font-semibold">{translate(language, 'trainingBattle.computer')}</p>
            <p className="text-2xl font-bold tabular-nums text-violet-200">{computerScore} / {questions.length}</p></div>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className={secondary} onClick={onLeave}>
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />{translate(language, 'ui.backLobby')}
          </button>
          <button type="button" onClick={onReplay} disabled={loading}
            className="inline-flex items-center gap-2 rounded-full bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white focus-visible:outline-indigo-500 disabled:opacity-50">
            <RotateCcw aria-hidden="true" className="h-4 w-4" />{translate(language, 'trainingBattle.playAgain')}
          </button>
        </div>
      </section>
      <TrainingBattleReview questions={questions} results={results} />
    </>
  );
}

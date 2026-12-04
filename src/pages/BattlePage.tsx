import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {Lightbulb, ArrowLeft, ArrowRight, CheckCircle, ChevronDown, ChevronUp, Coins, Flame, Gamepad2, History, ListChecks, RefreshCw, RotateCcw, Swords, Timer, Trophy, User, XCircle } from 'lucide-react';
import BattlePlayerRank from '../components/BattlePlayerRank';
import BattleRecords from '../components/BattleRecords';
import { BattleRoundQuestion, BattleScoreboard } from '../components/BattleRound';
import BattleSoundButton from '../components/BattleSoundButton';
import PrivateRoomEntry from '../components/PrivateRoomEntry';
import PrivateRoomPanel, { PrivateRematchControls } from '../components/PrivateRoomPanel';
import { RankedOfferDetails } from '../components/RankedOfferPanel';
import RankedSearchPanel from '../components/RankedSearchPanel';
import Layout from '../components/Layout';
import OnlineBattleArena from '../components/OnlineBattleArena';
import TrainingBattle from '../components/TrainingBattle';
import { supabase, isSupabaseEnabled } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { formatCoinAmount, translateMessage, translate, languageLocales } from '../i18n';
import { AnswerChoice, BattleRoom, Page, Question } from '../types';
import {
  abandonActiveBattleRoom,
  BATTLE_REJOIN_GRACE_SECONDS,
  BATTLE_ROOM_TIMEOUT_MINUTES,
  cancelOnlineBattleRoom,
  completeOnlineBattleRoom,
  expireAbandonedBattleRooms,
  expireStaleBattleRooms,
  getPointBalance,
  leaveActiveBattleRoom,
  rejoinActiveBattleRoom,
  submitOnlineBattleAnswer,
} from '../lib/points';
import { loadQuestionCatalog, loadQuestionsByIds } from '../lib/practice';
import { notifyPracticeProgressChanged } from '../lib/practiceProgressEvents';
import { shuffleItems } from '../lib/questionRandomization';
import { getErrorMessage } from '../lib/errorHandling';
import { canLeavePrivateRoom } from '../lib/privateRooms';
import { useRankedMatchmaking } from '../lib/useRankedMatchmaking';
import { usePrivateRoom } from '../lib/usePrivateRoom';
import { useBattleSound } from '../lib/useBattleSound';
import { isOnlineBattleInProgress } from '../lib/onlineBattle';
import type { TrainingDifficulty } from '../lib/trainingBattle';

interface BattlePageProps {
  currentPage: Page;
  onNavigate: (page: Page) => void;
}

const DEFAULT_BATTLE_QUESTIONS = 5;
const DEFAULT_TIME_PER_QUESTION = 30;

type BattleStage = 'lobby' | 'waiting' | 'battle' | 'left' | 'result';

type BattleAnswerRow = {
  user_id: string;
  question_id: string;
  selected_choice_id: string | null;
  is_correct: boolean;
};

type BattleProfileName = {
  id: string;
  name: string;
  avatar_url: string | null;
};

// ---- Shared style tokens (light = white, dark = deep navy) ----
const panel = 'rounded-3xl bg-white ring-1 ring-indigo-100 shadow-[0_2px_14px_rgba(99,102,241,0.08)] dark:bg-[#0f1530] dark:ring-indigo-400/15 dark:shadow-none';
const inner = 'rounded-2xl bg-[#f8f7ff] ring-1 ring-indigo-100 dark:bg-white/5 dark:ring-indigo-300/15';
const strong = 'text-indigo-950 dark:text-white';
const mute = 'text-slate-500 dark:text-slate-400';
const noTapHighlight = '[-webkit-tap-highlight-color:transparent]';
const primaryBtn =
  'inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-violet-600 to-indigo-500 px-6 py-3 text-sm font-bold text-white transition hover:from-violet-500 hover:to-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 dark:focus-visible:ring-offset-[#0f1530]';
const secondaryBtn =
  'inline-flex items-center justify-center gap-2 rounded-full bg-indigo-50 px-6 py-3 text-sm font-semibold text-indigo-700 transition hover:bg-indigo-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 disabled:opacity-50 dark:bg-white/10 dark:text-slate-200 dark:hover:bg-white/15';

function CrownIcon({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" aria-hidden="true" className={className}>
      <path d="M92 405 40 225l120-3 96-122v305z" fill="#FFD000" />
      <path d="M256 100l96 122 120 3-52 180H256z" fill="#FFBA00" />
      <path d="M92 405h164v60H106a14 14 0 0 1-14-14z" fill="#FFBA00" />
      <path d="M256 405h164v46a14 14 0 0 1-14 14H256z" fill="#FFA000" />
      <circle cx="45" cy="180" r="45" fill="#FFBA00" />
      <circle cx="256" cy="90" r="45" fill="#FFBA00" />
      <path d="M256 45a45 45 0 0 1 0 90z" fill="#FFA000" />
      <circle cx="467" cy="180" r="45" fill="#FFA000" />
      <path d="M256 248l14 33 35 3-26 23 8 35-31-18-31 18 8-35-27-23 35-3z" fill="#FF8F00" />
    </svg>
  );
}

const gradientText = 'bg-gradient-to-r from-sky-500 via-indigo-500 to-violet-500 bg-clip-text text-transparent dark:from-sky-300 dark:via-indigo-300 dark:to-violet-300';

const CONFETTI = [
  'left-[10%] top-10 rotate-45 bg-violet-400',
  'left-[18%] top-24 -rotate-12 bg-amber-300',
  'right-[12%] top-8 rotate-12 bg-sky-400',
  'right-[8%] top-28 -rotate-45 bg-violet-300',
  'right-[22%] top-40 rotate-45 bg-amber-300',
  'left-[6%] top-44 rotate-12 bg-sky-300',
];

function PlayerCard({ name, score, avatarUrl, crown, highlight, framed, stacked, smallCrown }: {
  name: string; score: number; avatarUrl?: string | null; crown?: boolean; highlight?: boolean; framed?: boolean; stacked?: boolean; smallCrown?: boolean;
}) {
  const frame = framed
    ? `relative rounded-2xl p-4 ${highlight ? 'bg-indigo-50 ring-2 ring-violet-400 dark:bg-indigo-500/15' : 'bg-white ring-1 ring-indigo-100 dark:bg-[#0f1530] dark:ring-indigo-400/15'}`
    : '';
  return (
    <div className={`flex min-w-0 items-center gap-3 ${stacked ? 'flex-col text-center' : ''} ${frame}`}>
      {framed && crown && <CrownIcon className="absolute -top-4 left-1/2 h-7 w-7 -translate-x-1/2" />}
      <span className={`relative flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-400 to-violet-500 ring-4 ${highlight ? 'ring-violet-400/50' : 'opacity-70 ring-indigo-300/20'}`}>
        {!framed && crown && (
          <CrownIcon
            className={`absolute left-1/2 -translate-x-1/2 ${smallCrown ? '-top-3.5 h-5 w-5' : '-top-5 h-7 w-7'}`}
          />
        )}
        {avatarUrl ? (
          <img src={avatarUrl} alt="" className="h-full w-full rounded-full object-cover" />
        ) : (
          <User className="h-8 w-8 text-white" />
        )}
      </span>
      <div className={`min-w-0 ${stacked ? 'text-center' : 'text-left'}`}>
        <p className="truncate text-sm font-bold text-slate-800 dark:text-slate-100">{name}</p>
        <p className={`text-4xl font-black tabular-nums ${highlight ? 'text-indigo-950 dark:text-white' : 'text-slate-400 dark:text-slate-400'}`}>{score}</p>
      </div>
    </div>
  );
}

function Stat({ icon: Icon, tint, label, value }: { icon: typeof Timer; tint: string; label: string; value: string }) {
  return (
    <div className="flex items-center justify-center gap-2.5 px-2">
      <Icon className={`h-6 w-6 shrink-0 ${tint}`} />
      <div className="min-w-0 text-left">
        <p className="truncate text-sm font-extrabold tabular-nums text-slate-800 dark:text-white">{value}</p>
        <p className="truncate text-[11px] font-medium text-slate-500 dark:text-slate-400">{label}</p>
      </div>
    </div>
  );
}

function ManagedPrivateRematch({ matchId, controller, onNewRoom }: {
  matchId: string;
  controller: ReturnType<typeof usePrivateRoom>;
  onNewRoom: () => void;
}) {
  const { language } = useLanguage();
  const { room, error } = controller;
  const rematchCreated = room && room.room_id !== matchId && (room.state === 'private_room_waiting' || room.state === 'ready');
  useEffect(() => { if (rematchCreated) onNewRoom(); }, [onNewRoom, rematchCreated]);
  if (room?.room_id !== matchId || room.state !== 'completed' || !room.rematch_available) return null;
  return (
    <div className="rounded-2xl bg-indigo-50 p-3.5 dark:bg-white/5">
      <PrivateRematchControls room={room} controller={controller} />
      {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{translate(language, `privateRoom.${error.reason}`, { count: error.retryAfter ?? 0 })}</p>}
    </div>
  );
}

export default function BattlePage({ currentPage, onNavigate }: BattlePageProps) {
  const { profile } = useAuth();
  const { language } = useLanguage();
  const sound = useBattleSound();
  const [training, setTraining] = useState<{ id: number; questions: Question[]; difficulty: TrainingDifficulty } | null>(null);
  const trainingSession = useRef(0);
  const trainingActive = useRef(false);
  const startingTraining = useRef(false);
  const inTraining = training !== null;
  const onlinePlayer = isSupabaseEnabled && !inTraining ? profile?.id : undefined;
  const ranked = useRankedMatchmaking(onlinePlayer);
  const [stage, setStage] = useState<BattleStage>('lobby');
  const privateRooms = usePrivateRoom(stage === 'lobby' ? onlinePlayer : undefined);
  const [onlineMatchId, setOnlineMatchId] = useState<string | null>(null);
  const [dismissedOnlineMatch, setDismissedOnlineMatch] = useState<string | null>(null);
  const rankedMatch = ranked.status?.status === 'active' ? ranked.status.offer.match_id : null;
  const privateMatch = privateRooms.room && isOnlineBattleInProgress(privateRooms.room.state) ? privateRooms.room.room_id : null;
  const discoveredMatch = rankedMatch ?? privateMatch;
  const visibleOnlineMatch = onlineMatchId ?? (discoveredMatch !== dismissedOnlineMatch ? discoveredMatch : null);
  const [rooms, setRooms] = useState<BattleRoom[]>([]);
  const [activeRoom, setActiveRoom] = useState<BattleRoom | null>(null);
  const [trainingDifficulty, setTrainingDifficulty] = useState<TrainingDifficulty>('normal');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [answers, setAnswers] = useState<BattleAnswerRow[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedChoiceId, setSelectedChoiceId] = useState<string | null>(null);
  const [answered, setAnswered] = useState(false);
  const [timeLeft, setTimeLeft] = useState(DEFAULT_TIME_PER_QUESTION);
  const [balance, setBalance] = useState<number | null>(null);
  const [isPlayerInfoExpanded, setIsPlayerInfoExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [waitingForOpponent, setWaitingForOpponent] = useState(false);
  const [profileNames, setProfileNames] = useState<Record<string, string>>({});
  const [profileAvatars, setProfileAvatars] = useState<Record<string, string | null>>({});
  const [records, setRecords] = useState<'leaderboard' | 'history' | null>(null);
  const [onlineUserCount, setOnlineUserCount] = useState<number | null>(null);
  const [leaveConfirmationOpen, setLeaveConfirmationOpen] = useState(false);
  const [abandonConfirmationOpen, setAbandonConfirmationOpen] = useState(false);
  const [rejoinSecondsLeft, setRejoinSecondsLeft] = useState(BATTLE_REJOIN_GRACE_SECONDS);

  const submittingAnswer = useRef(false);
  const completingBattle = useRef(false);
  const refreshingRoom = useRef(false);
  const cancellingRoom = useRef(false);
  const advanceTimer = useRef<number | undefined>(undefined);
  const activeRoomId = activeRoom?.id;
  const currentRoomId = useRef(activeRoomId);
  currentRoomId.current = activeRoomId;

  useEffect(() => () => {
    trainingSession.current += 1;
    currentRoomId.current = undefined;
    window.clearTimeout(advanceTimer.current);
  }, []);

  useEffect(() => {
    if (visibleOnlineMatch && !onlineMatchId) setOnlineMatchId(visibleOnlineMatch);
  }, [onlineMatchId, visibleOnlineMatch]);

  const isCreator = activeRoom?.creator_id === profile?.id;
  const activeCreatorId = activeRoom?.creator_id;
  const activeOpponentId = activeRoom?.opponent_id;
  const opponentId = isCreator ? activeRoom?.opponent_id : activeRoom?.creator_id;
  const opponentName = opponentId ? profileNames[opponentId] ?? translate(language, 'ui.opponent') : translate(language, 'ui.opponent');
  const opponentAvatarUrl = opponentId ? profileAvatars[opponentId] : null;
  const myAnswerCount = answers.filter(answer => answer.user_id === profile?.id).length;
  const opponentAnswerCount = answers.filter(answer => answer.user_id === opponentId).length;
  const opponentFinished = Boolean(opponentId && activeRoom?.question_ids?.length
    && opponentAnswerCount >= activeRoom.question_ids.length);
  const playerScore = isCreator ? activeRoom?.creator_score ?? 0 : activeRoom?.opponent_score ?? 0;
  const opponentScore = isCreator ? activeRoom?.opponent_score ?? 0 : activeRoom?.creator_score ?? 0;
  const question = questions[currentIndex];
  const choices: AnswerChoice[] = useMemo(
    () => [...(question?.answer_choices ?? [])].sort((a, b) => a.sort_order - b.sort_order),
    [question],
  );
  const roomTimeLimit = activeRoom?.time_per_question_seconds ?? DEFAULT_TIME_PER_QUESTION;

  const loadBalance = useCallback(async () => {
    if (!profile) return;
    try {
      const points = await getPointBalance(profile.id);
      setBalance(points.balance);
    } catch (balanceError) {
      setError(getErrorMessage(balanceError, translate('en', 'ui.loadPoints')));
    }
  }, [profile]);

  const exitOnlineMatch = useCallback(() => {
    setDismissedOnlineMatch(visibleOnlineMatch);
    setOnlineMatchId(null);
    void loadBalance();
  }, [loadBalance, visibleOnlineMatch]);

  const loadProfileNames = useCallback(async (ids: Array<string | null | undefined>) => {
    const uniqueIds = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (uniqueIds.length === 0) return;

    const { data, error: profileError } = await supabase
      .from('profiles')
      .select('id, name, avatar_url')
      .in('id', uniqueIds);

    if (profileError) {
      console.warn('Failed to load battle profile names:', profileError.message);
      return;
    }

    setProfileNames(current => ({
      ...current,
      ...Object.fromEntries(((data ?? []) as BattleProfileName[]).map(item => [item.id, item.name])),
    }));
    setProfileAvatars(current => ({
      ...current,
      ...Object.fromEntries(((data ?? []) as BattleProfileName[]).map(item => [item.id, item.avatar_url])),
    }));
  }, []);

  const loadRooms = useCallback(async () => {
    if (!isSupabaseEnabled || !profile?.id || startingTraining.current || trainingActive.current) return;
    const playerId = profile.id;
    const roomAtRequest = currentRoomId.current;
    try {
      await expireStaleBattleRooms();
    } catch (expirationError) {
      if (currentRoomId.current !== roomAtRequest || startingTraining.current || trainingActive.current) return;
      setError(expirationError instanceof Error ? expirationError.message : 'Unable to expire old battle rooms.');
      return;
    }
    const { data, error: roomError } = await supabase
      .from('battle_rooms')
      .select('*')
      .or(`and(status.in.(waiting,active),creator_id.eq.${playerId}),and(status.eq.active,opponent_id.eq.${playerId})`)
      .order('created_at', { ascending: false })
      .limit(10);
    if (currentRoomId.current !== roomAtRequest || startingTraining.current || trainingActive.current) return;
    if (roomError) {
      setError(roomError.message);
      return;
    }
    const availableRooms = ((data ?? []) as BattleRoom[]).filter(room => room.creator_id === playerId
      || (room.status === 'active' && room.opponent_id === playerId));
    setRooms(availableRooms);
    const creatorRoom = availableRooms.find(room => (
      room.status === 'active'
      && room.creator_id === profile?.id
      && Boolean(room.opponent_id)
    ));
    if (stage === 'lobby' && creatorRoom) {
      setActiveRoom(creatorRoom);
      setStage(creatorRoom.abandoning_user_id === profile?.id ? 'left' : 'waiting');
    }
  }, [profile?.id, stage]);

  const loadRoomAnswers = useCallback(async (roomId: string) => {
    const { data, error: answerError } = await supabase
      .from('battle_answers')
      .select('user_id, question_id, selected_choice_id, is_correct')
      .eq('room_id', roomId);
    if (answerError) throw answerError;
    if (currentRoomId.current === roomId) setAnswers((data ?? []) as BattleAnswerRow[]);
    return (data ?? []) as BattleAnswerRow[];
  }, []);

  const loadQuestionsForRoom = useCallback(async (room: BattleRoom) => {
    const questionIds = room.question_ids ?? [];
    if (questionIds.length === 0) throw new Error('This battle room has no questions.');

    const loadedQuestions = await loadQuestionsByIds(questionIds);
    const byId = new Map(loadedQuestions.map(question => [question.id, question]));
    if (questionIds.some(id => !byId.has(id))) throw new Error('Some battle questions are unavailable. Please retry.');
    if (currentRoomId.current === room.id) setQuestions(questionIds.map(id => byId.get(id) as Question));
  }, []);

  const refreshActiveRoom = useCallback(async () => {
    if (!activeRoomId || refreshingRoom.current) return;
    refreshingRoom.current = true;
    try {
      await expireAbandonedBattleRooms();
      if (stage === 'waiting') await expireStaleBattleRooms();
      const { data, error: roomError } = await supabase
        .from('battle_rooms')
        .select('*')
        .eq('id', activeRoomId)
        .single();
      if (roomError) {
        setError(roomError.message);
        return;
      }

      if (currentRoomId.current !== activeRoomId) return;
      const room = data as BattleRoom;
      setActiveRoom(room);
      void loadProfileNames([room.creator_id, room.opponent_id]);

      if (room.status === 'active' && room.abandoning_user_id === profile?.id) {
        setStage('left');
      } else if (room.status === 'active' && stage === 'waiting') {
        try {
          await loadQuestionsForRoom(room);
          const savedAnswers = await loadRoomAnswers(room.id);
          if (currentRoomId.current !== room.id) return;
          const nextIndex = room.question_ids.findIndex(id => !savedAnswers.some(answer => answer.user_id === profile?.id && answer.question_id === id));
          setCurrentIndex(nextIndex < 0 ? room.question_ids.length - 1 : nextIndex);
          setSelectedChoiceId(null);
          setAnswered(false);
          setWaitingForOpponent(nextIndex < 0);
          setTimeLeft(room.time_per_question_seconds ?? DEFAULT_TIME_PER_QUESTION);
          setStage('battle');
        } catch (questionError) {
          setError(questionError instanceof Error ? questionError.message : 'Unable to load battle questions.');
          return;
        }
      }

      try {
        await loadRoomAnswers(room.id);
      } catch (answerError) {
        setError(answerError instanceof Error ? answerError.message : 'Unable to load battle answers.');
      }

      if (room.status === 'completed') {
        if (!room.opponent_id) {
          setActiveRoom(null);
          setStage('lobby');
          void loadRooms();
        } else setStage('result');
        await loadBalance();
      }
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : 'Unable to refresh battle room.');
    } finally {
      refreshingRoom.current = false;
    }
  }, [activeRoomId, loadBalance, loadProfileNames, loadQuestionsForRoom, loadRoomAnswers, loadRooms, profile?.id, stage]);

  const refreshRoomRef = useRef(refreshActiveRoom);
  refreshRoomRef.current = refreshActiveRoom;

  useEffect(() => {
    if (inTraining) return;
    void loadRooms();
    void loadBalance();
  }, [inTraining, loadBalance, loadRooms]);

  useEffect(() => {
    if (!onlinePlayer) {
      setOnlineUserCount(null);
      return;
    }

    const presenceChannel = supabase.channel('battle-online-users', {
      config: { presence: { key: onlinePlayer } },
    });

    presenceChannel
      .on('presence', { event: 'sync' }, () => {
        const state = presenceChannel.presenceState() as Record<string, Array<{ user_id?: string }>>;
        const onlineUserIds = new Set<string>();
        Object.entries(state).forEach(([key, presences]) => {
          presences.forEach(presence => onlineUserIds.add(presence.user_id ?? key));
        });
        setOnlineUserCount(onlineUserIds.size);
      })
      .subscribe(status => {
        if (status === 'SUBSCRIBED') {
          void presenceChannel.track({
            user_id: onlinePlayer,
            online_at: new Date().toISOString(),
          });
        }
      });

    return () => {
      void presenceChannel.untrack();
      void supabase.removeChannel(presenceChannel);
    };
  }, [onlinePlayer]);

  useEffect(() => {
    if (profile) {
      setProfileNames(current => ({ ...current, [profile.id]: profile.name }));
    }
  }, [profile]);

  useEffect(() => {
    if (activeCreatorId || activeOpponentId) {
      void loadProfileNames([activeCreatorId, activeOpponentId]);
    }
  }, [activeCreatorId, activeOpponentId, loadProfileNames]);

  useEffect(() => {
    if (!isSupabaseEnabled || !activeRoomId || inTraining) return;
    const refresh = () => { void refreshRoomRef.current(); };
    refresh();
    const interval = window.setInterval(refresh, 2500);
    const channel = supabase
      .channel(`battle-room-${activeRoomId}`)
      .on('postgres_changes', {
        event: 'UPDATE', schema: 'public', table: 'battle_round_signals', filter: `match_id=eq.${activeRoomId}`,
      }, refresh)
      .subscribe();
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(advanceTimer.current);
      void supabase.removeChannel(channel);
    };
  }, [activeRoomId, inTraining]);

  useEffect(() => {
    const deadline = activeRoom?.abandonment_deadline_at;
    if (!deadline) {
      setRejoinSecondsLeft(BATTLE_REJOIN_GRACE_SECONDS);
      return;
    }

    const updateCountdown = () => {
      setRejoinSecondsLeft(Math.max(0, Math.ceil((new Date(deadline).getTime() - Date.now()) / 1000)));
    };
    updateCountdown();
    const interval = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(interval);
  }, [activeRoom?.abandonment_deadline_at]);

  useEffect(() => {
    if (stage !== 'lobby' || inTraining) return;
    const interval = window.setInterval(() => { void loadRooms(); }, 5000);
    return () => window.clearInterval(interval);
  }, [inTraining, loadRooms, stage]);

  const maybeCompleteBattle = useCallback(async (room: BattleRoom, answerRows: BattleAnswerRow[]) => {
    if (!profile || !room.opponent_id) return;
    const total = room.question_ids.length;
    const creatorDone = answerRows.filter(answer => answer.user_id === room.creator_id).length >= total;
    const opponentDone = answerRows.filter(answer => answer.user_id === room.opponent_id).length >= total;
    if (!creatorDone || !opponentDone) {
      setWaitingForOpponent(true);
      return;
    }

    if (completingBattle.current || currentRoomId.current !== room.id) return;
    completingBattle.current = true;
    try {
      const completed = await completeOnlineBattleRoom(room.id);
      if (currentRoomId.current !== room.id) return;
      setActiveRoom(completed);
      setStage('result');
      await loadBalance();
    } catch (completionError) {
      setWaitingForOpponent(true);
      setError(completionError instanceof Error ? completionError.message : 'Unable to settle battle. Retrying...');
    } finally {
      completingBattle.current = false;
    }
  }, [loadBalance, profile]);

  const resetQuestionState = useCallback((index: number) => {
    const nextIndex = questions.findIndex((item, questionIndex) => questionIndex >= index
      && !answers.some(answer => answer.user_id === profile?.id && answer.question_id === item.id));
    if (nextIndex < 0) {
      setWaitingForOpponent(true);
      return;
    }
    setCurrentIndex(nextIndex);
    setSelectedChoiceId(null);
    setAnswered(false);
    setTimeLeft(roomTimeLimit);
  }, [answers, profile?.id, questions, roomTimeLimit]);

  useEffect(() => {
    if (waitingForOpponent && activeRoom?.status === 'active') {
      void maybeCompleteBattle(activeRoom, answers);
    }
  }, [activeRoom, answers, maybeCompleteBattle, waitingForOpponent]);

  async function startTrainingBattle(difficulty: TrainingDifficulty) {
    if (!profile || startingTraining.current) return;
    startingTraining.current = true;
    const sessionId = ++trainingSession.current;
    setLoading(true);
    setError('');
    try {
      const catalog = await loadQuestionCatalog();
      if (trainingSession.current !== sessionId) return;
      const playable = catalog.filter(question => question.answer_choices?.some(choice => choice.is_correct));
      const selectedQuestions = shuffleItems(playable).slice(0, DEFAULT_BATTLE_QUESTIONS);
      if (selectedQuestions.length < DEFAULT_BATTLE_QUESTIONS) throw new Error(translate(language, 'ui.loadBattleQuestions'));
      trainingActive.current = true;
      setTraining({ id: sessionId, difficulty, questions: selectedQuestions });
    } catch (startError) {
      if (trainingSession.current === sessionId) setError(getErrorMessage(startError, translate(language, 'ui.loadBattleQuestions')));
    } finally {
      if (trainingSession.current === sessionId) {
        startingTraining.current = false;
        setLoading(false);
      }
    }
  }

  function leaveTraining() {
    trainingSession.current += 1;
    startingTraining.current = false;
    trainingActive.current = false;
    setTraining(null);
    setLoading(false);
    setError('');
  }

  async function leaveRankedSearch(destination?: Page | 'training') {
    const next = await ranked.cancel();
    if (!next || next.status === 'offer' || next.status === 'active' || next.status === 'searching') return;
    if (destination === 'training') await startTrainingBattle(trainingDifficulty);
    else if (destination) onNavigate(destination);
  }

  async function cancelRoom() {
    if (!activeRoom || cancellingRoom.current) return;
    cancellingRoom.current = true;
    setLoading(true);
    setError('');
    try {
      await cancelOnlineBattleRoom(activeRoom.id);
      setActiveRoom(null);
      setStage('lobby');
      await loadBalance();
      await loadRooms();
    } catch (cancelError) {
      setError(cancelError instanceof Error ? cancelError.message : 'Unable to cancel battle room.');
    } finally {
      cancellingRoom.current = false;
      setLoading(false);
    }
  }

  async function confirmLeaveBattle() {
    if (!activeRoom) return;
    setLoading(true);
    setError('');
    try {
      const room = await leaveActiveBattleRoom(activeRoom.id);
      setActiveRoom(room);
      setLeaveConfirmationOpen(false);
      setStage('left');
    } catch (leaveError) {
      setError(leaveError instanceof Error ? leaveError.message : 'Unable to leave battle.');
    } finally {
      setLoading(false);
    }
  }

  async function rejoinBattle() {
    if (!activeRoom || rejoinSecondsLeft <= 0) return;
    setLoading(true);
    setError('');
    try {
      const room = await rejoinActiveBattleRoom(activeRoom.id);
      setActiveRoom(room);
      if (room.status === 'completed') {
        setStage('result');
        await loadBalance();
      } else {
        setStage('waiting');
        window.setTimeout(() => { void refreshRoomRef.current(); }, 0);
      }
    } catch (rejoinError) {
      setError(rejoinError instanceof Error ? rejoinError.message : 'Unable to rejoin battle.');
    } finally {
      setLoading(false);
    }
  }

  async function confirmAbandonBattle() {
    if (!activeRoom) return;
    setLoading(true);
    setError('');
    try {
      const room = await abandonActiveBattleRoom(activeRoom.id);
      setActiveRoom(room);
      setAbandonConfirmationOpen(false);
      setStage('result');
      await loadBalance();
    } catch (abandonError) {
      setError(abandonError instanceof Error ? abandonError.message : 'Unable to abandon battle.');
    } finally {
      setLoading(false);
    }
  }

  const handleAnswer = useCallback(async (choiceId: string | null) => {
    if (!activeRoom || !question || answered || submittingAnswer.current) return;
    submittingAnswer.current = true;
    let persisted = false;
    setSelectedChoiceId(choiceId);
    setAnswered(true);
    setError('');
    try {
      const room = await submitOnlineBattleAnswer(activeRoom.id, question.id, choiceId);
      persisted = true;
      notifyPracticeProgressChanged();
      if (currentRoomId.current !== room.id) return;
      setActiveRoom(room);
      advanceTimer.current = window.setTimeout(() => {
        if (currentRoomId.current !== room.id) return;
        if (currentIndex + 1 < questions.length) resetQuestionState(currentIndex + 1);
        else setWaitingForOpponent(true);
      }, 1000);
      // Answer persistence succeeded; a failed refresh must not block progression.
      await loadRoomAnswers(room.id);
    } catch (answerError) {
      if (currentRoomId.current !== activeRoom.id) return;
      setError(answerError instanceof Error ? answerError.message : 'Unable to submit battle answer. Please retry.');
      if (!persisted) {
        setAnswered(false);
        setSelectedChoiceId(null);
        setTimeLeft(value => Math.max(value, 5));
      }
    } finally {
      submittingAnswer.current = false;
    }
  }, [activeRoom, answered, currentIndex, loadRoomAnswers, question, questions.length, resetQuestionState]);

  useEffect(() => {
    if (stage !== 'battle' || answered || waitingForOpponent) return;
    if (timeLeft <= 0) {
      void handleAnswer(null);
      return;
    }
    const timer = window.setTimeout(() => setTimeLeft(value => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [answered, handleAnswer, stage, timeLeft, waitingForOpponent]);

  const locale = languageLocales[language];
  const errorBox = error && (
    <div role="alert" className="rounded-2xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700 ring-1 ring-rose-100 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20">
      {translateMessage(language, error)}
    </div>
  );

  const soundControl = <BattleSoundButton enabled={sound.enabled} onToggle={sound.toggle} />;

  if (training) {
    return (
      <Layout currentPage={currentPage} onNavigate={onNavigate} title={translate(language, 'battlePage.trainingBattle')} subtitle={translate(language, 'battlePage.battle')}>
        <div className="mx-auto max-w-2xl space-y-4">
          <div className="flex justify-end">{soundControl}</div>
          {errorBox}
          <TrainingBattle key={training.id} questions={training.questions} difficulty={training.difficulty}
            seconds={DEFAULT_TIME_PER_QUESTION} playerName={profile?.name ?? translate(language, 'ui.you')} loading={loading}
            playerAvatar={profile?.avatar_url} playSound={sound.play}
            onLeave={leaveTraining} onReplay={() => void startTrainingBattle(training.difficulty)} />
        </div>
      </Layout>
    );
  }

  if (stage === 'lobby' && visibleOnlineMatch) {
    return (
      <Layout currentPage={currentPage} onNavigate={onNavigate}
        title={translate(language, 'battlePage.battle')}>
        <div className="mx-auto max-w-3xl space-y-3">
          <OnlineBattleArena key={visibleOnlineMatch} matchId={visibleOnlineMatch} onExit={exitOnlineMatch}
            playSound={sound.play} soundControl={soundControl}
            onFindAnother={() => { exitOnlineMatch(); void ranked.begin(); }}
            rematch={<ManagedPrivateRematch matchId={visibleOnlineMatch} controller={privateRooms} onNewRoom={exitOnlineMatch} />} />
        </div>
      </Layout>
    );
  }

  const rankedStatus = rankedMatch && rankedMatch === dismissedOnlineMatch ? null : ranked.status;
  if (stage === 'lobby' && (rankedStatus?.status === 'searching' || rankedStatus?.status === 'offer' || rankedStatus?.status === 'active')) {
    const searching = rankedStatus.status === 'searching';
    const navigate = (page: Page) => {
      if (page === currentPage || ranked.busy) return;
      if (rankedStatus.status === 'active') onNavigate(page);
      else void leaveRankedSearch(page);
    };
    return (
      <Layout currentPage={currentPage} onNavigate={navigate} title={translate(language, 'battlePage.battle')}>
        <div className="mx-auto max-w-xl space-y-4">
          {searching ? (
            <RankedSearchPanel key={rankedStatus.search_id} search={rankedStatus} busy={ranked.busy} error={ranked.error}
              requeued={ranked.notice === 'requeued'} onCancel={() => void leaveRankedSearch()}
              onTraining={() => void leaveRankedSearch('training')} />
          ) : (
            <RankedOfferDetails key={rankedStatus.offer.match_id} offer={rankedStatus.offer} responding={ranked.busy}
              error={ranked.error} onResponse={accept => void ranked.respond(rankedStatus.offer.match_id, accept)} />
          )}
        </div>
      </Layout>
    );
  }

  const privateRoom = privateMatch && privateMatch === dismissedOnlineMatch ? null : privateRooms.room;
  if (stage === 'lobby' && privateRoom && privateRoom.state !== 'completed') {
    const navigate = async (page: Page) => {
      if (page === currentPage || privateRooms.busy) return;
      if (!canLeavePrivateRoom(privateRoom) || await privateRooms.leave(privateRoom)) onNavigate(page);
    };
    return (
      <Layout currentPage={currentPage} onNavigate={page => void navigate(page)}
        title={translate(language, 'privateRoom.title')} subtitle={translate(language, 'battlePage.battle')}>
        <div className="mx-auto max-w-lg">
          <PrivateRoomPanel key={privateRoom.room_id} room={privateRoom} controller={privateRooms} />
        </div>
      </Layout>
    );
  }

  // ================= LOBBY =================
  if (stage === 'lobby') {
    const rankedMessage = rankedStatus?.status === 'cooldown'
      ? translate(language, 'matchmaking.cooldown', { count: rankedStatus.seconds_left })
      : rankedStatus?.status === 'unavailable' ? translate(language, 'matchmaking.unavailable')
      : rankedStatus?.status === 'busy' ? translate(language, 'matchmaking.busy')
      : ranked.notice ? translate(language, `matchmaking.${ranked.notice}`) : null;
    const onlineAvailable = isSupabaseEnabled && Boolean(profile);
    const actionsBusy = loading || ranked.busy || privateRooms.busy;

    return (
      <Layout currentPage={currentPage} onNavigate={page => { if (!ranked.busy && !privateRooms.busy) onNavigate(page); }}
        title={translate(language, 'battlePage.battle')}>
        <div className="mx-auto max-w-6xl space-y-6">

          {/* 1. PLAYER PROFILE */}
          {profile && (
            <section aria-label="Player information"
              className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900/50">
              <button
                type="button"
                aria-expanded={isPlayerInfoExpanded}
                aria-controls="battle-player-details"
                onClick={() => setIsPlayerInfoExpanded(value => !value)}
                className="flex w-full min-w-0 items-center gap-3 px-4 py-3.5 text-left transition hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 dark:hover:bg-white/5 sm:px-5">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-indigo-100 ring-2 ring-indigo-200 dark:bg-indigo-400/15 dark:ring-indigo-300/20">
                  {profile.avatar_url ? (
                    <img src={profile.avatar_url} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <User aria-hidden="true" className="h-5 w-5 text-indigo-700 dark:text-indigo-200" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold text-slate-900 dark:text-white">{profile.name}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-amber-600 dark:text-amber-300">
                      <Coins aria-hidden="true" className="h-3.5 w-3.5" />
                      {balance === null ? '—' : balance.toLocaleString(locale)} pts
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${onlineAvailable ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                      {onlineAvailable ? translate(language, 'ui.usersOnline', { count: onlineUserCount ?? 0 }) : translate(language, 'ui.onlineRequired')}
                    </span>
                  </span>
                </span>
                <span className="hidden shrink-0 text-xs font-semibold text-indigo-600 dark:text-indigo-300 sm:inline">
                  {isPlayerInfoExpanded ? translate(language, 'battlePage.hideDetails') : translate(language, 'battlePage.viewDetails')}
                </span>
                <span className="shrink-0 text-slate-500 dark:text-slate-400">
                  {isPlayerInfoExpanded ? <ChevronUp aria-hidden="true" className="h-5 w-5" /> : <ChevronDown aria-hidden="true" className="h-5 w-5" />}
                </span>
              </button>
              <div id="battle-player-details" aria-hidden={!isPlayerInfoExpanded}
                className={`grid transition-[grid-template-rows,opacity,visibility] duration-300 ease-in-out motion-reduce:transition-none ${
                  isPlayerInfoExpanded ? 'visible grid-rows-[1fr] opacity-100' : 'invisible grid-rows-[0fr] opacity-0'
                }`}>
                <div className="min-h-0 overflow-hidden">
                  <div className="border-t border-slate-200 px-3 py-3 dark:border-slate-700 sm:px-5">
                    <BattlePlayerRank key={profile.id} playerName={profile.name} avatarUrl={profile.avatar_url}
                      balance={balance} online={onlineAvailable} />
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* PAGE INTRO */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex w-full items-center justify-center">
              <img
                src="/manabi-battle.logo.png"
                alt="Manabi Battle"
                draggable={false}
                className="block h-auto w-[60%] select-none object-contain"
              />
            </div>
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <span className={`h-2 w-2 rounded-full ${onlineAvailable ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                {onlineAvailable && (onlineUserCount === null
                  ? translate(language, 'ui.checkingOnlineUsers')
                  : translate(language, 'ui.usersOnline', { count: onlineUserCount }))}
                {!onlineAvailable && translate(language, 'ui.onlineRequired')}
              </span>
              {soundControl}
            </div>
          </div>

          {/* 2. GAME MODES */}
          <section aria-labelledby="battle-modes-title" className="space-y-3">
            <div className="flex items-end justify-between gap-3">
              <div>
                <h3 id="battle-modes-title" className="text-base font-extrabold text-slate-900 dark:text-white">
                  {translate(language, 'battlePage.gameModes')}
                </h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {translate(language, 'battlePage.gameModesSubtitle')}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 items-stretch gap-3 lg:grid-cols-3">
              {/* Random matchmaking */}
              <section aria-labelledby="ranked-match-title"
                className="flex min-w-0 flex-col rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50 via-white to-white p-4 shadow-sm dark:border-indigo-400/25 dark:from-indigo-500/10 dark:via-slate-900 dark:to-slate-900 sm:p-5">
                <div className="flex items-start justify-between gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
                    <Swords aria-hidden="true" className="h-5 w-5" />
                  </span>
                  <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-300">
                    {translate(language, 'battlePage.online')}
                  </span>
                </div>
                <div className="mt-4 flex-1">
                  <h4 id="ranked-match-title" className="text-base font-extrabold text-slate-900 dark:text-white">
                    {translate(language, 'battleUi.rankedMatch')}
                  </h4>
                  <p className="mt-1.5 min-h-[3rem] text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {translate(language, 'battleUi.rankedDescription')}
                  </p>
                </div>
                <button type="button" onClick={() => void ranked.begin()}
                  disabled={actionsBusy || !onlineAvailable || rankedStatus?.status === 'unavailable' ||
                    rankedStatus?.status === 'cooldown' || rankedStatus?.status === 'busy'}
                  className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-bold text-white transition hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:cursor-not-allowed disabled:opacity-50">
                  <Swords aria-hidden="true" className="h-4 w-4 shrink-0" />
                  {translate(language, ranked.busy ? 'battlePage.findingMatch' : 'battlePage.findMatch')}
                  <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0" />
                </button>
                {rankedMessage && <p role="status" className="mt-3 text-xs leading-5 text-slate-500 dark:text-slate-400">{rankedMessage}</p>}
                {ranked.error && <p role="alert" className="mt-2 text-xs text-rose-600 dark:text-rose-300">{translate(language, 'matchmaking.connectionError')}</p>}
              </section>

              {/* Private room / friends */}
              <section aria-label={translate(language, 'battlePage.playWithFriends')}
                className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900/50 sm:p-5">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-100 text-sky-700 dark:bg-sky-400/10 dark:text-sky-300">
                    <User aria-hidden="true" className="h-5 w-5" />
                  </span>
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-600 dark:bg-white/10 dark:text-slate-300">
                    {translate(language, 'battlePage.private')}
                  </span>
                </div>
                <div className="mb-4">
                  <h4 className="text-base font-extrabold text-slate-900 dark:text-white">
                    {translate(language, 'battlePage.playWithFriends')}
                  </h4>
                  <p className="mt-1.5 text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {translate(language, 'battlePage.playWithFriendsDescription')}
                  </p>
                </div>
                <div className="mt-auto">
                  <PrivateRoomEntry controller={privateRooms} disabled={actionsBusy || !onlineAvailable} />
                </div>
              </section>

              {/* Training against computer */}
              <section aria-labelledby="training-battle-title"
                className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900/50 sm:p-5">
                <div className="flex items-start justify-between gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-400/10 dark:text-violet-300">
                    <Gamepad2 aria-hidden="true" className="h-5 w-5" />
                  </span>
                  <span className="rounded-full bg-violet-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-violet-700 dark:bg-violet-400/10 dark:text-violet-300">
                    Computer
                  </span>
                </div>
                <div className="mt-4">
                  <h4 id="training-battle-title" className="text-base font-extrabold text-slate-900 dark:text-white">
                    {translate(language, 'battlePage.trainingBattle')}
                  </h4>
                  <p className="mt-1.5 text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {translate(language, 'battlePage.trainingDescription')}
                  </p>
                </div>
                <div className="mt-4 space-y-2">
                  <label htmlFor="training-difficulty" className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                    {translate(language, 'battleUi.trainingDifficulty')}
                  </label>
                  <select id="training-difficulty" value={trainingDifficulty}
                    onChange={event => setTrainingDifficulty(event.target.value as TrainingDifficulty)}
                    disabled={actionsBusy}
                    className="min-h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-800 outline-none transition focus:border-violet-500 focus:ring-2 focus:ring-violet-500/20 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                    <option value="easy">{translate(language, 'practiceListPage.easy')}</option>
                    <option value="normal">{translate(language, 'practiceListPage.medium')}</option>
                    <option value="hard">{translate(language, 'practiceListPage.hard')}</option>
                  </select>
                </div>
                <button type="button" onClick={() => void startTrainingBattle(trainingDifficulty)}
                  disabled={actionsBusy || !profile}
                  className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-3 text-sm font-bold text-white transition hover:bg-violet-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 disabled:cursor-not-allowed disabled:opacity-50">
                  <Gamepad2 aria-hidden="true" className="h-4 w-4" />
                  {translate(language, 'battlePage.startTraining')}
                  <ArrowRight aria-hidden="true" className="h-4 w-4" />
                </button>
              </section>
            </div>
          </section>

          {/* 3. RANKING & HISTORY */}
          <section aria-labelledby="battle-records-title"
            className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900/50">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 dark:border-slate-700 sm:px-5">
              <div>
                <h3 id="battle-records-title" className="text-base font-extrabold text-slate-900 dark:text-white">
                  {translate(language, 'battlePage.recordsTitle')}
                </h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {translate(language, 'battlePage.recordsSubtitle')}
                </p>
              </div>
              <div className="flex w-full gap-2 sm:w-auto" role="group"
                aria-label={translate(language, 'battlePage.chooseRecords')}>
                {([
                  ['leaderboard', Trophy],
                  ['history', History],
                ] as const).map(([item, Icon]) => (
                  <button key={item} type="button" disabled={!onlineAvailable}
                    aria-pressed={records === item}
                    onClick={() => setRecords(current => current === item ? null : item)}
                    className={`inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-xl border px-4 py-2 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none ${
                      records === item
                        ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                    }`}>
                    <Icon aria-hidden="true" className="h-4 w-4" />
                    {translate(language, `battleUi.${item}`)}
                  </button>
                ))}
              </div>
            </div>
            {records ? (
              <div id="battle-records" className="p-3 sm:p-5">
                <BattleRecords key={records} mode={records} />
              </div>
            ) : (
              <p className="px-4 py-5 text-center text-xs text-slate-500 dark:text-slate-400">
                {translate(language, 'battlePage.selectRecordsHint')}
              </p>
            )}
          </section>

          {errorBox}

          {privateRoom?.state === 'completed' && (
            <PrivateRoomPanel key={privateRoom.room_id} room={privateRoom} controller={privateRooms} />
          )}

          {rooms.length > 0 && (
            <section className={`${panel} space-y-3 p-5`}>
              <h3 className={`font-bold ${strong}`}>{translate(language, 'privateRoom.legacyResume')}</h3>
              {rooms.map(room => (
                <div key={room.id} className={`${inner} flex items-center justify-between gap-3 p-3`}>
                  <p className={`text-sm ${strong}`}>{translate(language, 'ui.room', { id: room.id.slice(0, 8).toUpperCase() })}</p>
                  <button type="button" className={secondaryBtn} disabled={actionsBusy} onClick={() => {
                    setActiveRoom(room);
                    setStage(room.abandoning_user_id === profile?.id ? 'left' : 'waiting');
                  }}>
                    {translate(language, 'ui.resume')}
                  </button>
                </div>
              ))}
            </section>
          )}
        </div>
      </Layout>
    );
  }

  // ================= WAITING =================
  if (stage === 'waiting') {
    return (
      <Layout currentPage={currentPage} onNavigate={onNavigate} title={translate(language, 'ui.waitingOpponent')} subtitle={translate(language, 'battlePage.battle')}>
        <div className={`${panel} mx-auto max-w-md p-8 text-center`}>
          <div className="relative mx-auto mb-6 flex h-20 w-20 items-center justify-center">
            <span className="absolute inset-0 animate-ping rounded-full bg-violet-400/30 motion-reduce:animate-none" />
            <span className="relative flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-indigo-600">
              <Swords className="h-9 w-9 text-white" />
            </span>
          </div>
          <h2 className={`text-xl font-extrabold ${strong}`}>{translate(language, 'ui.room', { id: activeRoom?.id.slice(0, 8).toUpperCase() ?? '' })}</h2>
          <div className={`mt-4 flex flex-col gap-1.5 text-sm ${mute}`}>
            <p>{translate(language, 'ui.wagerLocked', { count: activeRoom?.wager_points.toLocaleString(locale) ?? 0 })}</p>
            <p>{translate(language, 'ui.roomRules', { count: activeRoom?.question_ids.length ?? 0, seconds: roomTimeLimit })}</p>
          </div>
          <p className={`mt-5 text-sm ${mute}`}>{translate(language, 'ui.keepOpen')}</p>
          <p className="mt-2 text-xs font-semibold text-amber-600 dark:text-amber-300">
            {translate(language, 'ui.roomExpiresAfter', { count: BATTLE_ROOM_TIMEOUT_MINUTES })}
          </p>
          {error && <p role="alert" className="mt-4 text-sm font-medium text-rose-500">{translateMessage(language, error)}</p>}
          <div className="mt-7 flex flex-col justify-center gap-3 sm:flex-row">
            <button type="button"
              onClick={() => {
                setActiveRoom(null);
                setStage('lobby');
                void loadRooms();
              }}
              disabled={loading}
              className={`${primaryBtn} ${noTapHighlight}`}
            >
              {translate(language, 'ui.checkRooms')}
            </button>
            {activeRoom?.status === 'waiting' && activeRoom.creator_id === profile?.id && (
              <button type="button" onClick={() => void cancelRoom()} disabled={loading} className={`${secondaryBtn} ${noTapHighlight}`}>
                {translate(language, 'ui.cancelRefund')}
              </button>
            )}
          </div>
        </div>
      </Layout>
    );
  }

  // ================= LEFT / REJOIN GRACE PERIOD =================
  if (stage === 'left') {
    const countdown = `${Math.floor(rejoinSecondsLeft / 60)}:${String(rejoinSecondsLeft % 60).padStart(2, '0')}`;
    return (
      <Layout currentPage={currentPage} onNavigate={onNavigate} title={translate(language, 'ui.battlePaused')} subtitle={translate(language, 'battlePage.battle')}>
        <div className={`${panel} mx-auto max-w-md p-8 text-center`}>
          <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-amber-100 text-amber-600 dark:bg-amber-400/10 dark:text-amber-300">
            <Timer className="h-8 w-8" />
          </div>
          <h2 className={`text-xl font-extrabold ${strong}`}>{translate(language, 'ui.rejoinBattleTitle')}</h2>
          <p className={`mt-3 text-sm leading-6 ${mute}`}>
            {translate(language, 'ui.rejoinBattleHelp', { count: 3 })}
          </p>
          {error && <p role="alert" className="mt-4 text-sm font-medium text-rose-500">{translateMessage(language, error)}</p>}
          <div className="mt-7 space-y-3">
            <button
              type="button"
              onClick={() => void rejoinBattle()}
              disabled={loading || rejoinSecondsLeft <= 0}
              className={`${primaryBtn} ${noTapHighlight} w-full py-3.5`}
            >
              <RotateCcw className="h-4 w-4" />
              {translate(language, 'ui.rejoinBattleCountdown', { time: countdown })}
            </button>
            <button
              type="button"
              onClick={() => setAbandonConfirmationOpen(true)}
              disabled={loading}
              className={`${noTapHighlight} inline-flex w-full items-center justify-center gap-2 rounded-full px-5 py-3 text-sm font-bold text-rose-600 ring-2 ring-rose-200 transition hover:bg-rose-50 disabled:opacity-40 dark:text-rose-300 dark:ring-rose-400/30 dark:hover:bg-rose-500/10`}
            >
              <XCircle className="h-4 w-4" />
              {translate(language, 'ui.abandonBattle')}
            </button>
          </div>
        </div>

        {abandonConfirmationOpen && createPortal(
          <div className={`fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-4 ${noTapHighlight}`} role="presentation">
            <div role="dialog" aria-modal="true" aria-labelledby="abandon-battle-title" className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl dark:bg-slate-900">
              <h2 id="abandon-battle-title" className="text-lg font-extrabold text-slate-900 dark:text-white">
                {translate(language, 'ui.abandonBattle')}
              </h2>
              <p className="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
                {translate(language, 'ui.abandonBattleWarning')}
              </p>
              <div className="mt-6 flex gap-3">
                <button type="button" onClick={() => setAbandonConfirmationOpen(false)} disabled={loading} className={`${secondaryBtn} flex-1`}>
                  {translate(language, 'ui.goBack')}
                </button>
                <button type="button" onClick={() => void confirmAbandonBattle()} disabled={loading} className="flex flex-1 items-center justify-center rounded-full bg-rose-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-rose-500 disabled:opacity-40">
                  {translate(language, 'ui.confirmAbandon')}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      </Layout>
    );
  }

  // ================= RESULT =================
  if (stage === 'result') {
    const won = activeRoom?.winner_id === profile?.id;
    const draw = activeRoom?.winner_id === null;
    const wagerPoints = activeRoom?.wager_points ?? 0;
    const pointsAdded = draw ? wagerPoints : won ? wagerPoints * 2 : 0;
    const pointsDeducted = draw || won ? 0 : wagerPoints;
    const totalQuestions = activeRoom?.question_ids.length ?? questions.length;
    const myCorrect = answers.filter(answer => answer.user_id === profile?.id && answer.is_correct).length;
    const title = won ? translate(language, 'ui.victory') : draw ? translate(language, 'ui.draw') : translate(language, 'ui.defeat');
    const subtitle = draw ? translate(language, 'ui.drawRefund') : won ? translate(language, 'ui.wonWager') : translate(language, 'ui.lostWager');
    const myName = profile?.name ?? translate(language, 'ui.you');
    const backToLobby = () => {
      setStage('lobby');
      setActiveRoom(null);
      setQuestions([]);
      setAnswers([]);
      setWaitingForOpponent(false);
      void loadRooms();
      void loadBalance();
    };
    const seconds = translate(language, 'ui.seconds', { count: roomTimeLimit });

    if (won) {
      return (
        <Layout currentPage={currentPage} onNavigate={onNavigate} title={translate(language, 'battlePage.battleResult')} subtitle={translate(language, 'battlePage.battle')}>
          <div className={`${panel} relative mx-auto max-w-md overflow-hidden p-6 text-center sm:p-8`}>
            {CONFETTI.map((piece, i) => (
              <span key={i} aria-hidden className={`absolute h-2.5 w-5 rounded-sm ${piece}`} />
            ))}
            <CrownIcon className="relative mx-auto h-14 w-14" />
            <h2 className={`relative mt-3 text-5xl font-black uppercase tracking-tight ${gradientText}`}>{title}</h2>
            <p className={`relative mt-3 text-sm ${mute}`}>{subtitle}</p>

            <div className={`${inner} relative mt-6 grid grid-cols-[1fr_auto_1fr] items-center gap-2 p-4`}>
              <PlayerCard name={myName} score={playerScore} avatarUrl={profile?.avatar_url} crown highlight stacked />
              <span className="text-lg font-black text-indigo-400">{translate(language, 'ui.versus')}</span>
              <PlayerCard name={opponentName} score={opponentScore} avatarUrl={opponentAvatarUrl} stacked />
            </div>

            <div className={`${inner} relative mt-3 grid grid-cols-3 divide-x divide-indigo-100 py-3 dark:divide-indigo-300/15`}>
              <Stat icon={CheckCircle} tint="text-emerald-500" label={translate(language, 'ui.battleCorrect')} value={`${myCorrect}/${totalQuestions}`} />
              <Stat icon={Timer} tint="text-indigo-400" label={translate(language, 'ui.perQuestion')} value={seconds} />
              <Stat
                icon={Flame}
                tint="text-orange-500"
                label={translate(language, 'ui.pointsAdded')}
                value={formatCoinAmount(language, pointsAdded, true)}
              />
            </div>

            <p className={`relative mt-4 text-xs font-medium ${mute}`}>{translate(language, 'ui.balance', { count: (balance ?? 0).toLocaleString(locale) })}</p>
            <div className="relative mt-4 grid grid-cols-2 gap-3">
              <button type="button" onClick={backToLobby} className={`${noTapHighlight} inline-flex items-center justify-center gap-2 rounded-full bg-transparent px-4 py-3.5 text-sm font-bold text-indigo-600 ring-2 ring-indigo-300 transition hover:bg-indigo-50 focus:outline-none focus-visible:ring-violet-500 dark:text-indigo-200 dark:ring-indigo-400/40 dark:hover:bg-white/5`}>
                <ArrowLeft className="h-4 w-4" />
                {translate(language, 'ui.backLobby')}
              </button>
            </div>
            {error && <p role="alert" className="relative mt-3 text-sm font-medium text-rose-500">{translateMessage(language, error)}</p>}
          </div>
        </Layout>
      );
    }

    return (
      <Layout currentPage={currentPage} onNavigate={onNavigate} title={translate(language, 'battlePage.battleResult')} subtitle={translate(language, 'battlePage.battle')}>
        <div className="mx-auto max-w-xl space-y-4 text-center">
          <svg viewBox="0 0 160 120" aria-hidden className="mx-auto h-32 w-40 text-indigo-400">
            <rect x="26" y="20" width="62" height="72" rx="8" transform="rotate(-9 57 56)" fill="currentColor" opacity=".35" />
            <rect x="52" y="36" width="76" height="74" rx="10" fill="currentColor" opacity=".75" />
            <path d="M74 62l10 10m0-10L74 72M98 62l10 10m0-10L98 72" stroke="#1e1b4b" strokeWidth="4" strokeLinecap="round" />
            <path d="M82 92q12-9 24 0" stroke="#1e1b4b" strokeWidth="4" strokeLinecap="round" fill="none" />
            <path d="M118 18v14M126 20v12" stroke="currentColor" strokeWidth="3" strokeLinecap="round" opacity=".5" />
          </svg>
          <div>
            <h2 className={`text-5xl font-black uppercase tracking-tight ${gradientText}`}>{title}</h2>
            <p className={`mx-auto mt-3 max-w-sm text-sm leading-relaxed ${mute}`}>{subtitle}</p>
          </div>

          <div className={`${inner} grid grid-cols-[1fr_auto_1fr] items-center gap-2 p-4`}>
            <PlayerCard name={myName} score={playerScore} avatarUrl={profile?.avatar_url} highlight={draw} stacked />
            <span className="text-lg font-black text-indigo-400">{translate(language, 'ui.versus')}</span>
            <PlayerCard name={opponentName} score={opponentScore} avatarUrl={opponentAvatarUrl} crown={!draw} highlight stacked smallCrown />
          </div>

          <div className={`${panel} grid grid-cols-3 divide-x divide-indigo-100 py-4 dark:divide-indigo-400/15`}>
            <Stat icon={ListChecks} tint="text-indigo-400" label={translate(language, 'ui.questions')} value={`${totalQuestions}`} />
            <Stat icon={Timer} tint="text-indigo-400" label={translate(language, 'ui.perQuestion')} value={seconds} />
            <Stat
              icon={Coins}
              tint="text-amber-500"
              label={translate(language, draw ? 'ui.pointsAdded' : 'ui.pointsDeducted')}
              value={formatCoinAmount(language, draw ? pointsAdded : -pointsDeducted, true)}
            />
          </div>

          <div className={`${panel} flex items-center gap-4 p-4 text-left`}>
            <Lightbulb className="h-8 w-8 shrink-0 text-amber-400" />
            <p className={`text-sm ${mute}`}>{translate(language, 'battlePage.reviewMissed')}</p>
          </div>

          <p className={`text-xs font-medium ${mute}`}>{translate(language, 'ui.balance', { count: (balance ?? 0).toLocaleString(locale) })}</p>
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={backToLobby} className={`${noTapHighlight} inline-flex items-center justify-center gap-2 rounded-full bg-transparent px-6 py-3.5 text-sm font-bold text-indigo-600 ring-2 ring-indigo-300 transition hover:bg-indigo-50 focus:outline-none focus-visible:ring-violet-500 dark:text-indigo-200 dark:ring-indigo-400/40 dark:hover:bg-white/5`}>
              <ArrowLeft className="h-4 w-4" />
              {translate(language, 'ui.backLobby')}
            </button>
          </div>
          {error && <p role="alert" className="text-sm font-medium text-rose-500">{translateMessage(language, error)}</p>}
        </div>
      </Layout>
    );
  }

  // ================= BATTLE =================
  return (
    <Layout currentPage={currentPage} onNavigate={onNavigate} title={translate(language, 'battlePage.battleInProgress')} subtitle={translate(language, 'battlePage.battle')}>
      <div className="mx-auto max-w-2xl space-y-4">
        {errorBox}

        {activeRoom?.abandoning_user_id === opponentId && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-center text-sm font-semibold text-amber-800 dark:border-amber-400/20 dark:bg-amber-400/10 dark:text-amber-200">
            {translate(language, 'ui.opponentLeftBattle', {
              time: `${Math.floor(rejoinSecondsLeft / 60)}:${String(rejoinSecondsLeft % 60).padStart(2, '0')}`,
            })}
          </div>
        )}

        {!waitingForOpponent && opponentFinished && myAnswerCount < (activeRoom?.question_ids.length ?? 0) && (
          <div role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-center text-sm font-semibold text-emerald-800 dark:border-emerald-400/20 dark:bg-emerald-400/10 dark:text-emerald-200">
            {translate(language, 'ui.opponentFinished')}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setLeaveConfirmationOpen(true)}
            disabled={loading || activeRoom?.abandoning_user_id === opponentId}
            className={`${noTapHighlight} inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-bold text-rose-600 ring-1 ring-rose-200 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40 dark:text-rose-300 dark:ring-rose-400/30 dark:hover:bg-rose-500/10`}
          >
            <ArrowLeft className="h-4 w-4" />
            {translate(language, 'ui.leaveBattle')}
          </button>
        </div>

        <BattleScoreboard playerName={profile?.name ?? translate(language, 'ui.you')} opponentName={opponentName}
          playerScore={playerScore} opponentScore={opponentScore} secondsLeft={timeLeft} roundSeconds={roomTimeLimit}
          questionNumber={currentIndex + 1} questionCount={questions.length} />

        {waitingForOpponent ? (
          <div className={`${panel} p-10 text-center`}>
            {opponentFinished ? (
              <CheckCircle className="mx-auto mb-4 h-8 w-8 text-emerald-500" />
            ) : (
              <RefreshCw className="mx-auto mb-4 h-8 w-8 animate-spin text-violet-500 motion-reduce:animate-none" />
            )}
            <h2 className={`text-xl font-extrabold ${strong}`}>
              {opponentFinished
                ? translate(language, 'ui.bothFinished')
                : translate(language, 'ui.youFinishedWaiting')}
            </h2>
            <p className={`mt-2 text-sm ${mute}`}>{translate(language, 'ui.settleHelp')}</p>
          </div>
        ) : (
          <BattleRoundQuestion question={question} choices={choices} questionNumber={currentIndex + 1}
            selectedChoiceId={selectedChoiceId} locked={answered} revealed={answered}
            onAnswer={choiceId => void handleAnswer(choiceId)} />
        )}
      </div>

      {leaveConfirmationOpen && createPortal(
        <div className={`fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-4 ${noTapHighlight}`} role="presentation">
          <div role="dialog" aria-modal="true" aria-labelledby="leave-battle-title" className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl dark:bg-slate-900">
            <h2 id="leave-battle-title" className="text-lg font-extrabold text-slate-900 dark:text-white">
              {translate(language, 'ui.leaveBattle')}
            </h2>
            <p className="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {translate(language, 'ui.leaveBattleWarning', { count: 3 })}
            </p>
            <div className="mt-6 flex gap-3">
              <button type="button" onClick={() => setLeaveConfirmationOpen(false)} disabled={loading} className={`${secondaryBtn} flex-1`}>
                {translate(language, 'ui.continueBattle')}
              </button>
              <button type="button" onClick={() => void confirmLeaveBattle()} disabled={loading} className="flex flex-1 items-center justify-center rounded-full bg-amber-500 px-4 py-2.5 text-sm font-bold text-white hover:bg-amber-400 disabled:opacity-40">
                {translate(language, 'ui.confirmLeave')}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </Layout>
  );
}
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
<<<<<<< Updated upstream
import { ArrowLeft, ArrowRight, CheckCircle, Coins, Flame, Lightbulb, ListChecks, Play, RefreshCw, RotateCcw, Swords, Tag, Timer, Trophy, User, Users, X, XCircle, Zap } from 'lucide-react';
=======
import {   Lightbulb,ArrowLeft, ArrowRight, CheckCircle, ChevronDown, ChevronUp, Coins, Flame, Gamepad2, History, ListChecks, RefreshCw, RotateCcw, Swords, Timer, Trophy, User, XCircle } from 'lucide-react';
import BattlePlayerRank from '../components/BattlePlayerRank';
import BattleRecords from '../components/BattleRecords';
import { BattleRoundQuestion, BattleScoreboard } from '../components/BattleRound';
import BattleSoundButton from '../components/BattleSoundButton';
import PrivateRoomEntry from '../components/PrivateRoomEntry';
import PrivateRoomPanel, { PrivateRematchControls } from '../components/PrivateRoomPanel';
import { RankedOfferDetails } from '../components/RankedOfferPanel';
import RankedSearchPanel from '../components/RankedSearchPanel';
>>>>>>> Stashed changes
import Layout from '../components/Layout';
import { supabase, isSupabaseEnabled } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { translateMessage, translate, languageLocales } from '../i18n';
import { AnswerChoice, BattleRoom, Page, Question } from '../types';
import { AnswerChoiceContent, QuestionImage } from '../components/QuestionMedia';
import {
  abandonActiveBattleRoom,
  BATTLE_REJOIN_GRACE_SECONDS,
  BATTLE_ROOM_TIMEOUT_MINUTES,
  cancelOnlineBattleRoom,
  cancelOnlineBattleMatchmaking,
  completeOnlineBattleRoom,
  createOnlineBattleRoom,
  expireAbandonedBattleRooms,
  expireStaleBattleRooms,
  findOnlineBattleMatch,
  getPointBalance,
  joinOnlineBattleRoom,
  leaveActiveBattleRoom,
  rejoinActiveBattleRoom,
  submitOnlineBattleAnswer,
} from '../lib/points';
import { fetchBattleRankings, type BattleRankingRow } from '../lib/battleRanking';
import { loadQuestionCatalog, loadQuestionsByIds } from '../lib/practice';
import { notifyPracticeProgressChanged } from '../lib/practiceProgressEvents';
import { getErrorMessage } from '../lib/errorHandling';

interface BattlePageProps {
  currentPage: Page;
  onNavigate: (page: Page) => void;
}

const DEFAULT_BATTLE_QUESTIONS = 5;
const DEFAULT_TIME_PER_QUESTION = 30;
const DEFAULT_WAGER_POINTS = 50;
const QUICK_MATCH_WAIT_MS = 10_000;
// The database uses an integer for the winner's payout (twice the stake).
const MAX_BATTLE_STAKE = 1_073_741_823;

type BattleStage = 'lobby' | 'matchmaking' | 'waiting' | 'battle' | 'left' | 'result';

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

// Strings for the join by code card and 1 vs 1 title.
const LOCAL_TEXT: Record<string, { joinTitle: string; joinHelp: string; codePlaceholder: string; joinBtn: string; codeNotFound: string; replay: string; playNext: string; hint: string; oneVsOne: string; close: string }> = {
  vi: { joinTitle: 'Tham gia phòng đấu', joinHelp: 'Nhập mã phòng để tham gia trận đấu của người khác.', codePlaceholder: 'Nhập mã phòng...', joinBtn: 'Tham gia', codeNotFound: 'Không tìm thấy phòng với mã này.', replay: 'Chơi lại', playNext: 'Chơi tiếp', hint: 'Hãy ôn lại các câu hỏi chưa đúng rồi thử lại nhé!', oneVsOne: 'Đấu 1 vs 1', close: 'Đóng' },
  en: { joinTitle: 'Join a battle room', joinHelp: "Enter a room code to join someone else's battle.", codePlaceholder: 'Enter room code...', joinBtn: 'Join', codeNotFound: 'No room found with this code.', replay: 'Play again', playNext: 'Play next', hint: 'Review the questions you missed and try again!', oneVsOne: '1 vs 1 Battle', close: 'Close' },
  ja: { joinTitle: 'ルームに参加', joinHelp: 'ルームコードを入力して対戦に参加しましょう。', codePlaceholder: 'ルームコードを入力...', joinBtn: '参加', codeNotFound: 'このコードのルームが見つかりません。', replay: 'もう一度', playNext: '続ける', hint: '間違えた問題を復習して、もう一度挑戦しよう！', oneVsOne: '1 対 1 バトル', close: '閉じる' },
};

const LOBBY_TEXT: Record<string, { duelSub: string; joinSub: string }> = {
  vi: { duelSub: 'Đấu kinh điển', joinSub: 'Nhập mã phòng' },
  en: { duelSub: 'Classic Duel', joinSub: 'Enter room code' },
  ja: { duelSub: 'クラシック対戦', joinSub: 'コードで参加' },
};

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

export default function BattlePage({ currentPage, onNavigate }: BattlePageProps) {
  const { profile } = useAuth();
  const { language } = useLanguage();
  const [stage, setStage] = useState<BattleStage>('lobby');
  const [rooms, setRooms] = useState<BattleRoom[]>([]);
  const [activeRoom, setActiveRoom] = useState<BattleRoom | null>(null);
  const [systemBattle, setSystemBattle] = useState(false);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [answers, setAnswers] = useState<BattleAnswerRow[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedChoiceId, setSelectedChoiceId] = useState<string | null>(null);
  const [answered, setAnswered] = useState(false);
  const [timeLeft, setTimeLeft] = useState(DEFAULT_TIME_PER_QUESTION);
<<<<<<< Updated upstream
  const [questionCount, setQuestionCount] = useState(DEFAULT_BATTLE_QUESTIONS);
  const [secondsPerQuestion, setSecondsPerQuestion] = useState(DEFAULT_TIME_PER_QUESTION);
  const [wagerPoints, setWagerPoints] = useState(DEFAULT_WAGER_POINTS);
  const [balance, setBalance] = useState(0);
=======
  const [balance, setBalance] = useState<number | null>(null);
  const [isPlayerInfoExpanded, setIsPlayerInfoExpanded] = useState(false);
>>>>>>> Stashed changes
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [waitingForOpponent, setWaitingForOpponent] = useState(false);
  const [profileNames, setProfileNames] = useState<Record<string, string>>({});
  const [profileAvatars, setProfileAvatars] = useState<Record<string, string | null>>({});
  const [rankings, setRankings] = useState<BattleRankingRow[]>([]);
  const [rankingLoading, setRankingLoading] = useState(isSupabaseEnabled);
  const [rankingError, setRankingError] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [onlineUserCount, setOnlineUserCount] = useState<number | null>(null);
  const [leaveConfirmationOpen, setLeaveConfirmationOpen] = useState(false);
  const [abandonConfirmationOpen, setAbandonConfirmationOpen] = useState(false);
  const [rejoinSecondsLeft, setRejoinSecondsLeft] = useState(BATTLE_REJOIN_GRACE_SECONDS);
  const [setupOpen, setSetupOpen] = useState<'create' | 'join' | null>(null);

  const submittingAnswer = useRef(false);
  const completingBattle = useRef(false);
  const refreshingRoom = useRef(false);
  const creatingRoom = useRef(false);
  const quickMatching = useRef(false);
  const cancellingMatch = useRef(false);
  const matchPoll = useRef<Promise<BattleRoom | null> | null>(null);
  const startSystemBattleRef = useRef<(count: number, seconds: number, wager: number) => Promise<void>>(async () => {});
  const matchmakingStartedAt = useRef<number | null>(null);
  const startingSystemBattle = useRef(false);
  const cancellingRoom = useRef(false);
  const advanceTimer = useRef<number | undefined>(undefined);
  const activeRoomId = activeRoom?.id;
  const currentRoomId = useRef(activeRoomId);
  currentRoomId.current = activeRoomId;

  useEffect(() => () => {
    currentRoomId.current = undefined;
    window.clearTimeout(advanceTimer.current);
  }, []);

  // Lock background scroll while the setup modal is open.
  useEffect(() => {
    if (!setupOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [setupOpen]);

  const isCreator = activeRoom?.creator_id === profile?.id;
  const activeCreatorId = activeRoom?.creator_id;
  const activeOpponentId = activeRoom?.opponent_id;
  const opponentId = isCreator ? activeRoom?.opponent_id : activeRoom?.creator_id;
  const opponentName = systemBattle
    ? language === 'vi' ? 'Máy' : language === 'ja' ? 'コンピューター' : 'Computer'
    : opponentId ? profileNames[opponentId] ?? translate(language, 'ui.opponent') : translate(language, 'ui.opponent');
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
  const selectedCorrect = answered && choices.find(choice => choice.id === selectedChoiceId)?.is_correct;
  const roomTimeLimit = activeRoom?.time_per_question_seconds ?? DEFAULT_TIME_PER_QUESTION;
  const timePct = (timeLeft / roomTimeLimit) * 100;
  const quickMatchWager = DEFAULT_WAGER_POINTS;
  const isValidWager = Number.isInteger(wagerPoints) && wagerPoints >= 0 && wagerPoints <= balance;
  const hasInsufficientWagerBalance = Number.isFinite(wagerPoints) && wagerPoints > balance;
  const isValidQuickMatchWager = balance >= quickMatchWager && quickMatchWager <= MAX_BATTLE_STAKE;

  const loadBalance = useCallback(async () => {
    if (!profile) return;
    try {
      const points = await getPointBalance(profile.id);
      setBalance(points.balance);
    } catch (balanceError) {
      setError(balanceError instanceof Error ? balanceError.message : 'Unable to load points.');
    }
  }, [profile]);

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

  const openMatchedRoom = useCallback((room: BattleRoom) => {
    matchmakingStartedAt.current = null;
    setSystemBattle(false);
    setActiveRoom(room);
    setQuestions([]);
    setAnswers([]);
    setSetupOpen(null);
    setStage('waiting');
    void loadProfileNames([room.creator_id, room.opponent_id]);
    void loadBalance();
  }, [loadBalance, loadProfileNames]);

  const loadRooms = useCallback(async () => {
    if (!isSupabaseEnabled) return;
    try {
      await expireStaleBattleRooms();
    } catch (expirationError) {
      setError(expirationError instanceof Error ? expirationError.message : 'Unable to expire old battle rooms.');
      return;
    }
    const { data, error: roomError } = await supabase
      .from('battle_rooms')
      .select('*')
      .or(profile?.id
        ? `status.eq.waiting,and(status.eq.active,creator_id.eq.${profile.id}),and(status.eq.active,opponent_id.eq.${profile.id})`
        : 'status.eq.waiting')
      .order('created_at', { ascending: false })
      .limit(10);
    if (roomError) {
      setError(roomError.message);
      return;
    }
    const availableRooms = (data ?? []) as BattleRoom[];
    setRooms(availableRooms);
    void loadProfileNames(availableRooms.map(room => room.creator_id));
    const creatorRoom = availableRooms.find(room => (
      room.status === 'active'
      && room.creator_id === profile?.id
      && Boolean(room.opponent_id)
    ));
    if (stage === 'lobby' && creatorRoom) {
      setActiveRoom(creatorRoom);
      setStage(creatorRoom.abandoning_user_id === profile?.id ? 'left' : 'waiting');
    }
  }, [loadProfileNames, profile?.id, stage]);

  const loadRankings = useCallback(async () => {
    if (!isSupabaseEnabled) return;
    setRankingLoading(true);
    setRankingError('');
    try {
      setRankings(await fetchBattleRankings());
    } catch (rankingLoadError) {
      setRankingError(rankingLoadError instanceof Error
        ? rankingLoadError.message
        : 'Unable to load battle rankings.');
    } finally {
      setRankingLoading(false);
    }
  }, []);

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
        void loadRankings();
      }
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : 'Unable to refresh battle room.');
    } finally {
      refreshingRoom.current = false;
    }
  }, [activeRoomId, loadBalance, loadProfileNames, loadQuestionsForRoom, loadRankings, loadRoomAnswers, loadRooms, profile?.id, stage]);

  const refreshRoomRef = useRef(refreshActiveRoom);
  refreshRoomRef.current = refreshActiveRoom;

  useEffect(() => {
    void loadRooms();
    void loadBalance();
    void loadRankings();
  }, [loadBalance, loadRankings, loadRooms]);

  useEffect(() => {
    if (!isSupabaseEnabled || !profile?.id) {
      setOnlineUserCount(null);
      return;
    }

    const presenceChannel = supabase.channel('battle-online-users', {
      config: { presence: { key: profile.id } },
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
            user_id: profile.id,
            online_at: new Date().toISOString(),
          });
        }
      });

    return () => {
      void presenceChannel.untrack();
      void supabase.removeChannel(presenceChannel);
    };
  }, [profile?.id]);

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
    if (!isSupabaseEnabled || !activeRoomId || systemBattle) return;
    const refresh = () => { void refreshRoomRef.current(); };
    refresh();
    const interval = window.setInterval(refresh, 2500);
    const channel = supabase
      .channel(`battle-room-${activeRoomId}`)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'battle_rooms', filter: `id=eq.${activeRoomId}`,
      }, refresh)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'battle_answers', filter: `room_id=eq.${activeRoomId}`,
      }, refresh)
      .subscribe();
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(advanceTimer.current);
      void supabase.removeChannel(channel);
    };
  }, [activeRoomId, systemBattle]);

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
    if (stage !== 'lobby') return;
    const interval = window.setInterval(() => { void loadRooms(); }, 5000);
    return () => window.clearInterval(interval);
  }, [loadRooms, stage]);

  useEffect(() => {
    if (stage !== 'matchmaking' || !profile?.id || !isSupabaseEnabled) return;
    let cancelled = false;

    const checkForMatch = async () => {
      if (matchPoll.current || cancellingMatch.current || startingSystemBattle.current) return;
      const request = findOnlineBattleMatch(quickMatchWager, DEFAULT_BATTLE_QUESTIONS, DEFAULT_TIME_PER_QUESTION);
      matchPoll.current = request;
      try {
        const room = await request;
        if (!cancelled && !cancellingMatch.current && room) openMatchedRoom(room);
      } catch (matchError) {
        if (!cancelled && !cancellingMatch.current) {
          setError(getErrorMessage(matchError, 'Unable to find an opponent. Please try again.'));
          setStage('lobby');
        }
      } finally {
        matchPoll.current = null;
      }
    };

    const interval = window.setInterval(() => {
      if (matchmakingStartedAt.current !== null
        && Date.now() - matchmakingStartedAt.current >= QUICK_MATCH_WAIT_MS
        && !matchPoll.current && !startingSystemBattle.current && !cancellingMatch.current) {
        startingSystemBattle.current = true;
        void (async () => {
          try {
            const matchedRoom = await cancelOnlineBattleMatchmaking();
            if (cancelled || cancellingMatch.current) {
              if (matchedRoom) openMatchedRoom(matchedRoom);
              return;
            }
            if (matchedRoom) {
              openMatchedRoom(matchedRoom);
              return;
            }
            await startSystemBattleRef.current(DEFAULT_BATTLE_QUESTIONS, DEFAULT_TIME_PER_QUESTION, quickMatchWager);
          } catch (fallbackError) {
            if (!cancelled) {
              setError(getErrorMessage(fallbackError, 'Unable to start a battle. Please try again.'));
              setStage('lobby');
            }
          } finally {
            startingSystemBattle.current = false;
          }
        })();
      }
      void checkForMatch();
    }, 500);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [openMatchedRoom, profile?.id, quickMatchWager, stage]);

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
      void loadRankings();
    } catch (completionError) {
      setWaitingForOpponent(true);
      setError(completionError instanceof Error ? completionError.message : 'Unable to settle battle. Retrying...');
    } finally {
      completingBattle.current = false;
    }
  }, [loadBalance, loadRankings, profile]);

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

  async function createRoom(override?: { count: number; seconds: number; wager?: number }) {
    if (!profile || creatingRoom.current) return;
    const roomWager = override?.wager ?? wagerPoints;
    const roomCount = override?.count ?? questionCount;
    const roomSeconds = override?.seconds ?? secondsPerQuestion;
    if (roomWager > balance) {
      setError(translate(language, 'ui.insufficientPoints'));
      return;
    }
    if (!isSupabaseEnabled) {
      setError('Online battle rooms require Supabase to be enabled.');
      return;
    }

    creatingRoom.current = true;
    setLoading(true);
    setError('');
    try {
      const room = await createOnlineBattleRoom(roomWager, roomCount, roomSeconds);
      setSystemBattle(false);
      setActiveRoom(room);
      void loadProfileNames([room.creator_id]);
      setQuestions([]);
      setAnswers([]);
      setSetupOpen(null);
      setStage('waiting');
      await loadBalance();
      await loadRooms();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Unable to create battle room.');
    } finally {
      creatingRoom.current = false;
      setLoading(false);
    }
  }

  async function quickMatch() {
    if (!profile || quickMatching.current || loading) return;
    if (!isValidQuickMatchWager) return;
    if (!isSupabaseEnabled) {
      setError(translate(language, 'ui.onlineRequired'));
      return;
    }
    quickMatching.current = true;
    setLoading(true);
    setError('');
    try {
      const room = await findOnlineBattleMatch(
        quickMatchWager,
        DEFAULT_BATTLE_QUESTIONS,
        DEFAULT_TIME_PER_QUESTION,
      );
      if (room) openMatchedRoom(room);
      else {
        matchmakingStartedAt.current = Date.now();
        setStage('matchmaking');
      }
    } catch (matchError) {
      setError(getErrorMessage(matchError, 'Unable to find an opponent. Please try again.'));
    } finally {
      quickMatching.current = false;
      setLoading(false);
    }
  }

  async function startSystemBattle(count: number, seconds: number, wager: number) {
    if (!profile) return;
    setLoading(true);
    setError('');
    try {
      const catalog = await loadQuestionCatalog();
      const shuffled = [...catalog].sort(() => Math.random() - 0.5);
      const selectedQuestions = shuffled.slice(0, count);
      if (selectedQuestions.length < count) throw new Error('Not enough questions are available for this battle.');
      const ids = selectedQuestions.map(item => item.id);
      const room: BattleRoom = {
        id: `system-${Date.now()}`,
        creator_id: profile.id,
        opponent_id: 'system-opponent',
        subject_id: null,
        status: 'active',
        creator_score: 0,
        opponent_score: 0,
        wager_points: wager,
        question_ids: ids,
        time_per_question_seconds: seconds,
        winner_id: null,
        created_at: new Date().toISOString(),
        started_at: new Date().toISOString(),
        completed_at: null,
      };
      setSystemBattle(true);
      setActiveRoom(room);
      setQuestions(selectedQuestions);
      setAnswers([]);
      setCurrentIndex(0);
      setSelectedChoiceId(null);
      setAnswered(false);
      setWaitingForOpponent(false);
      setTimeLeft(seconds);
      setStage('battle');
    } catch (startError) {
      setError(getErrorMessage(startError, 'Unable to start a battle against the system.'));
      setStage('lobby');
    } finally {
      setLoading(false);
    }
  }

  startSystemBattleRef.current = startSystemBattle;

  async function cancelMatchmaking() {
    if (loading || cancellingMatch.current) return;
    cancellingMatch.current = true;
    matchmakingStartedAt.current = null;
    setLoading(true);
    setError('');
    try {
      // Let a pending poll finish before removing the queue entry.
      await matchPoll.current?.catch(() => null);
      const matchedRoom = await cancelOnlineBattleMatchmaking();
      if (matchedRoom) openMatchedRoom(matchedRoom);
      else {
        setStage('lobby');
        await loadBalance();
      }
    } catch (cancelError) {
      setError(getErrorMessage(cancelError, 'Unable to cancel matchmaking.'));
    } finally {
      cancellingMatch.current = false;
      setLoading(false);
    }
  }

  async function joinRoom(roomId: string) {
    const selectedRoom = rooms.find(room => room.id === roomId);
    if (selectedRoom && selectedRoom.wager_points > balance) {
      setError(translate(language, 'ui.insufficientPoints'));
      return;
    }
    setLoading(true);
    setError('');
    try {
      const room = await joinOnlineBattleRoom(roomId);
      setSystemBattle(false);
      setActiveRoom(room);
      setSetupOpen(null);
      setStage('waiting');
      await loadBalance();
    } catch (joinError) {
      setError(joinError instanceof Error ? joinError.message : 'Unable to join battle room.');
    } finally {
      setLoading(false);
    }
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
    if (systemBattle) {
      window.clearTimeout(advanceTimer.current);
      setLeaveConfirmationOpen(false);
      setSystemBattle(false);
      setActiveRoom(null);
      setQuestions([]);
      setAnswers([]);
      setWaitingForOpponent(false);
      setStage('lobby');
      return;
    }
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
        void loadRankings();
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
      void loadRankings();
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
      if (systemBattle) {
        const answerChoices = question.answer_choices ?? [];
        const playerCorrect = Boolean(answerChoices.find(choice => choice.id === choiceId)?.is_correct);
        const botAnswersCorrectly = Math.random() < 0.65;
        const correctChoice = answerChoices.find(choice => choice.is_correct);
        const wrongChoices = answerChoices.filter(choice => !choice.is_correct);
        const botChoice = botAnswersCorrectly
          ? correctChoice?.id ?? null
          : wrongChoices[Math.floor(Math.random() * wrongChoices.length)]?.id ?? null;
        const playerId = profile?.id ?? activeRoom.creator_id;
        const botId = activeRoom.opponent_id ?? 'system-opponent';
        const playerAnswer: BattleAnswerRow = {
          user_id: playerId,
          question_id: question.id,
          selected_choice_id: choiceId,
          is_correct: playerCorrect,
        };
        const botAnswer: BattleAnswerRow = {
          user_id: botId,
          question_id: question.id,
          selected_choice_id: botChoice,
          is_correct: Boolean(botAnswersCorrectly && correctChoice),
        };
        const nextCreatorScore = activeRoom.creator_score + Number(playerCorrect);
        const nextOpponentScore = activeRoom.opponent_score + Number(botAnswer.is_correct);
        const isLastQuestion = currentIndex + 1 >= questions.length;
        const nextRoom: BattleRoom = {
          ...activeRoom,
          creator_score: nextCreatorScore,
          opponent_score: nextOpponentScore,
          status: isLastQuestion ? 'completed' : 'active',
          winner_id: isLastQuestion
            ? nextCreatorScore === nextOpponentScore ? null : nextCreatorScore > nextOpponentScore ? activeRoom.creator_id : botId
            : null,
        };
        setActiveRoom(nextRoom);
        setAnswers(current => [...current, playerAnswer, botAnswer]);
        advanceTimer.current = window.setTimeout(() => {
          if (currentRoomId.current !== activeRoom.id) return;
          if (isLastQuestion) {
            setStage('result');
          } else {
            setCurrentIndex(currentIndex + 1);
            setSelectedChoiceId(null);
            setAnswered(false);
            setTimeLeft(roomTimeLimit);
          }
        }, 1000);
        return;
      }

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
  }, [activeRoom, answered, currentIndex, loadRoomAnswers, profile?.id, question, questions.length, resetQuestionState, roomTimeLimit, systemBattle]);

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
  const localText = LOCAL_TEXT[language as string] ?? LOCAL_TEXT.en;
  const lobbyText = LOBBY_TEXT[language as string] ?? LOBBY_TEXT.en;
  const canCreateRoom = !loading && isSupabaseEnabled && isValidWager
    && Number.isInteger(questionCount) && questionCount >= 1 && questionCount <= 20
    && Number.isInteger(secondsPerQuestion) && secondsPerQuestion >= 5 && secondsPerQuestion <= 300;

  function openSetup(kind: 'create' | 'join') {
    setSetupOpen(kind);
    setError('');
  }

  function joinByCode() {
    const code = joinCode.trim().replace(/^#/, '').toLowerCase();
    if (!code) return;
    const target = rooms.find(room => room.id.toLowerCase().startsWith(code));
    if (!target) {
      setError(localText.codeNotFound);
      return;
    }
    if (target.creator_id === profile?.id || target.opponent_id === profile?.id) {
      setActiveRoom(target);
      setSetupOpen(null);
      setStage('waiting');
      return;
    }
    void joinRoom(target.id);
  }

  const errorBox = error && (
    <div role="alert" className="rounded-2xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700 ring-1 ring-rose-100 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20">
      {translateMessage(language, error)}
    </div>
  );

  const settingRows = [
    { icon: ListChecks, label: translate(language, 'ui.battleCount'), value: questionCount, set: setQuestionCount, min: 1, max: 20, suffix: '' },
    { icon: Timer, label: translate(language, 'ui.battleSeconds'), value: secondsPerQuestion, set: setSecondsPerQuestion, min: 5, max: 300, suffix: '' },
    { icon: Coins, label: translate(language, 'ui.wager'), value: wagerPoints, set: setWagerPoints, min: 0, max: Math.max(balance, 0), suffix: '' },
  ];

  // ================= LOBBY =================
  if (stage === 'lobby') {
<<<<<<< Updated upstream
    return (
      <Layout currentPage={currentPage} onNavigate={onNavigate} title={translate(language, 'battlePage.battle')} subtitle={translate(language, 'battlePage.studyMenu')}>
        <div className="mx-auto max-w-3xl space-y-4">
          {/* MABI logo */}
          <div className="flex justify-center">
            <img
              src="/manabi-battle.logo.png"
              alt="MABI"
              draggable={false}
              className="h-52 w-auto max-w-full select-none object-contain sm:h-64"
            />
          </div>

          {/* Mode tiles */}
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              aria-pressed={setupOpen === 'create'}
              onClick={() => openSetup('create')}
              className={`${noTapHighlight} relative flex h-44 flex-col items-center justify-between overflow-hidden rounded-3xl bg-gradient-to-b from-amber-300 to-orange-400 p-4 text-amber-950 shadow-[0_6px_0_0_rgba(194,120,3,0.55)] transition active:translate-y-0.5 active:shadow-[0_3px_0_0_rgba(194,120,3,0.55)] focus:outline-none focus-visible:ring-4 focus-visible:ring-white ${setupOpen === 'create' ? 'ring-4 ring-white/90 dark:ring-white/70' : ''}`}
            >
              <Swords aria-hidden className="pointer-events-none absolute -right-3 -top-3 h-24 w-24 rotate-12 text-white/25" />
              <span className="relative flex h-16 w-16 items-center justify-center rounded-2xl bg-white/80 shadow">
                <Swords className="h-9 w-9 text-orange-500" />
              </span>
              <span className="relative text-2xl font-black uppercase leading-none tracking-tight">{localText.oneVsOne}</span>
              <span className="relative inline-flex items-center gap-1.5 rounded-full bg-white/85 px-3 py-1 text-[11px] font-bold text-orange-700">
                <ArrowRight className="h-3.5 w-3.5" />
                {lobbyText.duelSub}
              </span>
            </button>

            <button
              type="button"
              aria-pressed={setupOpen === 'join'}
              onClick={() => openSetup('join')}
              className={`${noTapHighlight} relative flex h-44 flex-col items-center justify-between overflow-hidden rounded-3xl bg-gradient-to-b from-emerald-400 to-emerald-600 p-4 text-white shadow-[0_6px_0_0_rgba(4,120,87,0.55)] transition active:translate-y-0.5 active:shadow-[0_3px_0_0_rgba(4,120,87,0.55)] focus:outline-none focus-visible:ring-4 focus-visible:ring-white ${setupOpen === 'join' ? 'ring-4 ring-white/90 dark:ring-white/70' : ''}`}
            >
              <Users aria-hidden className="pointer-events-none absolute -right-3 -top-3 h-24 w-24 rotate-12 text-white/20" />
              <span className="relative flex h-16 w-16 items-center justify-center rounded-2xl bg-white/85 shadow">
                <Users className="h-9 w-9 text-emerald-600" />
              </span>
              <span className="relative text-2xl font-black uppercase leading-none tracking-tight">{localText.joinBtn}</span>
              <span className="relative inline-flex items-center gap-1.5 rounded-full bg-white/85 px-3 py-1 text-[11px] font-bold text-emerald-700">
                <Tag className="h-3.5 w-3.5" />
                {lobbyText.joinSub}
              </span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => void quickMatch()}
            disabled={loading || !isSupabaseEnabled || !isValidQuickMatchWager}
            className={`${noTapHighlight} relative flex w-full items-center justify-center gap-2 rounded-3xl bg-gradient-to-b from-yellow-200 via-amber-300 to-amber-400 py-4 text-xl font-black uppercase tracking-wide text-amber-950 shadow-[0_8px_0_0_rgba(194,120,3,0.55)] transition active:translate-y-1 active:shadow-[0_4px_0_0_rgba(194,120,3,0.55)] focus:outline-none focus-visible:ring-4 focus-visible:ring-white`}
          >
            <Play className="h-6 w-6 fill-amber-950" />
            {loading
              ? (language === 'vi' ? 'Đang tìm đối thủ...' : language === 'ja' ? '対戦相手を検索中...' : 'Finding opponent...')
              : translate(language, 'battlePage.findMatch')}
          </button>

          {quickMatchWager > balance && !setupOpen && (
            <p className="text-center text-xs font-semibold text-rose-600 dark:text-rose-300">{translate(language, 'ui.insufficientPoints')}</p>
=======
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
                  {isPlayerInfoExpanded
                    ? (language === 'ja' ? '閉じる' : language === 'en' ? 'Hide details' : 'Thu gọn')
                    : (language === 'ja' ? '詳細' : language === 'en' ? 'View details' : 'Xem chi tiết')}
                </span>
                <span className="shrink-0 text-slate-500 dark:text-slate-400">
                  {isPlayerInfoExpanded ? <ChevronUp aria-hidden="true" className="h-5 w-5" /> : <ChevronDown aria-hidden="true" className="h-5 w-5" />}
                </span>
              </button>
              <div id="battle-player-details" hidden={!isPlayerInfoExpanded}
                className="border-t border-slate-200 px-3 py-3 dark:border-slate-700 sm:px-5">
                <BattlePlayerRank key={profile.id} playerName={profile.name} avatarUrl={profile.avatar_url}
                  balance={balance} online={onlineAvailable} />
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
                  {language === 'ja' ? 'ゲームモード' : language === 'en' ? 'Game modes' : 'Chế độ chơi'}
                </h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {language === 'ja' ? '対戦方法を選んでバトルを始めましょう'
                    : language === 'en' ? 'Select a mode to start your battle'
                    : 'Chọn cách chơi và bắt đầu trận đấu'}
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
                    {language === 'ja' ? 'オンライン' : language === 'en' ? 'Online' : 'Trực tuyến'}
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
              <section aria-label={language === 'ja' ? '友達とプレイ' : language === 'en' ? 'Play with friends' : 'Chơi cùng bạn bè'}
                className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900/50 sm:p-5">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-100 text-sky-700 dark:bg-sky-400/10 dark:text-sky-300">
                    <User aria-hidden="true" className="h-5 w-5" />
                  </span>
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-600 dark:bg-white/10 dark:text-slate-300">
                    {language === 'ja' ? 'プライベート' : language === 'en' ? 'Private' : 'Riêng tư'}
                  </span>
                </div>
                <div className="mb-3">
                  <h4 className="text-base font-extrabold text-slate-900 dark:text-white">
                    {language === 'ja' ? '友達とプレイ' : language === 'en' ? 'Play with friends' : 'Chơi cùng bạn bè'}
                  </h4>
                  <p className="mt-1.5 text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {language === 'ja' ? 'ルームを作成するか、友達のルームに参加できます。'
                      : language === 'en' ? 'Create a room or join a friend using a room code.'
                      : 'Tạo phòng riêng hoặc tham gia phòng bằng mã phòng.'}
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
                    {language === 'ja' ? 'コンピューターを相手に、自分のペースで練習できます。'
                      : language === 'en' ? 'Practice against the computer at your own pace.'
                      : 'Luyện tập với máy tính theo tốc độ của riêng bạn.'}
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
                  {language === 'ja' ? '練習を開始' : language === 'en' ? 'Start training' : 'Bắt đầu luyện tập'}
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
                  {language === 'ja' ? 'ランキング・対戦履歴' : language === 'en' ? 'Ranking & history' : 'Xếp hạng & lịch sử'}
                </h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {language === 'ja' ? '順位や過去のバトル結果を確認できます。'
                    : language === 'en' ? 'Check your position and previous battle results.'
                    : 'Theo dõi thứ hạng và kết quả các trận đấu trước đây.'}
                </p>
              </div>
              <div className="flex w-full gap-2 sm:w-auto" role="group"
                aria-label={language === 'ja' ? '表示する記録' : language === 'en' ? 'Choose records' : 'Chọn nội dung'}>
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
                {language === 'ja' ? 'ランキングまたは対戦履歴を選択してください。'
                  : language === 'en' ? 'Select Ranking or History to view your records.'
                  : 'Chọn Xếp hạng hoặc Lịch sử để xem dữ liệu.'}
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
>>>>>>> Stashed changes
          )}

          {!isSupabaseEnabled && (
            <div className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-700 ring-1 ring-amber-200 dark:bg-amber-400/10 dark:text-amber-200 dark:ring-amber-400/30">
              {translate(language, 'ui.onlineRequired')}
            </div>
          )}

          {!setupOpen && errorBox}

          {/* Setup modal: rendered via portal so the overlay covers the whole screen
              (including the bottom nav) and is not clipped by Layout containers.
              Bottom sheet on mobile, centered dialog on sm+. */}
          {setupOpen && createPortal(
            <div
              className={`fixed inset-0 z-[100] flex items-end justify-center bg-slate-950/50 sm:items-center sm:p-4 ${noTapHighlight}`}
              onMouseDown={event => { if (event.target === event.currentTarget) setSetupOpen(null); }}
              role="presentation"
            >
              <section
                role="dialog"
                aria-modal="true"
                aria-labelledby="battle-setup-title"
                className={`relative max-h-[90dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-3xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl ring-1 sm:rounded-3xl sm:p-6 ${setupOpen === 'create'
                  ? 'bg-gradient-to-br from-yellow-100 via-amber-100 to-orange-200 text-amber-950 ring-amber-200 dark:from-amber-950 dark:via-amber-900 dark:to-orange-950 dark:text-amber-50 dark:ring-amber-700'
                  : 'bg-gradient-to-br from-emerald-50 via-emerald-100 to-teal-100 text-emerald-950 ring-emerald-200 dark:from-emerald-950 dark:via-emerald-900 dark:to-teal-950 dark:text-emerald-50 dark:ring-emerald-700'}`}
              >
                <button
                  type="button"
                  aria-label={localText.close}
                  onClick={() => setSetupOpen(null)}
                  className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-black/5 text-current transition hover:bg-black/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:bg-white/10 dark:hover:bg-white/15"
                >
                  <X className="h-5 w-5" />
                </button>

                {setupOpen === 'create' ? (
                  <>
                    <h3 id="battle-setup-title" className="flex items-center gap-2 pr-10 text-lg font-black uppercase tracking-tight">
                      <Swords className="h-6 w-6 text-orange-500 dark:text-amber-300" />
                      {localText.oneVsOne}
                    </h3>
                    <p className="mt-1.5 text-sm text-amber-900/75 dark:text-amber-100/80">{translate(language, 'ui.roomIntro')}</p>
                    <div className="mt-4 divide-y divide-amber-200 rounded-2xl bg-white/80 ring-1 ring-white dark:divide-amber-900/10 dark:bg-black/15 dark:ring-white/15">
                      {settingRows.map(({ icon: Icon, label, value, set, min, max }) => (
                        <label key={label} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                          <Icon className="h-4 w-4 shrink-0 text-orange-600 dark:text-amber-300" />
                          <span className="flex-1 text-amber-950/80 dark:text-amber-50">{label}</span>
                          <input
                            type="number"
                            inputMode="numeric"
                            aria-label={label}
                            min={min}
                            max={max}
                            step={1}
                            value={Number.isNaN(value) ? '' : value}
                            disabled={loading}
                            onChange={event => set(event.target.valueAsNumber)}
                            className="w-20 appearance-none rounded-lg border-0 bg-white py-1 text-right text-base font-extrabold text-amber-950 focus:outline-none focus:ring-2 focus:ring-orange-400 dark:bg-amber-950/30 dark:text-white dark:focus:ring-amber-300"
                          />
                        </label>
                      ))}
                    </div>
                    <p className="mt-2 text-right text-xs font-semibold text-amber-800/70 dark:text-amber-100/70">
                      {translate(language, 'ui.balance', { count: balance.toLocaleString(locale) })}
                    </p>
                    {hasInsufficientWagerBalance && (
                      <p className="mt-2 text-xs font-semibold text-rose-600 dark:text-rose-200">{translate(language, 'ui.insufficientPoints')}</p>
                    )}
                    <button type="button"
                      onClick={() => void createRoom()}
                      disabled={!canCreateRoom}
                      className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-amber-400 to-orange-400 py-3 text-sm font-extrabold uppercase text-amber-950 shadow-md transition hover:from-amber-300 hover:to-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 focus-visible:ring-offset-2 focus-visible:ring-offset-amber-100 disabled:opacity-50 dark:from-amber-300 dark:to-orange-300 dark:focus-visible:ring-offset-amber-950"
                    >
                      <Zap className="h-4 w-4" />
                      {translate(language, 'ui.createRoom')}
                      <span className="rounded-full bg-white/50 px-2 py-0.5 text-[11px] normal-case">({wagerPoints.toLocaleString(locale)} {translate(language, 'ui.points')})</span>
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  </>
                ) : (
                  <>
                    <h3 id="battle-setup-title" className="flex items-center gap-2 pr-10 text-lg font-black uppercase tracking-tight">
                      <Users className="h-6 w-6 text-emerald-600 dark:text-emerald-300" />
                      {localText.joinTitle}
                    </h3>
                    <p className="mt-1.5 text-sm text-emerald-900/75 dark:text-emerald-100/80">{localText.joinHelp}</p>
                    <label className="mt-4 flex items-center gap-3 rounded-2xl bg-white/80 px-4 py-3 ring-1 ring-emerald-200 focus-within:ring-2 focus-within:ring-emerald-400 dark:bg-black/15 dark:ring-emerald-800">
                      <Tag className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-300" />
                      <input
                        type="text"
                        value={joinCode}
                        onChange={event => setJoinCode(event.target.value)}
                        onKeyDown={event => { if (event.key === 'Enter') joinByCode(); }}
                        placeholder={localText.codePlaceholder}
                        aria-label={localText.joinTitle}
                        className="w-full appearance-none border-0 !bg-transparent p-0 text-base font-semibold text-emerald-950 shadow-none outline-none ring-0 placeholder:text-emerald-700/50 focus:!bg-transparent focus:shadow-none focus:outline-none focus:ring-0 [-webkit-tap-highlight-color:transparent] [&:-webkit-autofill]:[transition:background-color_9999s_ease-in-out_0s] [&:-webkit-autofill]:[-webkit-text-fill-color:inherit] dark:text-emerald-50 dark:placeholder:text-emerald-200/50"
                      />
                    </label>
                    <button type="button"
                      onClick={joinByCode}
                      disabled={loading || !joinCode.trim()}
                      className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-emerald-400 to-emerald-500 py-3 text-sm font-extrabold uppercase text-emerald-950 shadow-md transition hover:from-emerald-300 hover:to-emerald-400 dark:from-emerald-300 dark:to-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 focus-visible:ring-offset-emerald-50 disabled:opacity-50 dark:focus-visible:ring-offset-emerald-950"
                    >
                      {localText.joinBtn}
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  </>
                )}
                {errorBox && <div className="mt-4">{errorBox}</div>}
              </section>
            </div>,
            document.body,
          )}

          <div className={`${inner} flex items-center gap-3 px-4 py-3`}>
            <span className="relative flex h-3 w-3 shrink-0">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-50 motion-reduce:animate-none" />
              <span className="relative inline-flex h-3 w-3 rounded-full bg-emerald-500" />
            </span>
            <p className={`text-sm font-bold ${strong}`}>
              {onlineUserCount === null
                ? translate(language, 'ui.checkingOnlineUsers')
                : translate(language, 'ui.usersOnline', { count: onlineUserCount })}
            </p>
          </div>

          {/* Available rooms remain visible so players can resume an existing battle. */}
          <section className={`${panel} p-5`}>
            <div className="mb-4 flex items-center justify-between gap-3">
              <h3 className={`flex items-center gap-2.5 text-base font-black uppercase ${strong}`}>
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                <Users className="h-5 w-5 text-indigo-500 dark:text-indigo-300" />
                {translate(language, 'ui.availableRooms')}
              </h3>
              <button
                type="button"
                aria-label={translate(language, 'ui.checkRooms')}
                onClick={() => void loadRooms()}
                className="rounded-xl p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:hover:bg-white/10 dark:hover:text-white"
              >
                <RefreshCw className="h-5 w-5" />
              </button>
            </div>

            <ul className="space-y-3">
              {rooms.map(room => {
                const mine = room.creator_id === profile?.id || room.opponent_id === profile?.id;
                return (
                  <li key={room.id} className={`${inner} flex items-center gap-4 p-4`}>
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500 to-blue-500">
                      <Swords className="h-6 w-6 text-white" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className={`truncate text-sm font-extrabold ${strong}`}>
                        {translate(language, 'ui.room', { id: room.id.slice(0, 8).toUpperCase() })}
                      </p>
                      <p className={`mt-1 truncate text-xs ${mute}`}>
                        {profileNames[room.creator_id] ?? translate(language, 'ui.waitingPlayer')}
                      </p>
                      <p className="mt-1 text-xs font-bold text-amber-600 dark:text-amber-300">
                        {translate(language, 'ui.pointAmount', { count: room.wager_points.toLocaleString(locale) })}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (!mine) {
                          void joinRoom(room.id);
                          return;
                        }
                        setActiveRoom(room);
                        if (room.status === 'completed') setStage('result');
                        else if (room.status === 'active' && room.abandoning_user_id === profile?.id) setStage('left');
                        else setStage('waiting');
                      }}
                      disabled={loading}
                      className="inline-flex shrink-0 items-center gap-2 rounded-full bg-gradient-to-r from-violet-600 to-indigo-500 px-4 py-2.5 text-sm font-extrabold uppercase text-white transition hover:from-violet-500 hover:to-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 focus-visible:ring-offset-2 disabled:opacity-40 dark:focus-visible:ring-offset-[#0f1530]"
                    >
                      <Swords className="h-4 w-4" />
                      {mine ? translate(language, 'ui.resume') : translate(language, 'ui.join')}
                    </button>
                  </li>
                );
              })}

              {rooms.length === 0 && (
                <li className="rounded-2xl border border-dashed border-indigo-200 px-4 py-7 text-center dark:border-indigo-300/20">
                  <p className={`text-sm font-bold ${strong}`}>{translate(language, 'ui.noRooms')}</p>
                  <button type="button" onClick={() => openSetup('create')} className={`${primaryBtn} mt-4`}>
                    <Zap className="h-4 w-4" />
                    {translate(language, 'ui.gotoCreateRoom')}
                  </button>
                </li>
              )}
            </ul>
          </section>

          {/* Ranking */}
          <section className={`${panel} overflow-hidden`}>
            <div className="flex items-center justify-between gap-3 p-5">
              <div>
                <h3 className={`flex items-center gap-2 text-base font-black uppercase ${strong}`}>
                  <Trophy className="h-5 w-5 text-amber-500" />
                  {translate(language, 'ui.battleRanking')}
                </h3>
                <p className={`mt-1 text-xs ${mute}`}>{translate(language, 'ui.rankingHelp')}</p>
              </div>
              <button
                type="button"
                aria-label={translate(language, 'ui.refreshRanking')}
                onClick={() => void loadRankings()}
                disabled={rankingLoading || !isSupabaseEnabled}
                className={`${noTapHighlight} rounded-xl p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-40 dark:hover:bg-white/10 dark:hover:text-white`}
              >
                <RefreshCw className={`h-5 w-5 ${rankingLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {rankingError ? (
              <p role="alert" className="px-5 pb-5 text-sm text-rose-500">{translateMessage(language, rankingError)}</p>
            ) : rankingLoading ? (
              <p role="status" className={`px-5 pb-5 text-sm ${mute}`}>{translate(language, 'ui.loadingRanking')}</p>
            ) : rankings.length === 0 ? (
              <p className={`px-5 pb-5 text-sm ${mute}`}>{translate(language, 'ui.noRanking')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-y border-indigo-100 bg-[#f8f7ff] text-xs font-semibold text-slate-400 dark:border-indigo-400/15 dark:bg-white/5">
                    <tr>
                      <th className="px-5 py-3 text-left">{translate(language, 'ui.rank')}</th>
                      <th className="px-3 py-3 text-left">{translate(language, 'ui.player')}</th>
                      <th className="px-3 py-3 text-right">{translate(language, 'ui.wins')}</th>
                      <th className="px-5 py-3 text-right">{translate(language, 'ui.battleCorrect')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-indigo-50 dark:divide-indigo-400/10">
                    {rankings.map(row => {
                      const isCurrentUser = row.user_id === profile?.id;
                      return (
                        <tr key={row.user_id} className={isCurrentUser ? 'bg-indigo-50 dark:bg-indigo-500/10' : ''}>
                          <td className={`px-5 py-3.5 text-base font-extrabold ${mute}`}>
                            {row.ranking_position <= 3
                              ? ['🥇', '🥈', '🥉'][row.ranking_position - 1]
                              : `#${row.ranking_position}`}
                          </td>
                          <td className={`px-3 py-3.5 font-semibold ${strong}`}>
                            {row.name}
                            {isCurrentUser && (
                              <span className="ml-2 rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white">{translate(language, 'ui.you')}</span>
                            )}
                          </td>
                          <td className="px-3 py-3.5 text-right font-extrabold tabular-nums text-violet-600 dark:text-violet-300">
                            {row.win_count.toLocaleString(locale)}
                          </td>
                          <td className="px-5 py-3.5 text-right font-semibold tabular-nums text-indigo-500 dark:text-indigo-300">
                            {row.correct_answer_count.toLocaleString(locale)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </Layout>
    );
  }

  // ================= MATCHMAKING =================
  if (stage === 'matchmaking') {
    return (
      <Layout currentPage={currentPage} onNavigate={onNavigate} title={translate(language, 'battlePage.findingMatch')} subtitle={translate(language, 'battlePage.battle')}>
        <div className={`${panel} mx-auto max-w-md p-8 text-center`}>
          <div className="relative mx-auto mb-6 flex h-20 w-20 items-center justify-center">
            <span className="absolute inset-0 animate-ping rounded-full bg-violet-400/30 motion-reduce:animate-none" />
            <span className="relative flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-indigo-600">
              <Users className="h-9 w-9 text-white" />
            </span>
          </div>
          <h2 className={`text-xl font-extrabold ${strong}`}>{translate(language, 'battlePage.findingRandomPlayer')}</h2>
          <div className={`mt-4 flex flex-col gap-1.5 text-sm ${mute}`}>
            <p>{translate(language, 'battlePage.wagerLocksAfterMatch', { count: quickMatchWager.toLocaleString(locale) })}</p>
            <p>{translate(language, 'ui.roomRules', { count: DEFAULT_BATTLE_QUESTIONS, seconds: DEFAULT_TIME_PER_QUESTION })}</p>
          </div>
          <p className={`mt-5 text-sm ${mute}`}>{translate(language, 'battlePage.matchmakingHelp')}</p>
          {error && <p role="alert" className="mt-4 text-sm font-medium text-rose-500">{translateMessage(language, error)}</p>}
          <button
            type="button"
            onClick={() => void cancelMatchmaking()}
            disabled={loading}
            className={`${secondaryBtn} ${noTapHighlight} mt-7`}
          >
            {translate(language, 'battlePage.cancelMatchmaking')}
          </button>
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
    const subtitle = systemBattle
      ? draw
        ? (language === 'vi' ? 'Bạn hòa với Hệ thống.' : language === 'ja' ? 'システムと引き分けました。' : 'You tied with the system.')
        : won
          ? (language === 'vi' ? 'Bạn đã thắng Hệ thống!' : language === 'ja' ? 'システムに勝ちました！' : 'You beat the system!')
          : (language === 'vi' ? 'Hệ thống thắng trận này.' : language === 'ja' ? 'システムの勝ちです。' : 'The system won this round.')
      : draw ? translate(language, 'ui.drawRefund') : won ? translate(language, 'ui.wonWager') : translate(language, 'ui.lostWager');
    const myName = profile?.name ?? translate(language, 'ui.you');
    const backToLobby = () => {
      setStage('lobby');
      setSystemBattle(false);
      setActiveRoom(null);
      setQuestions([]);
      setAnswers([]);
      setWaitingForOpponent(false);
      void loadRooms();
      void loadBalance();
    };
    const replay = () => {
      if (!activeRoom) return;
      if (systemBattle) {
        setStage('lobby');
        setSystemBattle(false);
        setActiveRoom(null);
        setQuestions([]);
        setAnswers([]);
        void quickMatch();
        return;
      }
      void createRoom({
        count: activeRoom.question_ids.length,
        seconds: activeRoom.time_per_question_seconds ?? DEFAULT_TIME_PER_QUESTION,
        wager: activeRoom.wager_points,
      });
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
                icon={systemBattle ? ListChecks : Flame}
                tint={systemBattle ? 'text-sky-500' : 'text-orange-500'}
                label={translate(language, systemBattle ? 'ui.battleCorrect' : 'ui.pointsAdded')}
                value={systemBattle ? `${opponentScore}/${totalQuestions}` : `+${pointsAdded.toLocaleString(locale)}`}
              />
            </div>

            <p className={`relative mt-4 text-xs font-medium ${mute}`}>{translate(language, 'ui.balance', { count: balance.toLocaleString(locale) })}</p>
            <div className="relative mt-4 grid grid-cols-2 gap-3">
              <button type="button" onClick={backToLobby} className={`${noTapHighlight} inline-flex items-center justify-center gap-2 rounded-full bg-transparent px-4 py-3.5 text-sm font-bold text-indigo-600 ring-2 ring-indigo-300 transition hover:bg-indigo-50 focus:outline-none focus-visible:ring-violet-500 dark:text-indigo-200 dark:ring-indigo-400/40 dark:hover:bg-white/5`}>
                <ArrowLeft className="h-4 w-4" />
                {translate(language, 'ui.backLobby')}
              </button>
              <button type="button" onClick={replay} disabled={loading || wagerPoints > balance} className={`${primaryBtn} ${noTapHighlight} px-4 py-3.5`}>
                <RotateCcw className="h-4 w-4" />
                {localText.playNext}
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
              icon={systemBattle ? ListChecks : Coins}
              tint={systemBattle ? 'text-sky-500' : 'text-amber-500'}
              label={translate(language, systemBattle ? 'ui.battleCorrect' : draw ? 'ui.pointsAdded' : 'ui.pointsDeducted')}
              value={systemBattle ? `${opponentScore}/${totalQuestions}` : draw ? `+${pointsAdded.toLocaleString(locale)}` : `-${pointsDeducted.toLocaleString(locale)}`}
            />
          </div>

          <div className={`${panel} flex items-center gap-4 p-4 text-left`}>
            <Lightbulb className="h-8 w-8 shrink-0 text-amber-400" />
            <p className={`text-sm ${mute}`}>{localText.hint}</p>
          </div>

          <p className={`text-xs font-medium ${mute}`}>{translate(language, 'ui.balance', { count: balance.toLocaleString(locale) })}</p>
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={backToLobby} className={`${noTapHighlight} inline-flex items-center justify-center gap-2 rounded-full bg-transparent px-6 py-3.5 text-sm font-bold text-indigo-600 ring-2 ring-indigo-300 transition hover:bg-indigo-50 focus:outline-none focus-visible:ring-violet-500 dark:text-indigo-200 dark:ring-indigo-400/40 dark:hover:bg-white/5`}>
              <ArrowLeft className="h-4 w-4" />
              {translate(language, 'ui.backLobby')}
            </button>
            <button type="button" onClick={replay} disabled={loading || wagerPoints > balance} className={`${primaryBtn} ${noTapHighlight} py-3.5`}>
              <RotateCcw className="h-4 w-4" />
              {localText.replay}
            </button>
          </div>
          {error && <p role="alert" className="text-sm font-medium text-rose-500">{translateMessage(language, error)}</p>}
        </div>
      </Layout>
    );
  }

  // ================= BATTLE =================
  const urgent = timeLeft <= 10;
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

        {/* Scoreboard */}
        <div className={`${panel} overflow-hidden`}>
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 px-5 py-5 sm:px-8">
            <div className="min-w-0">
              <p className={`truncate text-sm font-semibold ${mute}`}>{profile?.name ?? translate(language, 'ui.you')}</p>
              <p className="text-5xl font-black tabular-nums text-indigo-600 dark:text-indigo-300">{playerScore}</p>
            </div>
            <div className="flex flex-col items-center">
              <span className={`flex h-14 w-14 items-center justify-center rounded-full text-2xl font-black tabular-nums text-white ring-4 transition-colors ${urgent ? 'bg-rose-500 ring-rose-500/25' : 'bg-gradient-to-br from-violet-500 to-indigo-600 ring-violet-500/25'}`}>
                {timeLeft}
              </span>
              <p className={`mt-2 text-xs font-semibold tabular-nums ${mute}`}>{currentIndex + 1} / {questions.length}</p>
            </div>
            <div className="min-w-0 text-right">
              <p className={`truncate text-sm font-semibold ${mute}`}>{opponentName}</p>
              <p className="text-5xl font-black tabular-nums text-sky-500 dark:text-sky-300">{opponentScore}</p>
            </div>
          </div>
          <div className="h-1.5 bg-indigo-100 dark:bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={roomTimeLimit} aria-valuenow={timeLeft}>
            <div
              className={`h-full transition-[width] duration-1000 ease-linear ${urgent ? 'bg-rose-500' : 'bg-gradient-to-r from-violet-500 to-sky-400'}`}
              style={{ width: `${Math.max(0, Math.min(100, timePct))}%` }}
            />
          </div>
        </div>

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
          <>
            <div className={`${panel} p-6 sm:p-8`}>
              <p className="mb-4 inline-block rounded-full bg-indigo-100 px-3 py-1 text-xs font-bold text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200">
                {translate(language, 'ui.questionNumber', { count: currentIndex + 1 })}
              </p>
              <p className={`whitespace-pre-line text-lg font-medium leading-relaxed ${strong}`}>{question?.question_text}</p>
              <QuestionImage question={question} />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {choices.map((choice, idx) => {
                let cls = 'bg-white ring-1 ring-indigo-200 hover:ring-violet-400 hover:bg-violet-50/50 dark:bg-[#0f1530] dark:ring-indigo-400/20 dark:hover:bg-indigo-500/10 dark:hover:ring-violet-400';
                let badge = 'bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-300';
                if (answered) {
                  if (choice.is_correct) { cls = 'bg-emerald-50 ring-2 ring-emerald-500 dark:bg-emerald-500/15'; badge = 'bg-emerald-500 text-white'; }
                  else if (choice.id === selectedChoiceId) { cls = 'bg-rose-50 ring-2 ring-rose-400 dark:bg-rose-500/15'; badge = 'bg-rose-500 text-white'; }
                  else { cls = 'bg-[#f8f7ff] ring-1 ring-indigo-50 opacity-50 dark:bg-white/5 dark:ring-white/5'; }
                }
                return (
                  <button type="button"
                    key={choice.id}
                    onClick={() => void handleAnswer(choice.id)}
                    disabled={answered}
                    className={`${noTapHighlight} flex items-start gap-3 rounded-2xl p-4 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:cursor-default ${cls}`}
                  >
                    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-sm font-extrabold ${badge}`}>
                      {String.fromCharCode(65 + idx)}
                    </span>
                    <span className="min-w-0 flex-1 pt-0.5 text-slate-800 dark:text-slate-100">
                      <AnswerChoiceContent question={question} choice={choice} displayIndex={idx} />
                    </span>
                    {answered && choice.is_correct && <CheckCircle className="h-5 w-5 shrink-0 text-emerald-500" />}
                    {answered && !choice.is_correct && choice.id === selectedChoiceId && <XCircle className="h-5 w-5 shrink-0 text-rose-500" />}
                  </button>
                );
              })}
            </div>

            {answered && (
              <div
                role="status"
                className={`rounded-2xl px-4 py-3 text-center text-sm font-bold ring-1 ${selectedCorrect ? 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20' : 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20'}`}
              >
                {selectedCorrect ? translate(language, 'ui.correct') : translate(language, 'ui.incorrect', { answer: choices.find(choice => choice.is_correct)?.choice_text ?? '' })}
              </div>
            )}
          </>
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

import { supabase, isSupabaseEnabled } from './supabase';
import { getTokyoStudyDate } from './studyRewards';
import { BattleRoom, PointLedgerEntry, PointSetting, ProfilePoints } from '../types';

export const DEFAULT_POINT_SETTINGS: Record<string, number> = {
  daily_login_points: 100,
  practice_correct_points: 10,
  practice_wrong_points: 0,
  mock_correct_points: 15,
  mock_wrong_points: 0,
};

export const BATTLE_ROOM_TIMEOUT_MINUTES = 15;
export const BATTLE_REJOIN_GRACE_SECONDS = 180;

const LOCAL_POINTS_KEY = 'manabi-local-points';
const LOCAL_DAILY_KEY = 'manabi-local-daily-points';
const LOCAL_POINT_LEDGER_KEY = 'manabi-local-point-ledger';
const LOCAL_STUDY_CLAIMS_KEY = 'manabi-local-study-claims';

function readLocalNumber(key: string, fallback: number) {
  const value = Number(localStorage.getItem(key));
  return Number.isFinite(value) ? value : fallback;
}

export function getCachedPointBalance(userId: string | null | undefined) {
  if (!userId) return null;
  const value = localStorage.getItem(localBalanceKey(userId));
  if (value === null) return null;

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function cachePointBalance(userId: string, balance: number) {
  localStorage.setItem(localBalanceKey(userId), String(balance));
}

function localBalanceKey(userId: string) {
  return `${LOCAL_POINTS_KEY}:${userId}`;
}

function localDailyKey(userId: string) {
  return `${LOCAL_DAILY_KEY}:${userId}`;
}

function localLedgerKey(userId: string) {
  return `${LOCAL_POINT_LEDGER_KEY}:${userId}`;
}

function readLocalPointHistory(userId: string): PointLedgerEntry[] {
  try {
    const value = localStorage.getItem(localLedgerKey(userId));
    return value ? JSON.parse(value) as PointLedgerEntry[] : [];
  } catch {
    return [];
  }
}

function addLocalPointHistory(
  userId: string,
  delta: number,
  reason: string,
  balanceAfter: number,
  metadata: Record<string, unknown> = {},
) {
  const entry: PointLedgerEntry = {
    id: globalThis.crypto?.randomUUID?.() ?? `point-${Date.now()}-${Math.random()}`,
    user_id: userId,
    delta,
    reason,
    balance_after: balanceAfter,
    metadata,
    created_at: new Date().toISOString(),
  };
  localStorage.setItem(localLedgerKey(userId), JSON.stringify([
    entry,
    ...readLocalPointHistory(userId),
  ].slice(0, 100)));
}

export async function getPointHistory(userId: string, limit = 50): Promise<PointLedgerEntry[]> {
  if (!isSupabaseEnabled) return readLocalPointHistory(userId).slice(0, limit);

  const { data, error } = await supabase
    .from('point_ledger')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data ?? []) as PointLedgerEntry[];
}

export async function getPointBalance(userId: string): Promise<ProfilePoints> {
  if (!isSupabaseEnabled) {
    const result = {
      user_id: userId,
      balance: readLocalNumber(localBalanceKey(userId), 0),
      last_daily_awarded_on: localStorage.getItem(localDailyKey(userId)),
      updated_at: new Date().toISOString(),
    };

    cachePointBalance(userId, result.balance);
    return result;
  }

  const { data, error } = await supabase
    .from('profile_points')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) throw error;

  const result = (data as ProfilePoints | null) ?? {
    user_id: userId,
    balance: 0,
    last_daily_awarded_on: null,
    updated_at: new Date().toISOString(),
  };

  cachePointBalance(userId, result.balance);
  return result;
}

export async function claimDailyLoginPoints(userId: string): Promise<ProfilePoints> {
  if (!isSupabaseEnabled) {
    const today = getTokyoStudyDate();
    const dailyKey = localDailyKey(userId);
    const balanceKey = localBalanceKey(userId);
    if (localStorage.getItem(dailyKey) !== today) {
      const nextBalance = readLocalNumber(balanceKey, 0) + DEFAULT_POINT_SETTINGS.daily_login_points;
      localStorage.setItem(balanceKey, String(nextBalance));
      localStorage.setItem(dailyKey, today);
      addLocalPointHistory(userId, DEFAULT_POINT_SETTINGS.daily_login_points, 'daily_login', nextBalance);
    }
    return getPointBalance(userId);
  }

  const { error } = await supabase.rpc('claim_daily_login');
  if (error) throw error;
  return getPointBalance(userId);
}

function readLocalStudyClaims(userId: string): string[] {
  try {
    const claims: unknown = JSON.parse(localStorage.getItem(`${LOCAL_STUDY_CLAIMS_KEY}:${userId}`) ?? '[]');
    return Array.isArray(claims) ? claims.filter((claim): claim is string => typeof claim === 'string') : [];
  } catch {
    return [];
  }
}

export function hasLocalStudyReward(userId: string, mode: 'practice' | 'mock', questionId: string) {
  return readLocalStudyClaims(userId).includes(`${mode}:${questionId}`);
}

export function awardLocalAnswerPoints(userId: string, isCorrect: boolean, mode: 'practice' | 'mock', questionId: string) {
  if (isSupabaseEnabled || !isCorrect) return 0;

  const claims = readLocalStudyClaims(userId);
  const claim = `${mode}:${questionId}`;
  if (claims.includes(claim)) return 0;

  const coins = DEFAULT_POINT_SETTINGS[`${mode}_correct_points`];
  const balanceKey = localBalanceKey(userId);
  const nextBalance = readLocalNumber(balanceKey, 0) + coins;
  localStorage.setItem(balanceKey, String(nextBalance));
  cachePointBalance(userId, nextBalance);
  localStorage.setItem(`${LOCAL_STUDY_CLAIMS_KEY}:${userId}`, JSON.stringify([...claims, claim]));
  addLocalPointHistory(
    userId,
    coins,
    mode === 'practice' ? 'practice_answer' : 'mock_answer',
    nextBalance,
    { is_correct: true, question_id: questionId },
  );
  return coins;
}

export async function fetchPointSettings(): Promise<PointSetting[]> {
  if (!isSupabaseEnabled) {
    return Object.entries(DEFAULT_POINT_SETTINGS).map(([key, value]) => ({
      key,
      value,
      updated_at: new Date().toISOString(),
    }));
  }

  const { data, error } = await supabase
    .from('point_settings')
    .select('*')
    .order('key');

  if (error) throw error;
  return (data ?? []) as PointSetting[];
}

export async function updatePointSetting(key: string, value: number) {
  if (!isSupabaseEnabled) return;

  const { error } = await supabase
    .from('point_settings')
    .update({ value, updated_at: new Date().toISOString() })
    .eq('key', key);

  if (error) throw error;
}

export async function createOnlineBattleRoom(wager: number, questionCount: number, secondsPerQuestion = 30) {
  if (!Number.isInteger(wager) || wager < 0) {
    throw new Error('Wager must be a non-negative integer.');
  }
  if (!Number.isInteger(questionCount) || questionCount < 1 || questionCount > 20) throw new Error('Question count must be between 1 and 20.');
  if (!Number.isInteger(secondsPerQuestion) || secondsPerQuestion < 5 || secondsPerQuestion > 300) throw new Error('Time per question must be between 5 and 300 seconds.');
  const { data, error } = await supabase.rpc('create_battle_room', {
    wager,
    question_count: questionCount,
    seconds_per_question: secondsPerQuestion,
  });
  if (error) throw error;
  return data as BattleRoom;
}

function readMatchmakingRoom(data: unknown): BattleRoom | null {
  // PostgREST can return a composite as a row or wrap it in an array.
  // A null composite can also appear as a row whose columns are all null.
  const value: unknown = Array.isArray(data) && data.length <= 1 ? data[0] : data;
  if (value == null) return null;
  if (typeof value === 'object' && !Array.isArray(value)) {
    const room = value as Partial<BattleRoom>;
    if (room.id === null) return null;
    if (
      typeof room.id === 'string' && room.id.length > 0
      && room.status === 'active'
      && typeof room.creator_id === 'string' && typeof room.opponent_id === 'string'
      && typeof room.wager_points === 'number' && Array.isArray(room.question_ids)
    ) return room as BattleRoom;
  }
  throw new Error('The matchmaking server returned an invalid battle room.');
}

export async function findOnlineBattleMatch(
  wager: number,
  questionCount: number,
  secondsPerQuestion = 30,
): Promise<BattleRoom | null> {
  if (!Number.isInteger(wager) || wager < 0) throw new Error('Wager must be a non-negative integer.');
  if (!Number.isInteger(questionCount) || questionCount < 1 || questionCount > 20) throw new Error('Question count must be between 1 and 20.');
  if (!Number.isInteger(secondsPerQuestion) || secondsPerQuestion < 5 || secondsPerQuestion > 300) throw new Error('Time per question must be between 5 and 300 seconds.');
  const { data, error } = await supabase.rpc('find_battle_match', {
    wager,
    requested_question_count: questionCount,
    requested_seconds_per_question: secondsPerQuestion,
  });
  if (error) throw error;
  return readMatchmakingRoom(data);
}

export async function cancelOnlineBattleMatchmaking(): Promise<BattleRoom | null> {
  const { data, error } = await supabase.rpc('cancel_battle_matchmaking');
  if (error) throw error;
  return readMatchmakingRoom(data);
}

export async function expireStaleBattleRooms() {
  if (!isSupabaseEnabled) return 0;
  const { data, error } = await supabase.rpc('expire_stale_battle_rooms');
  if (error) throw error;
  return Number(data ?? 0);
}

export async function leaveActiveBattleRoom(roomId: string) {
  const { data, error } = await supabase.rpc('leave_active_battle_room', {
    target_room_id: roomId,
  });
  if (error) throw error;
  return data as BattleRoom;
}

export async function rejoinActiveBattleRoom(roomId: string) {
  const { data, error } = await supabase.rpc('rejoin_active_battle_room', {
    target_room_id: roomId,
  });
  if (error) throw error;
  return data as BattleRoom;
}

export async function abandonActiveBattleRoom(roomId: string) {
  const { data, error } = await supabase.rpc('abandon_active_battle_room', {
    target_room_id: roomId,
  });
  if (error) throw error;
  return data as BattleRoom;
}

export async function expireAbandonedBattleRooms() {
  if (!isSupabaseEnabled) return 0;
  const { data, error } = await supabase.rpc('expire_abandoned_battle_rooms');
  if (error) throw error;
  return Number(data ?? 0);
}

export async function joinOnlineBattleRoom(roomId: string) {
  const { data, error } = await supabase.rpc('join_battle_room', {
    target_room_id: roomId,
  });
  if (error) throw error;
  return data as BattleRoom;
}

export async function submitOnlineBattleAnswer(roomId: string, questionId: string, choiceId: string | null) {
  const { data, error } = await supabase.rpc('submit_battle_answer', {
    target_room_id: roomId,
    target_question_id: questionId,
    selected_choice: choiceId,
  });
  if (error) throw error;
  return data as BattleRoom;
}

export async function completeOnlineBattleRoom(roomId: string) {
  const { data, error } = await supabase.rpc('complete_battle_room', {
    target_room_id: roomId,
  });
  if (error) throw error;
  return data as BattleRoom;
}

export async function cancelOnlineBattleRoom(roomId: string) {
  const { data, error } = await supabase.rpc('cancel_battle_room', {
    target_room_id: roomId,
  });
  if (error) throw error;
  return data as BattleRoom;
}

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import BattlePage from '../../src/pages/BattlePage';
import { invalidatePracticeQuestionCache } from '../../src/lib/practice';
import { PRACTICE_PROGRESS_CHANGED_EVENT } from '../../src/lib/practiceProgressEvents';
import type { RankedMatchOffer } from '../../src/lib/rankedOffers';
import type { PrivateRoom } from '../../src/lib/privateRooms';
import type { OnlineBattleRound } from '../../src/lib/onlineBattle';

const mocks = vi.hoisted(() => ({
  room: {
    id: 'room-1',
    creator_id: 'me',
    opponent_id: 'them' as string | null,
    status: 'active',
    question_ids: ['q1'],
    time_per_question_seconds: 30,
    wager_points: 50,
    creator_score: 0,
    opponent_score: 0,
    winner_id: null as string | null,
    abandoning_user_id: null as string | null,
    abandonment_deadline_at: null as string | null,
    created_at: new Date().toISOString(),
  },
  matchRooms: [] as Array<Record<string, unknown>>,
  answers: [] as Array<{ user_id: string; question_id: string; selected_choice_id: string | null; is_correct: boolean }>,
  balance: 100,
  questionCount: 1,
  getRank: vi.fn(),
  rankedProfile: vi.fn(),
  reviewRound: vi.fn(),
  rankings: [
    { ranking_position: 1, user_id: 'alice', name: 'Alice', avatar_url: null, rating: 1500, wins: 3, matches_played: 6 },
    { ranking_position: 2, user_id: 'me', name: 'Me', avatar_url: null, rating: 1220, wins: 1, matches_played: 5 },
  ],
  create: vi.fn(), getMatchmaking: vi.fn(), findMatch: vi.fn(), cancelMatch: vi.fn(), respond: vi.fn(), privateRpc: vi.fn(),
  readRound: vi.fn(), submitRound: vi.fn(), surrenderRound: vi.fn(), realtimeSignal: undefined as ((event: unknown) => void) | undefined,
  join: vi.fn(), cancel: vi.fn(), expire: vi.fn(), expireAbandoned: vi.fn(), leave: vi.fn(), rejoin: vi.fn(), abandon: vi.fn(), submit: vi.fn(), complete: vi.fn(), channel: vi.fn(), rpc: vi.fn(),
}));
vi.mock('../../src/contexts/AuthContext', () => {
  const auth = { profile: { id: 'me', name: 'Me' } };
  return { useAuth: () => auth };
});
vi.mock('../../src/contexts/LanguageContext', () => ({ useLanguage: () => ({ language: 'en' }) }));
vi.mock('../../src/components/Layout', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../../src/components/QuestionMedia', () => ({
  QuestionImage: () => null,
  AnswerChoiceContent: ({ choice }: { choice: { choice_text: string } }) => <span>{choice.choice_text}</span>,
}));
vi.mock('../../src/lib/points', () => ({
  getPointBalance: async () => ({ balance: mocks.balance }),
  createOnlineBattleRoom: mocks.create, joinOnlineBattleRoom: mocks.join, cancelOnlineBattleRoom: mocks.cancel,
  expireStaleBattleRooms: mocks.expire,
  expireAbandonedBattleRooms: mocks.expireAbandoned,
  BATTLE_ROOM_TIMEOUT_MINUTES: 15,
  BATTLE_REJOIN_GRACE_SECONDS: 180,
  leaveActiveBattleRoom: mocks.leave,
  rejoinActiveBattleRoom: mocks.rejoin,
  abandonActiveBattleRoom: mocks.abandon,
  submitOnlineBattleAnswer: mocks.submit, completeOnlineBattleRoom: mocks.complete,
}));
vi.mock('../../src/lib/supabase', () => ({
  isSupabaseEnabled: true,
  supabase: {
    from: (table: string) => {
      const data = () => table === 'battle_rooms'
        ? mocks.matchRooms.length ? mocks.matchRooms : [{ ...mocks.room }]
        : table === 'subjects' ? [{ id: 'tech', name: 'Technology' }]
        : table === 'battle_answers' ? [...mocks.answers] : table === 'questions' ? Array.from({ length: mocks.questionCount }, (_, index) => ({
          id: `q${index + 1}`,
          question_text: 'Test question',
          explanation: 'Original explanation',
          explanation_en: 'English explanation',
          answer_choices: [
            { id: `a${index + 1}`, choice_text: 'Answer A', sort_order: 0, is_correct: true },
            { id: `b${index + 1}`, choice_text: 'Answer B', sort_order: 1, is_correct: false },
          ],
        })) : [];
      const query = {
        select: () => query, eq: () => query, or: () => query, order: () => query, limit: () => query, in: () => query,
        range: () => query,
        single: async () => ({ data: { ...mocks.room }, error: null }),
        then: (resolve: (value: unknown) => void) => Promise.resolve({ data: data(), error: null }).then(resolve),
      };
      return query;
    },
    channel: mocks.channel,
    removeChannel: vi.fn(),
    rpc: (name: string, args?: unknown) => {
      if (name === 'get_battle_player_stats') return { maybeSingle: mocks.getRank };
      if (name === 'get_ranked_player_profile') return { maybeSingle: mocks.rankedProfile };
      if (name === 'get_ranked_matchmaking') return mocks.getMatchmaking(name, args);
      if (name === 'find_ranked_match') return mocks.findMatch(name, args);
      if (name === 'cancel_ranked_matchmaking') return mocks.cancelMatch(name, args);
      if (name === 'respond_to_ranked_offer') return mocks.respond(name, args);
      if (name.includes('_private_')) return mocks.privateRpc(name, args);
      if (name === 'get_online_battle_round') return { abortSignal: () => mocks.readRound(name, args) };
      if (name === 'get_online_battle_review') return { abortSignal: () => mocks.reviewRound(name, args) };
      if (name === 'submit_online_battle_round_answer') return { abortSignal: () => mocks.submitRound(name, args) };
      if (name === 'surrender_online_battle') return { abortSignal: () => mocks.surrenderRound(name, args) };
      return mocks.rpc(name, args);
    },
  },
}));

async function flush() { await act(async () => { await Promise.resolve(); }); }
// Lets the chain of async loads (rooms, balance, questions, answers) finish.
async function settle(times = 10) { for (let i = 0; i < times; i++) await flush(); }
async function tick(seconds: number) {
  for (let i = 0; i < seconds; i++) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
}

async function renderLobby() {
  render(<BattlePage currentPage="battle" onNavigate={() => {}} />);
  await settle();
}

function searching(elapsed = 0, range = 100) {
  return { status: 'searching', search_id: 'search-1', elapsed_seconds: elapsed, rating_range: range,
    rating: 1000, placements: 0, heartbeat_seconds: 5 };
}

function rankedOffer(overrides: Partial<RankedMatchOffer> = {}): RankedMatchOffer {
  return {
    match_id: 'ranked-room', state: 'awaiting_acceptance',
    server_time: new Date().toISOString(), expires_at: new Date(Date.now() + 10_000).toISOString(),
    cancellation_reason: null, reduced: false, you_accepted: false, opponent_accepted: false,
    player: { name: 'Me', avatar_url: null, rating: 1000, placements: 0 },
    opponent: { name: 'Rival', avatar_url: null, rating: 1010, placements: 2 },
    win: { rp: 16, mc: 50 }, loss: { rp: -16, mc: -50 }, draw: { rp: 0, mc: 0 },
    net_mc: null, net_rp: null, outcome: null, ...overrides,
  };
}

function offerStatus(offer = rankedOffer()) {
  return { status: offer.state === 'awaiting_acceptance' ? 'offer' : 'active', search_id: 'search-1', heartbeat_seconds: 5, offer };
}

function onlineRound(overrides: Partial<OnlineBattleRound> = {}): OnlineBattleRound {
  const startsAt = new Date(Date.now() + 3000).toISOString();
  return {
    match_id: 'ranked-room', mode: 'ranked', state: 'countdown', revision: 1,
    server_time: new Date().toISOString(), round_number: 1, question_count: 5, round_seconds: 30,
    starts_at: startsAt, phase_ends_at: startsAt, question: null, your_choice_id: null,
    opponent_submitted: false, round_result: null, player_name: 'Me', opponent_name: 'Rival',
    player_score: 0, opponent_score: 0, outcome: null, net_rp: null, net_mc: null,
    you_reconnect_by: null, opponent_reconnect_by: null, termination_reason: null, ...overrides,
  };
}

const serverQuestion = {
  id: 'round-token-1', question_text: 'Server question', question_number: 1, image_url: null,
  choices: [
    { id: 'choice-token-1', choice_text: 'Server choice A', sort_order: 0 },
    { id: 'choice-token-2', choice_text: 'Server choice B', sort_order: 1 },
  ],
};

async function openCreateRoom() {
  await renderLobby();
  fireEvent.click(screen.getByRole('button', { name: 'Create Room' }));
  await settle();
  return screen.getByRole('dialog');
}

async function openJoinByCode(code: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Join Room' }));
  await flush();
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Invitation code'), { target: { value: code } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Join Room' }));
  await settle();
}

async function openLegacyRoom() {
  fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
  await settle();
}

async function resume() {
  mocks.room.status = 'active';
  await renderLobby();
  if (mocks.room.creator_id !== 'me') await openLegacyRoom();
  await settle();
}

function privateRoom(overrides: Partial<PrivateRoom> = {}): PrivateRoom {
  return {
    room_id: 'private-1', version: 'version-1', state: 'private_room_waiting', is_host: true,
    question_count: 5, seconds_per_question: 30, subject_id: null, subject_name: null, invite_id: 'issue-1',
    host: { name: 'Host Name', avatar_url: null, rating: 1000, placements: 0, ready: false, score: 0 },
    guest: null, draw: false, you_won: null, you_agreed: null, opponent_agreed: null, rematch_available: false,
    ...overrides,
  };
}

const guest = { name: 'Guest Name', avatar_url: null, rating: 1020, placements: 1, ready: false, score: 0 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  window.localStorage.removeItem('manabi-battle-sound');
  invalidatePracticeQuestionCache();
  mocks.room.id = 'room-1';
  mocks.room.status = 'waiting';
  mocks.balance = 100;
  mocks.questionCount = 1;
  mocks.room.time_per_question_seconds = 30;
  mocks.room.wager_points = 50;
  mocks.room.creator_id = 'me';
  mocks.room.opponent_id = 'them';
  mocks.room.winner_id = null;
  mocks.room.abandoning_user_id = null;
  mocks.room.abandonment_deadline_at = null;
  mocks.matchRooms = [];
  mocks.realtimeSignal = undefined;
  mocks.answers = [{ user_id: 'them', question_id: 'q1', selected_choice_id: 'a1', is_correct: true }];
  mocks.channel.mockImplementation((name: string) => {
    let presenceSync: (() => void) | undefined;
    const channel = {
      on: (event: string, config: { event?: string; table?: string }, callback?: () => void) => {
        if (event === 'presence' && config.event === 'sync') presenceSync = callback;
        if (event === 'postgres_changes' && config.table === 'battle_round_signals') mocks.realtimeSignal = callback;
        return channel;
      },
      subscribe: (callback?: (status: string) => void) => {
        callback?.('SUBSCRIBED');
        if (name === 'battle-online-users') presenceSync?.();
        return channel;
      },
      presenceState: () => ({
        me: [{ user_id: 'me' }, { user_id: 'me' }],
        them: [{ user_id: 'them' }],
      }),
      track: vi.fn().mockResolvedValue('ok'),
      untrack: vi.fn().mockResolvedValue('ok'),
    };
    return channel;
  });
  mocks.rpc.mockImplementation(async (name: string) => ({ data: name === 'get_ranked_leaderboard' ? mocks.rankings : [], error: null }));
  mocks.getRank.mockResolvedValue({ data: { rating: 1000, placement_matches_completed: 0,
    wins: 0, losses: 0, matches_played: 0, current_win_streak: 0 }, error: null });
  mocks.rankedProfile.mockResolvedValue({ data: { rating: 1000, highest_rating: 1000, highest_placed_rating: null,
    placement_matches_completed: 0, ranking_position: null, wins: 0, losses: 0, draws: 0, matches_played: 0,
    current_win_streak: 0, longest_win_streak: 0, net_ranked_coins: 0 }, error: null });
  mocks.reviewRound.mockResolvedValue({ data: [], error: null });
  mocks.submit.mockImplementation(async (_room, question, choice) => {
    mocks.answers.push({ user_id: 'me', question_id: question, selected_choice_id: choice, is_correct: choice === 'a1' });
    return { ...mocks.room };
  });
  mocks.create.mockImplementation(async (wager: number) => ({ ...mocks.room, wager_points: wager }));
  mocks.getMatchmaking.mockResolvedValue({ data: { status: 'idle' }, error: null });
  mocks.findMatch.mockResolvedValue({ data: searching(), error: null });
  mocks.cancelMatch.mockResolvedValue({ data: { status: 'idle' }, error: null });
  mocks.privateRpc.mockResolvedValue({ data: null, error: null });
  mocks.readRound.mockImplementation(async (_name, args: { target_match_id: string }) => ({
    data: onlineRound({ match_id: args.target_match_id }), error: null,
  }));
  mocks.join.mockImplementation(async () => {
    mocks.room.opponent_id = 'me';
    mocks.room.status = 'active';
    return { ...mocks.room };
  });
  mocks.cancel.mockResolvedValue({ ...mocks.room, status: 'completed' });
  mocks.expire.mockResolvedValue(0);
  mocks.expireAbandoned.mockResolvedValue(0);
  mocks.leave.mockImplementation(async () => {
    mocks.room.abandoning_user_id = 'me';
    mocks.room.abandonment_deadline_at = new Date(Date.now() + 180_000).toISOString();
    return { ...mocks.room };
  });
  mocks.rejoin.mockImplementation(async () => {
    mocks.room.abandoning_user_id = null;
    mocks.room.abandonment_deadline_at = null;
    return { ...mocks.room };
  });
  mocks.abandon.mockImplementation(async () => {
    mocks.room.status = 'completed';
    mocks.room.winner_id = 'them';
    return { ...mocks.room };
  });
  mocks.complete.mockImplementation(async () => { mocks.room.status = 'completed'; return { ...mocks.room, winner_id: 'them' }; });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function startTraining(difficulty = 'hard') {
  fireEvent.change(screen.getByRole('combobox', { name: 'Training difficulty' }), { target: { value: difficulty } });
  fireEvent.click(screen.getByRole('button', { name: 'Start training' }));
  await settle();
}

function useTrainingClock() {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
}

it('plays and reviews a hard training battle at zero balance without online battle writes', async () => {
  useTrainingClock();
  mocks.balance = 0;
  mocks.questionCount = 5;
  vi.spyOn(Math, 'random').mockReturnValue(0.7);
  const activity = vi.spyOn(window, 'dispatchEvent');
  await renderLobby();
  mocks.expire.mockClear();
  mocks.getMatchmaking.mockClear();
  await startTraining();

  expect(screen.getByText('Computer')).toBeTruthy();
  expect(screen.getByText('The computer is thinking…')).toBeTruthy();
  for (let round = 0; round < 5; round += 1) {
    fireEvent.click(screen.getByRole('button', { name: /Answer A/ }));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Answer B/ }).disabled).toBe(true);
    await tick(5);
    expect(screen.getByText('The computer is thinking…')).toBeTruthy();
    expect(screen.queryByText('Correct')).toBeNull();
    await tick(1);
    expect(screen.getByText('Correct')).toBeTruthy();
    await tick(1);
  }
  expect(screen.getByRole('heading', { name: 'Draw' })).toBeTruthy();
  const review = screen.getByRole('region', { name: 'Review answers' });
  fireEvent.click(within(review).getByText('Question 1'));
  expect(within(review).getAllByText('English explanation')).toHaveLength(5);
  expect(within(review).getAllByText('Correct answer')).toHaveLength(5);
  expect(within(review).queryByText('Original explanation')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
  await settle();
  expect(screen.getByText('Computer')).toBeTruthy();
  expect(screen.getByText('Round 1 of 5')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Review answers' })).toBeNull();
  expect(mocks.findMatch).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.submit).not.toHaveBeenCalled();
  expect(mocks.complete).not.toHaveBeenCalled();
  expect(mocks.expire).not.toHaveBeenCalled();
  expect(mocks.getMatchmaking).not.toHaveBeenCalled();
  expect(activity.mock.calls.some(([event]) => event.type === PRACTICE_PROGRESS_CHANGED_EVENT)).toBe(false);
});

it('lets the computer finish first and reviews a timed-out player answer', async () => {
  useTrainingClock();
  mocks.questionCount = 5;
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  await renderLobby();
  await startTraining('easy');
  await tick(10);
  expect(screen.getByText('The computer has finished.')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: /Answer B/ }).disabled).toBe(false);
  expect(screen.queryByText('Incorrect')).toBeNull();
  await tick(20);
  expect(screen.getByText('Unanswered')).toBeTruthy();

  await tick(1);
  for (let round = 1; round < 5; round += 1) {
    fireEvent.click(screen.getByRole('button', { name: /Answer B/ }));
    await tick(11);
  }
  const review = screen.getByRole('region', { name: 'Review answers' });
  const first = within(review).getByText('Question 1').closest('details')!;
  fireEvent.click(within(first).getByText('Question 1'));
  expect(within(first).getByText('Your answer').nextElementSibling?.textContent).toBe('Unanswered');
  expect(within(first).getByText('Computer’s answer').nextElementSibling?.textContent).toBe('Answer B');
  expect(within(first).getByText('Correct answer').nextElementSibling?.textContent).toBe('Answer A');
});

it('discards a training round when leaving before the computer answers', async () => {
  useTrainingClock();
  mocks.questionCount = 5;
  vi.spyOn(Math, 'random').mockReturnValue(0.7);
  await renderLobby();
  await startTraining();
  fireEvent.click(screen.getByRole('button', { name: /Answer A/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Leave Battle' }));
  await settle();
  expect(screen.getByRole('button', { name: 'Leaderboard' })).toBeTruthy();
  await startTraining();
  await tick(8);
  expect(screen.getByText('Round 1 of 5')).toBeTruthy();
  expect(screen.getByText('The computer has finished.')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: /Answer A/ }).disabled).toBe(false);
  expect(mocks.leave).not.toHaveBeenCalled();
  expect(mocks.submit).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------- Lobby

it('hands a ranked countdown to the server-controlled arena and reveals only the locked round', async () => {
  useTrainingClock();
  let snapshot = onlineRound();
  const snapshotResponse = () => ({ data: { ...snapshot, server_time: new Date().toISOString() }, error: null });
  mocks.getMatchmaking.mockResolvedValue({ data: offerStatus(rankedOffer({ state: 'countdown' })), error: null });
  mocks.readRound.mockImplementation(async () => snapshotResponse());
  await renderLobby();
  expect(screen.getByRole('timer').textContent).toBe('3');
  expect(screen.queryByText('Server question')).toBeNull();
  await tick(1);
  expect(screen.getByRole('timer').textContent).toBe('2');
  await tick(1);
  expect(screen.getByRole('timer').textContent).toBe('1');
  await tick(1);
  expect(screen.getByText('START')).toBeTruthy();

  const started = { ...snapshot, question: serverQuestion, state: 'active' as const, revision: 2,
    phase_ends_at: new Date(Date.now() + 30_000).toISOString() };
  snapshot = started;
  await act(async () => { mocks.realtimeSignal?.({ new: { revision: 99, explanation: 'Untrusted broadcast text' } }); });
  expect(screen.getByText('Server question')).toBeTruthy();
  expect(screen.queryByText('Untrusted broadcast text')).toBeNull();
  expect(screen.queryByText('Test question')).toBeNull();

  const answered = { ...started, your_choice_id: 'choice-token-1', revision: 3 };
  mocks.submitRound.mockResolvedValueOnce({ data: { error: null, battle: answered }, error: null });
  snapshot = answered;
  fireEvent.click(screen.getByRole('button', { name: /Server choice A/ }));
  await settle();
  expect(mocks.submitRound).toHaveBeenCalledWith('submit_online_battle_round_answer', {
    target_match_id: 'ranked-room', target_question: 'round-token-1', selected_choice: 'choice-token-1', display_language: 'en',
  });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: /Server choice B/ }).disabled).toBe(true);
  expect(screen.queryByRole('region', { name: 'Round feedback' })).toBeNull();
  expect(mocks.submit).not.toHaveBeenCalled();

  snapshot = { ...answered, revision: 4, state: 'round_results', player_score: 1, opponent_submitted: true,
    round_result: { opponent_choice_id: 'choice-token-2', correct_choice_ids: ['choice-token-1'], explanation: 'Saved server explanation' } };
  await tick(1);
  const feedback = screen.getByRole('region', { name: 'Round feedback' });
  expect(within(feedback).getByText('Server choice B')).toBeTruthy();
  expect(within(feedback).getByText('Saved server explanation')).toBeTruthy();
  snapshot = started;
  await tick(1);
  expect(screen.getByText('Saved server explanation')).toBeTruthy();

  mocks.getMatchmaking.mockResolvedValue({ data: { status: 'idle' }, error: null });
  snapshot = onlineRound({ revision: 20, state: 'completed', starts_at: null, phase_ends_at: null,
    player_score: 4, opponent_score: 1, outcome: 'win', net_rp: 16, net_mc: 50,
    summary: { duration_seconds: 75, correct: 4, incorrect: 1, unanswered: 0,
      rp_before: 1390, rp_after: 1406, placements_before: 5, placements_after: 5, mc_before: 100, mc_after: 150 },
  });
  await tick(4);
  expect(screen.getByRole('heading', { name: 'Victory' })).toBeTruthy();
  expect(screen.getByText('+16 RP')).toBeTruthy();
  expect(screen.getByText('+50 MC')).toBeTruthy();
  expect(screen.getByText('100 MC')).toBeTruthy();
  expect(screen.getByText('150 MC')).toBeTruthy();
  expect(screen.getByText('Duration 1:15')).toBeTruthy();
  expect(screen.getByText('Rank promotion')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss rank change' }));
  expect(screen.queryByText('Rank promotion')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Victory' }));

  mocks.reviewRound.mockResolvedValue({ data: [{ round_number: 1,
    question: { ...serverQuestion, choices: serverQuestion.choices.map((choice, index) => ({ ...choice, is_correct: index === 0 })) },
    player_choice_id: 'choice-token-1', opponent_choice_id: 'choice-token-2', explanation: 'Saved explanation',
  }], error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Review answers' }));
  await settle();
  const review = screen.getByRole('region', { name: 'Review answers' });
  expect(document.activeElement).toBe(within(review).getByRole('heading'));
  expect(within(review).getByText('Saved explanation')).toBeTruthy();
  expect(mocks.reviewRound).toHaveBeenCalledWith('get_online_battle_review', { target_match_id: 'ranked-room', display_language: 'en' });
  fireEvent.click(screen.getByRole('button', { name: 'Return to Lobby' }));
  await settle();
  expect(screen.getByRole('button', { name: 'Leaderboard' })).toBeTruthy();
});

it('refetches after connectivity returns and restores an accepted answer', async () => {
  useTrainingClock();
  mocks.getMatchmaking.mockResolvedValueOnce({ data: offerStatus(rankedOffer({ state: 'active' })), error: null });
  const started = onlineRound({ question: serverQuestion, state: 'active', revision: 2,
    starts_at: new Date(Date.now() - 5000).toISOString(), phase_ends_at: new Date(Date.now() + 25_000).toISOString() });
  mocks.readRound.mockResolvedValueOnce({ data: started, error: null });
  mocks.readRound.mockResolvedValueOnce({ data: null, error: { message: 'Connection lost' } });
  mocks.readRound.mockResolvedValue({ data: { ...started, your_choice_id: 'choice-token-1', revision: 3 }, error: null });
  await renderLobby();
  await tick(1);
  expect(screen.getByRole('alert').textContent).toContain('Connection interrupted');
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Answer received. Waiting for the round to finish.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Server choice B/ }));
  expect(mocks.submitRound).not.toHaveBeenCalled();
});

it('shows the opponent’s reconnect deadline and keeps the round timer running', async () => {
  useTrainingClock();
  mocks.getMatchmaking.mockResolvedValue({ data: offerStatus(rankedOffer({ state: 'active' })), error: null });
  const started = onlineRound({
    question: serverQuestion, state: 'active', revision: 2, starts_at: new Date(Date.now() - 5000).toISOString(),
    phase_ends_at: new Date(Date.now() + 25_000).toISOString(), opponent_reconnect_by: new Date(Date.now() + 60_000).toISOString(),
  });
  mocks.readRound.mockImplementation(async () => ({ data: { ...started, server_time: new Date().toISOString() }, error: null }));
  await renderLobby();
  expect(screen.getByText('Your opponent disconnected. They have 60s to return.')).toBeTruthy();
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
  await tick(4);
  expect(screen.getByText('Your opponent disconnected. They have 56s to return.')).toBeTruthy();
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('21');

  mocks.readRound.mockResolvedValue({ data: { ...started, revision: 3, opponent_reconnect_by: null,
    server_time: new Date().toISOString() }, error: null });
  await tick(1);
  expect(screen.queryByText(/Your opponent disconnected/)).toBeNull();
});

it('requires explicit surrender consent after activation, including a stale prestart cancellation', async () => {
  mocks.getMatchmaking.mockResolvedValue({ data: offerStatus(rankedOffer({ state: 'countdown' })), error: null });
  const prestart = onlineRound();
  const started = onlineRound({
    state: 'active', revision: 2, question: serverQuestion, starts_at: new Date().toISOString(),
    phase_ends_at: new Date(Date.now() + 30_000).toISOString(),
  });
  mocks.readRound.mockResolvedValue({ data: prestart, error: null });
  mocks.surrenderRound.mockResolvedValueOnce({ data: { error: 'battleStarted', battle: started }, error: null });
  await renderLobby();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel match' }));
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel match' }));
  await settle();
  expect(mocks.surrenderRound).toHaveBeenCalledWith('surrender_online_battle', {
    target_match_id: 'ranked-room', allow_forfeit: false, display_language: 'en',
  });
  expect(screen.getByRole('alert').textContent).toContain('The match has started.');
  expect(mocks.surrenderRound).toHaveBeenCalledTimes(1);

  mocks.surrenderRound.mockResolvedValueOnce({ data: { error: null, battle: onlineRound({
    state: 'forfeited', revision: 3, phase_ends_at: null, outcome: 'loss', net_rp: -16, net_mc: -50, termination_reason: 'surrender',
  }) }, error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Surrender' }));
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Surrender' }));
  await settle();
  expect(mocks.surrenderRound).toHaveBeenLastCalledWith('surrender_online_battle', {
    target_match_id: 'ranked-room', allow_forfeit: true, display_language: 'en',
  });
  expect(screen.getByRole('heading', { name: 'Defeat' })).toBeTruthy();
  expect(screen.getByText('The match ended by surrender.')).toBeTruthy();
  expect(screen.getByText('-16 RP')).toBeTruthy();
  expect(screen.getByText('-50 MC')).toBeTruthy();
});

it('shows the server rating and placement progress without substituting the coin balance', async () => {
  mocks.balance = 0;
  await renderLobby();
  fireEvent.click(screen.getByRole('button', { name: /View details/ }));
  const playerDetails = within(document.getElementById('battle-player-details')!);

  expect(screen.getByText('1,000 RP')).toBeTruthy();
  expect(screen.getByText('0 pts')).toBeTruthy();
  expect(screen.getByText('Unranked')).toBeTruthy();
  expect(screen.getByText('0/5 placement matches')).toBeTruthy();
  expect(playerDetails.queryByText('Me')).toBeNull();
  expect(playerDetails.queryByText('0 pts')).toBeNull();
  expect(playerDetails.queryByRole('img')).toBeNull();
});

it('shows the earned badge once placement is complete', async () => {
  mocks.getRank.mockResolvedValue({ data: { rating: 1400, placement_matches_completed: 5,
    wins: 3, losses: 1, matches_played: 5, current_win_streak: 2 }, error: null });
  await renderLobby();
  fireEvent.click(screen.getByRole('button', { name: /View details/ }));

  expect(screen.getByText('1,400 RP')).toBeTruthy();
  expect(screen.getByText('Diamond')).toBeTruthy();
  expect(screen.getByText('200 RP to Master')).toBeTruthy();
  expect(screen.getByText('60%')).toBeTruthy();
  expect(screen.queryByText(/placement matches/)).toBeNull();
});

it('keeps the lobby available when the rating endpoint is unavailable', async () => {
  mocks.getRank.mockResolvedValue({ data: null, error: { message: 'Rating endpoint unavailable' } });
  await renderLobby();
  fireEvent.click(screen.getByRole('button', { name: /View details/ }));

  expect(screen.getByText('Rank Points are unavailable.')).toBeTruthy();
  expect(screen.queryByText('1,000 RP')).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Start training' }).disabled).toBe(false);
});

it('opens ranked leaderboard and caller history using the new battle records', async () => {
  await renderLobby();

  fireEvent.click(screen.getByRole('button', { name: 'Leaderboard' }));
  await settle();
  const leaderboard = screen.getByRole('region', { name: 'Leaderboard' });
  expect(within(leaderboard).getByText('Alice')).toBeTruthy();
  expect(within(leaderboard).getByText('1,500 RP')).toBeTruthy();
  const stats = screen.getByRole('region', { name: 'Your ranked stats' });
  expect(within(stats).getByText('0%')).toBeTruthy();
  expect(within(stats).getByText('0/5 placement matches')).toBeTruthy();
  expect(mocks.rpc).toHaveBeenCalledWith('get_ranked_leaderboard', { page_size: 11, page_offset: 0 });
  fireEvent.click(screen.getByRole('button', { name: 'Battle History' }));
  await settle();
  expect(screen.getByText('Your completed battles will appear here.')).toBeTruthy();
  expect(mocks.rpc).toHaveBeenCalledWith('get_battle_history', {
    page_size: 11, page_offset: 0, mode_filter: null, outcome_filter: null,
  });
});

it('keeps the caller’s ranked position and totals visible when paging the leaderboard', async () => {
  await renderLobby();
  const players = Array.from({ length: 10 }, (_, index) => ({
    ...mocks.rankings[0], user_id: `p${index}`, name: `Player ${index + 1}`, ranking_position: index + 1,
  }));
  const me = { ...mocks.rankings[1], ranking_position: 11 };
  mocks.rpc.mockImplementation(async (_name: string, args: { page_offset: number }) => ({
    data: args.page_offset === 0 ? [...players, me] : [me], error: null,
  }));
  mocks.rankedProfile.mockResolvedValue({ data: {
    rating: 1220, highest_rating: 1430, highest_placed_rating: 1320, placement_matches_completed: 5,
    ranking_position: 11, wins: 3, losses: 1, draws: 2, matches_played: 6, current_win_streak: 1,
    longest_win_streak: 3, net_ranked_coins: -40,
  }, error: null });

  fireEvent.click(screen.getByRole('button', { name: 'Leaderboard' }));
  await settle();
  const stats = screen.getByRole('region', { name: 'Your ranked stats' });
  expect(within(stats).getByText('#11')).toBeTruthy();
  expect(within(stats).getByText('1,430 RP')).toBeTruthy();
  expect(within(stats).getByText('50%')).toBeTruthy();
  expect(within(stats).getByText('-40 MC')).toBeTruthy();
  expect(within(stats).queryByText('Diamond')).toBeNull();
  expect(screen.getByRole('list').children.length).toBe(10);
  expect(screen.queryByText('Me', { selector: 'li p' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await settle();
  expect(screen.getByText('Page 2')).toBeTruthy();
  expect(within(screen.getByRole('list')).getByText('You')).toBeTruthy();
  expect(within(stats).getByText('#11')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next' }).disabled).toBe(true);
  expect(mocks.rpc).toHaveBeenCalledWith('get_ranked_leaderboard', { page_size: 11, page_offset: 10 });
});

it('pages history and resets to page one when filtering legacy results', async () => {
  await renderLobby();
  const date = '2026-12-01T06:16:00Z';
  const ranked = { match_id: 'rated-1', mode: 'ranked', state: 'forfeited', opponent_name: 'Rated rival',
    played_at: date, player_score: 2, opponent_score: 1, outcome: 'forfeit_win', rating_delta: 16, coin_delta: 25 };
  const legacy = { ...ranked, match_id: 'archive', opponent_name: 'Legacy opponent', mode: 'legacy',
    outcome: 'win', state: 'completed', rating_delta: null, coin_delta: null };
  mocks.rpc.mockImplementation(async (_name: string, args: { page_offset: number; mode_filter: string | null; outcome_filter: string | null }) => ({
    data: args.outcome_filter === 'cancelled' ? [] : args.mode_filter === 'legacy' || args.page_offset === 10 ? [legacy]
      : [...Array.from({ length: 10 }, (_, index) => ({ ...ranked, match_id: `rated${index}` })), legacy],
    error: null,
  }));

  fireEvent.click(screen.getByRole('button', { name: 'Battle History' }));
  await settle();
  const history = screen.getByRole('region', { name: 'Battle History' });
  const first = within(history).getAllByRole('listitem')[0];
  expect(within(first).getByText('Win by forfeit')).toBeTruthy();
  expect(within(first).getByText('+16 RP')).toBeTruthy();
  expect(within(first).getByText('+25 MC')).toBeTruthy();
  expect(first.querySelector('time')?.getAttribute('datetime')).toBe(date);
  fireEvent.click(within(history).getByRole('button', { name: 'Next' }));
  await settle();
  const archived = within(history).getByRole('listitem');
  expect(within(archived).getByText('Legacy')).toBeTruthy();
  expect(within(archived).getAllByText('—')).toHaveLength(2);
  fireEvent.change(within(history).getByRole('combobox', { name: 'Battle mode' }), { target: { value: 'legacy' } });
  fireEvent.change(within(history).getByRole('combobox', { name: 'Result' }), { target: { value: 'cancelled' } });
  await settle();
  expect(within(history).getByText('No battles match these filters.')).toBeTruthy();
  expect(mocks.rpc).toHaveBeenLastCalledWith('get_battle_history', {
    page_size: 11, page_offset: 0, mode_filter: 'legacy', outcome_filter: 'cancelled',
  });
});

it('shows a deduplicated online-user count above the lobby shortcuts', async () => {
  await renderLobby();

  const onlineCounts = screen.getAllByText('2 users online');
  const onlineCount = onlineCounts[onlineCounts.length - 1];
  const rankings = screen.getByRole('button', { name: 'Leaderboard' });
  expect(onlineCount.compareDocumentPosition(rankings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('remembers the mute preference across lobby mounts', async () => {
  const { unmount } = render(<BattlePage currentPage="battle" onNavigate={() => {}} />);
  await settle();
  const toggle = () => screen.getByRole('button', { name: 'Sounds' });
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(toggle());
  expect(toggle().getAttribute('aria-pressed')).toBe('true');
  unmount();
  await renderLobby();
  expect(toggle().getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(toggle());
  expect(window.localStorage.getItem('manabi-battle-sound')).toBe('off');
});

describe('lobby dialogs', () => {
  it('opens the private-room setup from the Create Room button', async () => {
    const dialog = await openCreateRoom();
    expect(within(dialog).getByRole('button', { name: /Create Room/ })).toBeTruthy();
    expect(within(dialog).getByLabelText('Question count')).toBeTruthy();
    expect(within(dialog).queryByLabelText(/wager/i)).toBeNull();
  });


  it('queues with one click at zero MC and sends only a search identifier on heartbeat', async () => {
    mocks.balance = 0;
    await renderLobby();
    fireEvent.click(screen.getByRole('button', { name: 'Find Match' }));
    await settle();
    expect(mocks.findMatch).toHaveBeenCalledWith('find_ranked_match', undefined);
    expect(screen.getByText('Rating range ±100 RP')).toBeTruthy();
    expect(screen.getByText('1,000 RP')).toBeTruthy();

    mocks.findMatch.mockResolvedValue({ data: searching(5), error: null });
    await tick(5);
    expect(mocks.findMatch).toHaveBeenNthCalledWith(2, 'find_ranked_match', { search_id: 'search-1' });
    expect(screen.getByText('Elapsed 5s')).toBeTruthy();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('offers choices at 60 seconds and keeps searching without substituting a bot', async () => {
    await renderLobby();
    mocks.findMatch.mockResolvedValue({ data: searching(55, 400), error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Find Match' }));
    await settle();
    expect(screen.queryByRole('button', { name: 'Continue searching' })).toBeNull();
    mocks.findMatch.mockResolvedValue({ data: searching(60, 400), error: null });
    await tick(5);
    expect(screen.getByRole('button', { name: 'Play training battle' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel search' })).toBeTruthy();
    expect(screen.getByText('Rating range ±400 RP')).toBeTruthy();
    expect(screen.queryByText('Test question')).toBeNull();
    expect(mocks.cancelMatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Continue searching' }));
    await tick(5);
    expect(mocks.findMatch).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button', { name: 'Continue searching' })).toBeNull();
    expect(screen.getByText('Searching for a ranked opponent')).toBeTruthy();
  });

  it('waits for the server to cancel ranked search before entering training', async () => {
    mocks.questionCount = 5;
    mocks.findMatch.mockResolvedValue({ data: searching(60, 400), error: null });
    let finishCancel!: (value: { data: { status: string }; error: null }) => void;
    mocks.cancelMatch.mockReturnValueOnce(new Promise(resolve => { finishCancel = resolve; }));
    await renderLobby();
    fireEvent.click(screen.getByRole('button', { name: 'Find Match' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Play training battle' }));
    await settle();
    expect(mocks.cancelMatch).toHaveBeenCalledWith('cancel_ranked_matchmaking', { search_id: 'search-1' });
    expect(screen.queryByText('Test question')).toBeNull();

    await act(async () => { finishCancel({ data: { status: 'idle' }, error: null }); });
    await settle();
    expect(screen.getByText('Test question')).toBeTruthy();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.respond).not.toHaveBeenCalled();
  });

  it('keeps an already committed match when training races queue cancellation', async () => {
    mocks.questionCount = 5;
    mocks.findMatch.mockResolvedValue({ data: searching(60, 400), error: null });
    mocks.cancelMatch.mockResolvedValueOnce({ data: offerStatus(rankedOffer({ state: 'active' })), error: null });
    await renderLobby();
    fireEvent.click(screen.getByRole('button', { name: 'Find Match' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Play training battle' }));
    await settle();
    expect(screen.getByText('Battle starts in')).toBeTruthy();
    expect(screen.queryByText('Test question')).toBeNull();
  });

  it('shows the offer, waits for both players, and confirms the committed match', async () => {
    mocks.findMatch.mockResolvedValue({ data: offerStatus(), error: null });
    mocks.respond.mockResolvedValueOnce({ data: rankedOffer({ you_accepted: true }), error: null });
    await renderLobby();
    fireEvent.click(screen.getByRole('button', { name: 'Find Match' }));
    await settle();
    expect(screen.getByText('Ranked match found')).toBeTruthy();
    expect(screen.getByText('Rival')).toBeTruthy();
    expect(screen.getByRole('timer').textContent).toBe('10s to respond');
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await settle();
    expect(mocks.respond).toHaveBeenCalledWith('respond_to_ranked_offer', { target_room_id: 'ranked-room', accept_offer: true });
    expect(screen.getByText('Waiting for your opponent to accept.')).toBeTruthy();

    mocks.findMatch.mockResolvedValue({ data: offerStatus(rankedOffer({ state: 'active', you_accepted: true, opponent_accepted: true })), error: null });
    await tick(1);
    expect(screen.getByText('Battle starts in')).toBeTruthy();
    expect(mocks.join).not.toHaveBeenCalled();
  });

  it('returns an accepting player to their existing search when the other player times out', async () => {
    mocks.getMatchmaking.mockResolvedValueOnce({ data: offerStatus(rankedOffer({ you_accepted: true })), error: null });
    mocks.findMatch.mockResolvedValue({ data: searching(12, 200), error: null });
    await renderLobby();
    expect(screen.getByText('Rival')).toBeTruthy();
    await tick(1);
    expect(screen.getByText('The offer ended. Your search is continuing with your original queue time.')).toBeTruthy();
    expect(screen.getByText('Rating range ±200 RP')).toBeTruthy();
  });

  it('shows a temporary connection error while retaining the current search', async () => {
    await renderLobby();
    fireEvent.click(screen.getByRole('button', { name: 'Find Match' }));
    await settle();
    mocks.findMatch.mockResolvedValueOnce({ data: null, error: { message: 'Matchmaking connection lost' } });
    await tick(5);
    expect(screen.getByRole('alert').textContent).toContain('Matchmaking could not connect');
    expect(screen.getByRole('button', { name: 'Cancel search' })).toBeTruthy();
    await tick(5);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('cancels an unassigned search with no wager refund', async () => {
    await renderLobby();
    fireEvent.click(screen.getByRole('button', { name: 'Find Match' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel search' }));
    await settle();
    expect(mocks.cancelMatch).toHaveBeenCalledWith('cancel_ranked_matchmaking', { search_id: 'search-1' });
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Leaderboard' })).toBeTruthy();
  });



  it('validates the code length and closes the dialog on request', async () => {
    await renderLobby();
    fireEvent.click(screen.getByRole('button', { name: 'Join Room' }));
    await flush();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText('Invitation code')).toBeTruthy();
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Join Room' }).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a generic invalid-code error and a localized throttle response', async () => {
    mocks.privateRpc.mockImplementation(async (name: string) => ({
      data: name === 'join_private_room' ? { error: 'invalidCode' } : null, error: null,
    }));
    await renderLobby();
    await openJoinByCode('zzz999');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('alert').textContent).toBe('This invitation code is invalid or has expired.');
    mocks.privateRpc.mockResolvedValueOnce({ data: { error: 'rateLimited', retry_after_seconds: 45 }, error: null });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Join Room' }));
    await settle();
    expect(within(dialog).getByRole('alert').textContent).toBe('Too many invalid attempts. Try again in 45s.');
    expect(mocks.join).not.toHaveBeenCalled();
  });

  it('joins by a normalized six-character code and gives a guest readiness controls', async () => {
    const joined = privateRoom({ state: 'ready', is_host: false, invite_id: null, guest });
    mocks.privateRpc.mockImplementation(async (name: string) => ({
      data: name === 'join_private_room' ? { room: joined } : null, error: null,
    }));
    await renderLobby();
    await openJoinByCode('abc234');
    expect(mocks.privateRpc).toHaveBeenCalledWith('join_private_room', { invitation_code: 'ABC234' });
    expect(screen.getByText('Host Name')).toBeTruthy();
    expect(screen.getByText('Guest Name')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start battle' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit settings' })).toBeNull();
    expect(screen.queryByText('Invitation code')).toBeNull();

    mocks.privateRpc.mockResolvedValueOnce({ data: { ...joined, guest: { ...guest, ready: true } }, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Mark ready' }));
    await settle();
    expect(mocks.privateRpc).toHaveBeenCalledWith('set_private_room_ready', {
      target_room_id: 'private-1', expected_version: 'version-1', player_ready: true,
    });
    expect(screen.getByRole('button', { name: 'Mark not ready' })).toBeTruthy();
  });
});

describe('private rooms', () => {
  it('creates a private room with selected rules at zero coins and offers to copy the host code', async () => {
    mocks.balance = 0;
    const dialog = await openCreateRoom();
    fireEvent.change(within(dialog).getByLabelText('Question count'), { target: { value: '10' } });
    fireEvent.change(within(dialog).getByLabelText('Time per question'), { target: { value: '60' } });
    fireEvent.change(within(dialog).getByLabelText('Subject'), { target: { value: 'tech' } });
    mocks.privateRpc.mockResolvedValueOnce({ data: { room: privateRoom({
      question_count: 10, seconds_per_question: 60, subject_id: 'tech', subject_name: 'Technology',
    }), code: 'ABC234' }, error: null });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create Room' }));
    await settle();
    expect(mocks.privateRpc).toHaveBeenCalledWith('create_private_room', {
      question_count: 10, seconds_per_question: 60, subject_id: 'tech',
    });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(screen.getByText('ABC234')).toBeTruthy();
    expect(screen.getByText('Technology')).toBeTruthy();
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
      await settle();
      expect(writeText).toHaveBeenCalledWith('ABC234');
      expect(screen.getByText('Code copied.')).toBeTruthy();
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('guards concurrent private-room creation submissions', async () => {
    let resolveCreate!: (value: { data: { room: PrivateRoom; code: string }; error: null }) => void;
    const dialog = await openCreateRoom();
    mocks.privateRpc.mockReturnValueOnce(new Promise(resolve => { resolveCreate = resolve; }));
    const button = within(dialog).getByRole('button', { name: 'Create Room' });
    fireEvent.click(button);
    fireEvent.click(button);
    await flush();
    expect(mocks.privateRpc.mock.calls.filter(([name]) => name === 'create_private_room')).toHaveLength(1);
    await act(async () => { resolveCreate({ data: { room: privateRoom(), code: 'ABC234' }, error: null }); });
    expect(screen.getByText('ABC234')).toBeTruthy();
  });

  it('lets a returning host issue a replacement code, then hides it when a guest joins', async () => {
    const waiting = privateRoom();
    mocks.privateRpc.mockResolvedValue({ data: waiting, error: null });
    await renderLobby();
    expect(screen.queryByRole('button', { name: 'Copy code' })).toBeNull();
    expect(screen.getByText('Generate a new invitation code to invite a guest.')).toBeTruthy();
    const rotated = { ...waiting, invite_id: 'issue-2' };
    mocks.privateRpc.mockResolvedValueOnce({ data: { room: rotated, code: 'XYZ789' }, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Generate code' }));
    await settle();
    expect(mocks.privateRpc).toHaveBeenCalledWith('regenerate_private_room_code', { target_room_id: 'private-1' });
    expect(screen.getByText('XYZ789')).toBeTruthy();

    mocks.privateRpc.mockResolvedValue({ data: { ...rotated, guest, state: 'ready', invite_id: null }, error: null });
    await tick(2);
    expect(screen.queryByText('XYZ789')).toBeNull();
    expect(screen.getByText('Guest Name')).toBeTruthy();
  });

  it('refreshes the readiness flags on a settings change and starts only when both players are ready', async () => {
    const initial = privateRoom({ state: 'ready', invite_id: null, guest: { ...guest, ready: true } });
    mocks.privateRpc.mockResolvedValue({ data: initial, error: null });
    await renderLobby();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Start battle' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }));
    await settle();
    fireEvent.change(screen.getByLabelText('Time per question'), { target: { value: '15' } });
    const saved = { ...initial, version: 'version-2', seconds_per_question: 15, guest };
    mocks.privateRpc.mockResolvedValueOnce({ data: saved, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await settle();
    expect(mocks.privateRpc).toHaveBeenCalledWith('update_private_room', {
      target_room_id: 'private-1', expected_version: 'version-1', question_count: 5, seconds_per_question: 15, subject_id: null,
    });
    expect(screen.getAllByText('Not ready')).toHaveLength(2);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Start battle' }).disabled).toBe(true);

    const bothReady = { ...saved, host: { ...saved.host, ready: true }, guest: { ...guest, ready: true } };
    mocks.privateRpc.mockResolvedValue({ data: bothReady, error: null });
    await tick(2);
    mocks.privateRpc.mockResolvedValueOnce({ data: { ...bothReady, state: 'countdown' }, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Start battle' }));
    await settle();
    expect(mocks.privateRpc).toHaveBeenCalledWith('start_private_room', { target_room_id: 'private-1', expected_version: 'version-2' });
    expect(screen.getByText('Battle starts in')).toBeTruthy();
    expect(mocks.readRound).toHaveBeenCalledWith('get_online_battle_round', { target_match_id: 'private-1', display_language: 'en' });
  });

  it('shows a private result and enters a new lobby only after rematch consent', async () => {
    const result = privateRoom({ state: 'completed', guest, invite_id: null, draw: true, rematch_available: true, opponent_agreed: true });
    mocks.privateRpc.mockResolvedValue({ data: result, error: null });
    await renderLobby();
    expect(screen.getByText('Private battle result')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept rematch' })).toBeTruthy();
    const next = privateRoom({ room_id: 'private-2', state: 'ready', guest, invite_id: null });
    mocks.privateRpc.mockResolvedValueOnce({ data: next, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Accept rematch' }));
    await settle();
    expect(mocks.privateRpc).toHaveBeenCalledWith('respond_private_rematch', { target_room_id: 'private-1', accept_rematch: true });
    expect(screen.getByText('Guest Name')).toBeTruthy();
    expect(screen.queryByText('Private battle result')).toBeNull();

    mocks.privateRpc.mockResolvedValueOnce({ data: null, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }));
    await settle();
    expect(mocks.privateRpc).toHaveBeenCalledWith('leave_private_room', { target_room_id: 'private-2' });
    expect(screen.getByRole('button', { name: 'Leaderboard' })).toBeTruthy();
  });

  it('offers a rematch from the synchronized private result without economy fields', async () => {
    useTrainingClock();
    const active = privateRoom({ state: 'active', guest, invite_id: null });
    const completed = privateRoom({ state: 'completed', guest, invite_id: null, draw: true, rematch_available: true, opponent_agreed: true });
    const next = privateRoom({ room_id: 'private-2', state: 'ready', guest, invite_id: null });
    mocks.privateRpc.mockResolvedValue({ data: active, error: null });
    mocks.readRound.mockResolvedValue({ data: onlineRound({ match_id: 'private-1', mode: 'private' }), error: null });
    await renderLobby();
    mocks.privateRpc.mockResolvedValue({ data: completed, error: null });
    mocks.readRound.mockResolvedValue({ data: onlineRound({ match_id: 'private-1', mode: 'private', state: 'completed',
      revision: 2, phase_ends_at: null, outcome: 'draw',
      summary: { duration_seconds: 60, correct: 2, incorrect: 3, unanswered: 0,
        rp_before: null, rp_after: null, placements_before: null, placements_after: null, mc_before: null, mc_after: null },
    }), error: null });
    await tick(2);
    expect(screen.getByRole('heading', { name: 'Draw' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Rank Points' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Manabi Coins' })).toBeNull();
    mocks.privateRpc.mockResolvedValueOnce({ data: next, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Accept rematch' }));
    await settle();
    expect(screen.getByRole('button', { name: 'Leave room' })).toBeTruthy();
  });

  it('does not list other players’ waiting legacy rooms', async () => {
    mocks.matchRooms = [{ ...mocks.room, id: 'stranger-room', creator_id: 'them', opponent_id: null, status: 'waiting' }];
    await renderLobby();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Join Room' })).toBeTruthy();
  });
});


// ---------------------------------------------------------------- Waiting room

describe('waiting room', () => {
  async function createAndWait() {
    mocks.room.status = 'waiting';
    await renderLobby();
    await openLegacyRoom();
  }

  it('submits exactly one cancellation for repeated refund clicks', async () => {
    let resolveCancel: ((room: typeof mocks.room) => void) | undefined;
    mocks.cancel.mockImplementationOnce(() => new Promise(resolve => { resolveCancel = resolve; }));
    await createAndWait();
    const cancel = screen.getByRole('button', { name: 'Cancel and Refund' });
    fireEvent.click(cancel);
    fireEvent.click(cancel);
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
    resolveCancel?.({ ...mocks.room, status: 'completed' });
    await flush();
  });

  it('returns to the lobby with Check Rooms without cancelling the room', async () => {
    await createAndWait();

    fireEvent.click(screen.getByRole('button', { name: 'Check Rooms' }));
    await settle();

    expect(screen.getByRole('button', { name: 'Leaderboard' })).toBeTruthy();
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.expire).toHaveBeenCalled();
  });

  it('can resume the same owned legacy waiting room', async () => {
    await createAndWait();
    fireEvent.click(screen.getByRole('button', { name: 'Check Rooms' }));
    await settle();

    await openLegacyRoom();

    expect(screen.getByRole('button', { name: 'Cancel and Refund' })).toBeTruthy();
    expect(mocks.join).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- Battle recovery

describe('battle recovery', () => {
  it('persists timed-out questions and settles instead of waiting forever', async () => {
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    await resume();
    await tick(32);
    expect(mocks.submit).toHaveBeenCalledWith('room-1', 'q1', null);
    expect(dispatch.mock.calls.filter(([event]) => event.type === PRACTICE_PROGRESS_CHANGED_EVENT)).toHaveLength(1);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Defeat')).toBeTruthy();
    expect(mocks.channel.mock.calls.filter(([name]) => String(name).startsWith('battle-room-'))).toHaveLength(1);
  });

  it('allows retry after an answer submission fails', async () => {
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    mocks.submit.mockRejectedValueOnce(new Error('Connection lost'));
    await resume();
    fireEvent.click(screen.getByRole('button', { name: /Answer A/ }));
    await flush();
    expect(screen.getByText('Connection lost')).toBeTruthy();
    expect(dispatch.mock.calls.filter(([event]) => event.type === PRACTICE_PROGRESS_CHANGED_EVENT)).toHaveLength(0);
    expect((screen.getByRole('button', { name: /Answer A/ }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Answer A/ }));
    await flush();
    await tick(2);
    expect(dispatch.mock.calls.filter(([event]) => event.type === PRACTICE_PROGRESS_CHANGED_EVENT)).toHaveLength(1);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });

  it('resumes an already answered battle and settles it without another answer', async () => {
    mocks.answers.push({ user_id: 'me', question_id: 'q1', selected_choice_id: null, is_correct: false });
    await resume();
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('retries settlement after a temporary failure', async () => {
    mocks.complete.mockRejectedValueOnce(new Error('Settlement unavailable'));
    mocks.answers.push({ user_id: 'me', question_id: 'q1', selected_choice_id: null, is_correct: false });
    await resume();
    await tick(3);
    expect(mocks.complete).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Defeat')).toBeTruthy();
  });

  it('starts a waiting room through polling without recreating its subscription', async () => {
    mocks.room.status = 'waiting';
    await renderLobby();
    await openLegacyRoom();
    expect(screen.getByText(/The battle starts automatically/)).toBeTruthy();
    mocks.room.status = 'active';
    await tick(3);
    await settle();
    expect(screen.getByText('Test question')).toBeTruthy();
    expect(mocks.channel.mock.calls.filter(([name]) => String(name).startsWith('battle-room-'))).toHaveLength(1);
  });
});

it('automatically opens the battle when an opponent joins the creator room', async () => {
  mocks.room.status = 'active';
  await renderLobby();

  expect(screen.getByText('Test question')).toBeTruthy();
});

it('allows a player to leave and rejoin during the three-minute grace period', async () => {
  await resume();

  fireEvent.click(screen.getByRole('button', { name: 'Leave Battle' }));
  expect(screen.getByText(/rejoin this battle within 3 minutes/i)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Leave' }));
  await flush();

  expect(mocks.leave).toHaveBeenCalledWith('room-1');
  expect(screen.getByRole('button', { name: /Rejoin Battle \(3:00\)/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Rejoin Battle/ }));
  await flush();

  expect(mocks.rejoin).toHaveBeenCalledWith('room-1');
});

it('warns before abandonment and records an immediate loss', async () => {
  await resume();
  fireEvent.click(screen.getByRole('button', { name: 'Leave Battle' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Leave' }));
  await flush();

  fireEvent.click(screen.getByRole('button', { name: 'Abandon Battle' }));
  expect(screen.getByText(/immediately result in a loss/i)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Abandon and Lose' }));
  await flush();

  expect(mocks.abandon).toHaveBeenCalledWith('room-1');
  expect(screen.getByText('Defeat')).toBeTruthy();
});

it.each(['creator', 'opponent'])('uses the room time limit for the %s', async role => {
  mocks.room.time_per_question_seconds = 5;
  if (role === 'opponent') {
    mocks.room.creator_id = 'them';
    mocks.room.opponent_id = 'me';
  }
  await resume();
  await tick(4);
  expect(mocks.submit).not.toHaveBeenCalled();
  await tick(1);
  expect(mocks.submit).toHaveBeenCalledWith('room-1', 'q1', null);
});

// ---------------------------------------------------------------- Result

it.each([
  ['win', 'me', 'Added', '+100 MC', 'Deducted'],
  ['loss', 'them', 'Deducted', '-50 MC', 'Added'],
  ['draw', null, 'Added', '+50 MC', 'Deducted'],
])('shows battle coin changes for a %s', async (_label, winnerId, label, value, absentLabel) => {
  mocks.room.wager_points = 50;
  await resume();
  mocks.room.winner_id = winnerId;
  mocks.room.status = 'completed';
  await tick(3);

  expect(screen.getByText(label)).toBeTruthy();
  expect(screen.getByText(value)).toBeTruthy();
  expect(screen.queryByText(absentLabel)).toBeNull();
});

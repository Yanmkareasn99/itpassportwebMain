import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import BattlePage from '../../src/pages/BattlePage';
import { invalidatePracticeQuestionCache } from '../../src/lib/practice';
import { PRACTICE_PROGRESS_CHANGED_EVENT } from '../../src/lib/practiceProgressEvents';
import type { RankedMatchOffer } from '../../src/lib/rankedOffers';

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
  rankings: [
    { ranking_position: 1, user_id: 'alice', name: 'Alice', win_count: 4, correct_answer_count: 100 },
    { ranking_position: 2, user_id: 'me', name: 'Me', win_count: 3, correct_answer_count: 120 },
  ],
  create: vi.fn(), getMatchmaking: vi.fn(), findMatch: vi.fn(), cancelMatch: vi.fn(), respond: vi.fn(), join: vi.fn(), cancel: vi.fn(), expire: vi.fn(), expireAbandoned: vi.fn(), leave: vi.fn(), rejoin: vi.fn(), abandon: vi.fn(), submit: vi.fn(), complete: vi.fn(), channel: vi.fn(), rpc: vi.fn(),
}));
vi.mock('../../src/contexts/AuthContext', () => {
  const auth = { profile: { id: 'me', name: 'Me' } };
  return { useAuth: () => auth };
});
vi.mock('../../src/contexts/LanguageContext', () => ({ useLanguage: () => ({ language: 'en' }) }));
vi.mock('../../src/components/Layout', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../../src/components/QuestionMedia', () => ({ QuestionImage: () => null, AnswerChoiceContent: () => <span>Answer A</span> }));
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
      let creatorToExclude: string | undefined;
      const data = () => table === 'battle_rooms'
        ? creatorToExclude
          ? mocks.matchRooms.filter(room => room.creator_id !== creatorToExclude)
          : [{ ...mocks.room }]
        : table === 'battle_answers' ? [...mocks.answers] : table === 'questions' ? Array.from({ length: mocks.questionCount }, (_, index) => ({
          id: `q${index + 1}`,
          question_text: 'Test question',
          answer_choices: [{ id: `a${index + 1}`, choice_text: 'Answer A', sort_order: 0, is_correct: true }],
        })) : [];
      const query = {
        select: () => query, eq: () => query, neq: (_column: string, value: string) => { creatorToExclude = value; return query; }, or: () => query, order: () => query, limit: () => query, in: () => query,
        range: () => query,
        single: async () => ({ data: { ...mocks.room }, error: null }),
        then: (resolve: (value: unknown) => void) => Promise.resolve({ data: data(), error: null }).then(resolve),
      };
      return query;
    },
    channel: mocks.channel,
    removeChannel: vi.fn(),
    rpc: (name: string, args?: unknown) => {
      if (name === 'get_player_rating') return { maybeSingle: mocks.getRank };
      if (name === 'get_ranked_matchmaking') return mocks.getMatchmaking(name, args);
      if (name === 'find_ranked_match') return mocks.findMatch(name, args);
      if (name === 'cancel_ranked_matchmaking') return mocks.cancelMatch(name, args);
      if (name === 'respond_to_ranked_offer') return mocks.respond(name, args);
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
  return { status: offer.state === 'active' ? 'active' : 'offer', search_id: 'search-1', heartbeat_seconds: 5, offer };
}

// "1 vs 1 Battle" tile -> create-room dialog. Waits for the balance to load first,
// otherwise the default wager (50) is treated as insufficient.
async function openCreateRoom() {
  await renderLobby();
  fireEvent.click(screen.getByRole('button', { name: /1 vs 1 Battle/ }));
  await flush();
  return screen.getByRole('dialog');
}

// "Join" tile -> room-code dialog -> type the code -> press Join.
async function openJoinByCode(code: string) {
  fireEvent.click(screen.getByRole('button', { name: /Enter room code/ }));
  await flush();
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByPlaceholderText(/room code/i), { target: { value: code } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Join' }));
  await settle();
}

// Opens an existing room. The creator is picked up automatically from the lobby once the
// room is active; the opponent has to enter the room code.
async function resume() {
  mocks.room.status = 'active';
  await renderLobby();
  if (mocks.room.creator_id !== 'me') {
    await openJoinByCode('room-1');
  }
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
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
  mocks.answers = [{ user_id: 'them', question_id: 'q1', selected_choice_id: 'a1', is_correct: true }];
  mocks.channel.mockImplementation((name: string) => {
    let presenceSync: (() => void) | undefined;
    const channel = {
      on: (event: string, config: { event?: string }, callback?: () => void) => {
        if (event === 'presence' && config.event === 'sync') presenceSync = callback;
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
  mocks.rpc.mockResolvedValue({ data: mocks.rankings, error: null });
  mocks.getRank.mockResolvedValue({ data: { rating: 1000, placement_matches_completed: 0 }, error: null });
  mocks.submit.mockImplementation(async (_room, question, choice) => {
    mocks.answers.push({ user_id: 'me', question_id: question, selected_choice_id: choice, is_correct: choice === 'a1' });
    return { ...mocks.room };
  });
  mocks.create.mockImplementation(async (wager: number) => ({ ...mocks.room, wager_points: wager }));
  mocks.getMatchmaking.mockResolvedValue({ data: { status: 'idle' }, error: null });
  mocks.findMatch.mockResolvedValue({ data: searching(), error: null });
  mocks.cancelMatch.mockResolvedValue({ data: { status: 'idle' }, error: null });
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

it('plays and replays a hard training battle at zero balance without online battle writes', async () => {
  mocks.balance = 0;
  mocks.questionCount = 5;
  vi.spyOn(Math, 'random').mockReturnValue(0.7);
  await renderLobby();

  fireEvent.change(screen.getByRole('combobox', { name: 'Difficulty' }), { target: { value: 'hard' } });
  fireEvent.click(screen.getByRole('button', { name: 'Training Battle' }));
  await settle();
  expect(screen.getByText('Computer')).toBeTruthy();

  for (let round = 0; round < 5; round += 1) {
    fireEvent.click(screen.getByRole('button', { name: /Answer A/ }));
    await tick(1);
  }
  expect(screen.getByText('You tied with the system.')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
  await settle();
  expect(screen.getByText('Computer')).toBeTruthy();
  expect(mocks.findMatch).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.submit).not.toHaveBeenCalled();
  expect(mocks.complete).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------- Lobby

it('shows the server rating and placement progress without substituting the coin balance', async () => {
  mocks.balance = 0;
  await renderLobby();

  expect(screen.getByText('Rank Points')).toBeTruthy();
  expect(screen.getByText('1,000 RP')).toBeTruthy();
  expect(screen.getByText('Unranked')).toBeTruthy();
  expect(screen.getByText('0/5 placement matches')).toBeTruthy();
});

it('shows the earned badge once placement is complete', async () => {
  mocks.getRank.mockResolvedValue({ data: { rating: 1400, placement_matches_completed: 5 }, error: null });
  await renderLobby();

  expect(screen.getByText('1,400 RP')).toBeTruthy();
  expect(screen.getByText('Diamond')).toBeTruthy();
  expect(screen.queryByText(/placement matches/)).toBeNull();
});

it('keeps the lobby available when the rating endpoint is unavailable', async () => {
  mocks.getRank.mockResolvedValue({ data: null, error: { message: 'Rating endpoint unavailable' } });
  await renderLobby();

  expect(screen.getByText('Rank Points are unavailable.')).toBeTruthy();
  expect(screen.queryByText('1,000 RP')).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Training Battle' }).disabled).toBe(false);
});

it('shows rankings ordered by wins with battle correct answers as the tiebreak statistic', async () => {
  await renderLobby();

  expect(screen.getByText('Battle Rankings')).toBeTruthy();
  expect(screen.getByText('Ranked by wins, then by correct answers in battles only.')).toBeTruthy();
  expect(screen.getByText('Battle correct')).toBeTruthy();
  expect(screen.getByText('Alice')).toBeTruthy();
  expect(screen.getByRole('row', { name: /Alice 4 100/ })).toBeTruthy();
  expect(screen.getByRole('row', { name: /Me You 3 120/ })).toBeTruthy();
  expect(mocks.rpc).toHaveBeenCalledWith('get_battle_rankings', { ranking_limit: 50 });
});

it('shows a deduplicated online-user count above the rankings', async () => {
  await renderLobby();

  const onlineCount = screen.getByText('2 users online');
  const rankings = screen.getByText('Battle Rankings');
  expect(onlineCount.compareDocumentPosition(rankings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

describe('lobby dialogs', () => {
  it('opens the create-room dialog from the 1 vs 1 Battle tile', async () => {
    const dialog = await openCreateRoom();
    expect(within(dialog).getByRole('button', { name: /Create Room/ })).toBeTruthy();
    expect(within(dialog).getByLabelText('Question count (1-20)')).toBeTruthy();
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
    expect(screen.getByText('Match accepted')).toBeTruthy();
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
    expect(screen.getByText('Match accepted')).toBeTruthy();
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
    expect(screen.getByText('Battle Rankings')).toBeTruthy();
  });


  it('opens the room-code dialog from the Join tile', async () => {
    await renderLobby();
    fireEvent.click(screen.getByRole('button', { name: /Enter room code/ }));
    await flush();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByPlaceholderText(/room code/i)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Join' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('closes the dialog with the Close button', async () => {
    await openCreateRoom();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows an error when no room matches the code', async () => {
    await renderLobby();
    fireEvent.click(screen.getByRole('button', { name: /Enter room code/ }));
    await flush();
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByPlaceholderText(/room code/i), { target: { value: 'zzz' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Join' }));
    await flush();
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeTruthy();
    expect(mocks.join).not.toHaveBeenCalled();
  });

  it("joins another player's waiting room by code", async () => {
    mocks.room.status = 'waiting';
    mocks.room.creator_id = 'them';
    mocks.room.opponent_id = null;
    await renderLobby();
    await openJoinByCode('room-1');
    expect(mocks.join).toHaveBeenCalledWith('room-1');
  });
});

// ---------------------------------------------------------------- Create room

it('sends the chosen question count and time when creating a room', async () => {
  const dialog = await openCreateRoom();
  fireEvent.change(within(dialog).getByLabelText('Question count (1-20)'), { target: { value: '7' } });
  fireEvent.change(within(dialog).getByLabelText('Seconds per question (5-300)'), { target: { value: '45' } });
  fireEvent.click(within(dialog).getByRole('button', { name: /Create Room/ }));
  await flush();
  expect(mocks.create).toHaveBeenCalledWith(50, 7, 45);
});

it('creates a room with the custom wager', async () => {
  const dialog = await openCreateRoom();
  fireEvent.change(within(dialog).getByLabelText('Wager (MC)'), { target: { value: '75' } });
  const button = within(dialog).getByRole('button', { name: /Create Room/ });
  expect(button.textContent).toContain('(75 MC)');
  fireEvent.click(button);
  await flush();
  expect(mocks.create).toHaveBeenCalledWith(75, 5, 30);
});

it('rejects room creation when the balance is below the selected wager', async () => {
  mocks.balance = 25;
  const dialog = await openCreateRoom();
  fireEvent.change(within(dialog).getByLabelText('Wager (MC)'), { target: { value: '75' } });
  expect(within(dialog).getByText('Insufficient Manabi Coins')).toBeTruthy();
  expect((within(dialog).getByRole('button', { name: /Create Room/ }) as HTMLButtonElement).disabled).toBe(true);
});

it('joins a custom-wager room by code when the user can afford it', async () => {
  mocks.room.wager_points = 75;
  mocks.room.creator_id = 'them';
  mocks.room.opponent_id = null;
  await renderLobby();
  await openJoinByCode('room-1');
  expect(mocks.join).toHaveBeenCalledWith('room-1');
});

it('guards concurrent create-room submissions', async () => {
  let resolveCreate: ((room: typeof mocks.room) => void) | undefined;
  mocks.create.mockImplementationOnce(() => new Promise(resolve => { resolveCreate = resolve; }));
  const dialog = await openCreateRoom();
  const button = within(dialog).getByRole('button', { name: /Create Room/ });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(mocks.create).toHaveBeenCalledTimes(1);
  resolveCreate?.({ ...mocks.room });
  await flush();
});

// ---------------------------------------------------------------- Waiting room

describe('waiting room', () => {
  async function createAndWait() {
    mocks.room.status = 'waiting';
    const dialog = await openCreateRoom();
    fireEvent.click(within(dialog).getByRole('button', { name: /Create Room/ }));
    await settle();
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

    expect(screen.getByText('Battle Rankings')).toBeTruthy();
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.expire).toHaveBeenCalled();
  });

  it('can go back into the same waiting room by entering its code', async () => {
    await createAndWait();
    fireEvent.click(screen.getByRole('button', { name: 'Check Rooms' }));
    await settle();

    await openJoinByCode('room-1');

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
    await openJoinByCode('room-1');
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
  mocks.room.status = 'completed';
  mocks.room.wager_points = 50;
  mocks.room.winner_id = winnerId;
  await renderLobby();

  await openJoinByCode('room-1');

  expect(screen.getByText(label)).toBeTruthy();
  expect(screen.getByText(value)).toBeTruthy();
  expect(screen.queryByText(absentLabel)).toBeNull();
});

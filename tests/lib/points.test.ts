import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  abandonActiveBattleRoom,
  cancelOnlineBattleMatchmaking,
  createOnlineBattleRoom,
  expireAbandonedBattleRooms,
  expireStaleBattleRooms,
  findOnlineBattleMatch,
  leaveActiveBattleRoom,
  rejoinActiveBattleRoom,
} from '../../src/lib/points';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('../../src/lib/supabase', () => ({
  isSupabaseEnabled: true,
  supabase: { rpc: mocks.rpc },
}));

describe('createOnlineBattleRoom', () => {
  beforeEach(() => {
    mocks.rpc.mockReset();
    mocks.rpc.mockResolvedValue({ data: { id: 'room-1' }, error: null });
  });

  it.each([-1, 1.5, Number.NaN])('rejects invalid wager %s before calling Supabase', async wager => {
    await expect(createOnlineBattleRoom(wager, 5, 30)).rejects.toThrow('Wager must be a non-negative integer.');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('allows a zero wager', async () => {
    await createOnlineBattleRoom(0, 5, 30);
    expect(mocks.rpc).toHaveBeenCalledWith('create_battle_room', {
      wager: 0,
      question_count: 5,
      seconds_per_question: 30,
    });
  });

  it('surfaces an RPC failure without retrying the balance-changing operation', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error('Insufficient points') });
    await expect(createOnlineBattleRoom(100, 5, 30)).rejects.toThrow('Insufficient points');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  ['find_battle_match', () => findOnlineBattleMatch(50, 5, 30)],
  ['cancel_battle_matchmaking', cancelOnlineBattleMatchmaking],
] as const)('%s response', (_rpcName, request) => {
  const room = {
    id: 'room-1',
    status: 'active',
    creator_id: 'player-1',
    opponent_id: 'player-2',
    wager_points: 50,
    question_ids: ['question-1'],
  };
  const emptyRow = { id: null, wager_points: null, question_ids: null };

  it.each([[null], [[]], [[null]], [emptyRow], [[emptyRow]]])(
    'treats an empty response (%j) as no match',
    async data => {
      mocks.rpc.mockResolvedValueOnce({ data, error: null });
      await expect(request()).resolves.toBeNull();
    },
  );

  it.each([[room], [[room]]])('returns an active room from %j', async data => {
    mocks.rpc.mockResolvedValueOnce({ data, error: null });
    await expect(request()).resolves.toEqual(room);
  });

  it('rejects an incomplete room before the UI tries to render it', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { id: 'room-1' }, error: null });
    await expect(request()).rejects.toThrow('invalid battle room');
  });
});

it('requests expiration of stale waiting battle rooms', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: 2, error: null });

  await expect(expireStaleBattleRooms()).resolves.toBe(2);
  expect(mocks.rpc).toHaveBeenCalledWith('expire_stale_battle_rooms');
});

it.each([
  ['leave_active_battle_room', leaveActiveBattleRoom],
  ['rejoin_active_battle_room', rejoinActiveBattleRoom],
  ['abandon_active_battle_room', abandonActiveBattleRoom],
] as const)('calls the %s battle lifecycle RPC', async (rpcName, action) => {
  mocks.rpc.mockResolvedValueOnce({ data: { id: 'room-1' }, error: null });

  await action('room-1');
  expect(mocks.rpc).toHaveBeenCalledWith(rpcName, { target_room_id: 'room-1' });
});

it('requests settlement of expired abandonment grace periods', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: 1, error: null });

  await expect(expireAbandonedBattleRooms()).resolves.toBe(1);
  expect(mocks.rpc).toHaveBeenCalledWith('expire_abandoned_battle_rooms');
});

import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { ActiveBattleRedirector } from '../../src/App';

const mocks = vi.hoisted(() => ({
  room: null as Record<string, unknown> | null,
  discover: vi.fn(),
  realtimeCallback: null as ((payload: { new: Record<string, unknown> }) => void) | null,
  removeChannel: vi.fn(),
}));

vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'creator-1' } }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../../src/lib/supabase', () => ({
  isSupabaseEnabled: true,
  supabase: {
    rpc: (name: string) => ({ abortSignal: () => mocks.discover(name) }),
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => query,
        maybeSingle: async () => ({ data: mocks.room, error: null }),
      };
      return query;
    },
    channel: () => {
      const channel = {
        on: (_event: string, _filter: unknown, callback: typeof mocks.realtimeCallback) => {
          mocks.realtimeCallback = callback;
          return channel;
        },
        subscribe: () => channel,
      };
      return channel;
    },
    removeChannel: mocks.removeChannel,
  },
}));

function renderRedirector() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <ActiveBattleRedirector />
      <Routes>
        <Route path="/" element={<span>Home route</span>} />
        <Route path="/battle" element={<span>Battle route</span>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.room = null;
  mocks.realtimeCallback = null;
  mocks.discover.mockResolvedValue({ data: null, error: null });
});

it('redirects a creator who already has an active joined battle', async () => {
  mocks.room = {
    id: 'room-1',
    creator_id: 'creator-1',
    opponent_id: 'opponent-1',
    status: 'active',
  };

  renderRedirector();

  expect(await screen.findByText('Battle route')).toBeTruthy();
});

it('redirects the creator as soon as an opponent joins', async () => {
  renderRedirector();
  expect(await screen.findByText('Home route')).toBeTruthy();

  mocks.room = { id: 'room-1', creator_id: 'creator-1', opponent_id: 'opponent-1', status: 'active' };
  await act(async () => { mocks.realtimeCallback?.({ new: { match_id: 'room-1', revision: 2 } }); });

  await waitFor(() => expect(screen.getByText('Battle route')).toBeTruthy());
});

it('asks the server about a managed match on app reopen', async () => {
  mocks.discover.mockResolvedValue({ data: { match_id: 'private-1', mode: 'private' }, error: null });
  renderRedirector();
  expect(await screen.findByText('Battle route')).toBeTruthy();
  expect(mocks.discover).toHaveBeenCalledWith('get_active_online_battle');
});

it('discovers a ranked match when connectivity returns', async () => {
  renderRedirector();
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText('Home route')).toBeTruthy();
  mocks.discover.mockResolvedValue({ data: { match_id: 'ranked-1', mode: 'ranked' }, error: null });
  act(() => window.dispatchEvent(new Event('online')));
  expect(await screen.findByText('Battle route')).toBeTruthy();
});

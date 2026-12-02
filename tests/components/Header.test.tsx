import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import Header from '../../src/components/Header';

const mocks = vi.hoisted(() => ({
  getPointBalance: vi.fn(),
  getPointHistory: vi.fn(),
}));

vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({
    profile: {
      id: 'user-1',
      name: 'Student',
      student_id: 'S-100',
      avatar_url: null,
    },
    signOut: vi.fn(),
  }),
}));

vi.mock('../../src/contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en' }),
}));

vi.mock('../../src/contexts/NotificationContext', () => ({
  useNotifications: () => ({
    notifications: [],
    readNotificationIds: new Set<number>(),
    unreadCount: 0,
    systemPermission: 'default',
    markAsRead: vi.fn(),
    markAllAsRead: vi.fn(),
    requestSystemPermission: vi.fn(),
  }),
}));

vi.mock('../../src/lib/points', () => ({
  getCachedPointBalance: () => 250,
  getPointBalance: mocks.getPointBalance,
  getPointHistory: mocks.getPointHistory,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getPointBalance.mockResolvedValue({ balance: 250 });
  mocks.getPointHistory.mockResolvedValue([
    {
      id: 'earned',
      user_id: 'user-1',
      delta: 50,
      reason: 'practice_answer',
      balance_after: 250,
      metadata: { is_correct: true },
      created_at: '2026-10-29T01:00:00.000Z',
    },
    {
      id: 'spent',
      user_id: 'user-1',
      delta: -100,
      reason: 'battle_wager_lock',
      balance_after: 200,
      metadata: {},
      created_at: '2026-10-28T01:00:00.000Z',
    },
  ]);
});

it('opens earned and spent coin history from the Manabi Coin badge', async () => {
  render(<Header title="Home" onNavigate={vi.fn()} />);

  fireEvent.click(screen.getByRole('button', { name: 'Open Manabi Coin history' }));

  expect(await screen.findByText('Manabi Coin history')).toBeTruthy();
  expect(screen.queryByText('Practice correct')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /\+50 MC/ }));
  expect(screen.getByText('Practice correct')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /-100 MC/ }));
  expect(screen.getByText('Battle wager')).toBeTruthy();
  expect(screen.getAllByText('+50 MC')).toHaveLength(2);
  expect(screen.getAllByText('-100 MC')).toHaveLength(2);
  await waitFor(() => expect(mocks.getPointHistory).toHaveBeenCalledWith('user-1'));
});

it('shows an empty state when the user has no coin activity', async () => {
  mocks.getPointHistory.mockResolvedValueOnce([]);
  render(<Header title="Home" onNavigate={vi.fn()} />);

  fireEvent.click(screen.getByRole('button', { name: 'Open Manabi Coin history' }));

  expect(await screen.findByText('No Manabi Coin activity yet.')).toBeTruthy();
});

it('shows an error when coin history cannot be loaded', async () => {
  mocks.getPointHistory.mockRejectedValueOnce(new Error('Connection failed'));
  render(<Header title="Home" onNavigate={vi.fn()} />);

  fireEvent.click(screen.getByRole('button', { name: 'Open Manabi Coin history' }));

  expect((await screen.findByRole('alert')).textContent).toContain('Unable to load Manabi Coin history.');
});

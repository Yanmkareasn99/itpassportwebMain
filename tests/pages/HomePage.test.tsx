import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import HomePage from '../../src/pages/HomePage';
import type { PracticeProgressSession } from '../../src/lib/practice';
import { notifyPracticeProgressChanged, PRACTICE_PROGRESS_CHANGED_STORAGE_KEY } from '../../src/lib/practiceProgressEvents';

const mocks = vi.hoisted(() => ({ loadProgress: vi.fn(), loadExamActivity: vi.fn(), loadBattleActivity: vi.fn(), from: vi.fn(), rpc: vi.fn() }));
vi.mock('../../src/lib/examActivity', () => ({ loadExamActivity: mocks.loadExamActivity }));
vi.mock('../../src/lib/battleActivity', () => ({ loadBattleActivity: mocks.loadBattleActivity }));
vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'me' }, profile: { name: 'Student' } }),
}));
vi.mock('../../src/contexts/LanguageContext', () => ({ useLanguage: () => ({ language: 'en' }) }));
vi.mock('../../src/components/Layout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../src/components/AnnouncementBanner', () => ({ default: () => null }));
vi.mock('../../src/lib/practice', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/lib/practice')>(),
  loadPracticeProgress: mocks.loadProgress,
}));
vi.mock('../../src/lib/supabase', () => ({ isSupabaseEnabled: true, supabase: { from: mocks.from, rpc: mocks.rpc } }));

function progress(correct: boolean[]): PracticeProgressSession[] {
  return [{
    id: 'session', user_id: 'me', subject_id: null, total_questions: 10,
    correct_answers: correct.filter(Boolean).length, answered_count: correct.length,
    completed_at: null, created_at: new Date().toISOString(),
    answer_activity: correct.map(is_correct => ({ answered_at: new Date().toISOString(), is_correct })),
  }];
}

async function flush() {
  await act(async () => { await Promise.resolve(); });
}

function todayBar() {
  const chart = screen.getByRole('img', { name: 'Recent activity' });
  return chart.querySelectorAll('[title]')[9] as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [], error: null }),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
  };
  mocks.from.mockReturnValue(query);
  mocks.loadProgress.mockResolvedValue(progress([true]));
  mocks.loadExamActivity.mockResolvedValue([]);
  mocks.loadBattleActivity.mockResolvedValue([]);
  mocks.rpc.mockResolvedValue({ data: null, error: null });
});

it('shows distinct study goal progress and refreshes after a saved answer', async () => {
  const goal = { study_date: '2026-12-02', answered: 9, target: 10, completed: false, streak_days: 3 };
  mocks.rpc.mockResolvedValue({ data: goal, error: null });
  render(<HomePage currentPage="home" onNavigate={() => {}} />);
  await flush();

  expect(screen.getByText('9 of 10 distinct questions answered')).toBeTruthy();
  expect(screen.getByText('Study streak: 3 days')).toBeTruthy();
  mocks.rpc.mockResolvedValue({ data: { ...goal, answered: 10, completed: true, streak_days: 4 }, error: null });
  act(() => notifyPracticeProgressChanged());
  await flush();

  expect(screen.getByText('Daily goal completed')).toBeTruthy();
  expect(screen.getByText('Study streak: 4 days')).toBeTruthy();
});

it('refreshes the daily goal when an open dashboard crosses midnight in Tokyo', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T14:59:45Z'));
  const goal = { study_date: '2026-12-02', answered: 10, target: 10, completed: true, streak_days: 3 };
  mocks.rpc.mockResolvedValue({ data: goal, error: null });
  const dashboard = render(<HomePage currentPage="home" onNavigate={() => {}} />);
  try {
    await flush();
    expect(screen.getByText('Daily goal completed')).toBeTruthy();

    mocks.rpc.mockResolvedValue({ data: { ...goal, study_date: '2026-12-03', answered: 0, completed: false }, error: null });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText('0 of 10 distinct questions answered')).toBeTruthy();
    expect(screen.getByText('Study streak: 3 days')).toBeTruthy();
  } finally {
    dashboard.unmount();
    vi.useRealTimers();
  }
});

it('loads saved mock exam history on login without any practice sessions', async () => {
  mocks.loadProgress.mockResolvedValue([]);
  mocks.loadExamActivity.mockResolvedValue([
    { answered_at: new Date().toISOString(), is_correct: true },
    { answered_at: new Date().toISOString(), is_correct: false },
  ]);
  render(<HomePage currentPage="home" onNavigate={() => {}} />);
  await flush();
  expect(mocks.loadExamActivity).toHaveBeenCalledWith('me');
  expect(todayBar().title).toContain('50%');
});

it('loads saved battle history on login and refreshes newly saved answers', async () => {
  mocks.loadProgress.mockResolvedValue([]);
  mocks.loadBattleActivity.mockResolvedValue([
    { answered_at: new Date().toISOString(), is_correct: true },
  ]);
  render(<HomePage currentPage="home" onNavigate={() => {}} />);
  await flush();
  expect(mocks.loadBattleActivity).toHaveBeenCalledWith('me');
  expect(todayBar().title).toContain('100%');

  mocks.loadBattleActivity.mockResolvedValue([
    { answered_at: new Date().toISOString(), is_correct: true },
    { answered_at: new Date().toISOString(), is_correct: false },
  ]);
  act(() => notifyPracticeProgressChanged());
  await flush();
  expect(todayBar().title).toContain('50%');
});

it('combines practice, mock exam, and battle answers in the same daily accuracy', async () => {
  mocks.loadExamActivity.mockResolvedValue([
    { answered_at: new Date().toISOString(), is_correct: false },
    { answered_at: new Date().toISOString(), is_correct: false },
  ]);
  mocks.loadBattleActivity.mockResolvedValue([
    { answered_at: new Date().toISOString(), is_correct: false },
  ]);
  render(<HomePage currentPage="home" onNavigate={() => {}} />);
  await flush();
  expect(todayBar().title).toContain('25%');
});

it('reports a battle history load failure while retaining available practice activity', async () => {
  mocks.loadBattleActivity.mockRejectedValue(new Error('Battle history unavailable'));
  render(<HomePage currentPage="home" onNavigate={() => {}} />);
  await flush();
  expect(screen.getByRole('alert').textContent).toBe('Battle history unavailable');
  expect(todayBar().title).toContain('100%');
});

it('reports a mock history load failure while retaining available practice activity', async () => {
  mocks.loadExamActivity.mockRejectedValue(new Error('Exam history unavailable'));
  render(<HomePage currentPage="home" onNavigate={() => {}} />);
  await flush();
  expect(screen.getByRole('alert').textContent).toBe('Exam history unavailable');
  expect(todayBar().title).toContain('100%');
});

it('reloads an answer saved while the initial dashboard request is still in flight', async () => {
  let resolveInitial!: (value: PracticeProgressSession[]) => void;
  mocks.loadProgress.mockReturnValueOnce(new Promise(resolve => { resolveInitial = resolve; }));
  mocks.loadProgress.mockResolvedValue(progress([true, false]));
  render(<HomePage currentPage="home" onNavigate={() => {}} />);

  act(() => { notifyPracticeProgressChanged(); notifyPracticeProgressChanged(); });
  expect(mocks.loadProgress).toHaveBeenCalledTimes(1);
  await act(async () => { resolveInitial(progress([true])); });
  await flush();

  expect(mocks.loadProgress).toHaveBeenCalledTimes(2);
  expect(todayBar().title).toContain('50%');
});

it('refreshes from another tab and when returning to the page', async () => {
  render(<HomePage currentPage="home" onNavigate={() => {}} />);
  await flush();
  mocks.loadProgress.mockResolvedValue(progress([false]));
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: PRACTICE_PROGRESS_CHANGED_STORAGE_KEY })));
  await flush();
  expect(todayBar().title).toContain('0%');

  mocks.loadProgress.mockResolvedValue(progress([true, true, false]));
  act(() => window.dispatchEvent(new Event('focus')));
  await flush();
  expect(todayBar().title).toContain('67%');
});

it('does not run a queued refresh after unmount', async () => {
  let resolveInitial!: (value: PracticeProgressSession[]) => void;
  mocks.loadProgress.mockReturnValueOnce(new Promise(resolve => { resolveInitial = resolve; }));
  const { unmount } = render(<HomePage currentPage="home" onNavigate={() => {}} />);
  act(() => notifyPracticeProgressChanged());
  unmount();
  await act(async () => { resolveInitial(progress([true])); });
  expect(mocks.loadProgress).toHaveBeenCalledTimes(1);
});

it('jumps the calendar to the upcoming exam date', async () => {
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [], error: null }),
    maybeSingle: vi.fn().mockResolvedValue({ data: { target_date: '2099-05-20' }, error: null }),
  };
  mocks.from.mockReturnValue(query);

  render(<HomePage currentPage="home" onNavigate={() => {}} />);
  await flush();

  fireEvent.click(screen.getByRole('button', { name: 'Go to exam date' }));

  expect(screen.getByText('May 2099')).toBeTruthy();
});

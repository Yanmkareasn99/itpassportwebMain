import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import RankedOfferPanel from '../../src/components/RankedOfferPanel';
import type { RankedMatchOffer } from '../../src/lib/rankedOffers';

const mocks = vi.hoisted(() => ({ get: vi.fn(), respond: vi.fn() }));
vi.mock('../../src/contexts/LanguageContext', () => ({ useLanguage: () => ({ language: 'en' }) }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: { rpc: (name: string, args?: unknown) => name === 'get_ranked_match_offer' ? mocks.get(args) : mocks.respond(args) },
}));

const offer: RankedMatchOffer = {
  match_id: 'ranked-1',
  state: 'awaiting_acceptance',
  server_time: '2026-12-02T00:00:00Z',
  expires_at: '2026-12-02T00:00:10Z',
  cancellation_reason: null,
  reduced: false,
  you_accepted: false,
  opponent_accepted: false,
  player: { name: 'You', avatar_url: null, rating: 1400, placements: 5 },
  opponent: { name: 'Aya', avatar_url: '/aya.png', rating: 1200, placements: 5 },
  win: { rp: 8, mc: 24 },
  loss: { rp: -24, mc: -76 },
  draw: { rp: -8, mc: 0 },
  net_mc: null,
  net_rp: null,
  outcome: null,
};

beforeEach(() => {
  mocks.get.mockReset().mockResolvedValue({ data: offer, error: null });
  mocks.respond.mockReset();
});

it('renders server outcomes and submits only the offer ID and the acceptance decision', async () => {
  mocks.respond.mockResolvedValue({ data: { ...offer, you_accepted: true }, error: null });
  render(<RankedOfferPanel />);

  expect(await screen.findByRole('heading', { name: 'Ranked match found' })).toBeTruthy();
  expect(screen.getByText('Aya')).toBeTruthy();
  expect(screen.getByText('Diamond')).toBeTruthy();
  expect(screen.getByText('Platinum')).toBeTruthy();
  const table = screen.getByRole('table');
  expect(within(table).getByText('+8 RP')).toBeTruthy();
  expect(within(table).getByText('+24 MC')).toBeTruthy();
  expect(within(table).getByText('-76 MC')).toBeTruthy();
  expect(within(table).getByText('0 MC')).toBeTruthy();

  mocks.get.mockResolvedValue({ data: { ...offer, you_accepted: true }, error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Match accepted' }).disabled).toBe(true));
  expect(mocks.respond).toHaveBeenCalledWith({ target_room_id: 'ranked-1', accept_offer: true });
});

it('shows zero coin risk and still permits both response actions', async () => {
  mocks.get.mockResolvedValue({ data: { ...offer, reduced: true, win: { rp: 8, mc: 0 }, loss: { rp: -24, mc: 0 } }, error: null });
  mocks.respond.mockResolvedValue({ data: { ...offer, state: 'cancelled', cancellation_reason: 'declined' }, error: null });
  render(<RankedOfferPanel />);

  expect(await screen.findByText(/wager was reduced/)).toBeTruthy();
  expect(screen.getAllByText('0 MC')).toHaveLength(3);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Accept' }).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  expect(await screen.findByText('The offer was cancelled.')).toBeTruthy();
  expect(mocks.respond).toHaveBeenCalledWith({ target_room_id: 'ranked-1', accept_offer: false });
});

it('shows an invalidated offer instead of updating the agreed wager', async () => {
  mocks.respond.mockResolvedValue({ data: { ...offer, state: 'cancelled', cancellation_reason: 'offer_changed' }, error: null });
  render(<RankedOfferPanel />);
  fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
  expect(await screen.findByText(/offer changed because a rating or balance changed/)).toBeTruthy();
  expect(screen.queryByRole('table')).toBeNull();
});

it('shows net settlement after both players accept', async () => {
  const ready = { ...offer, state: 'ready' as const, you_accepted: true, opponent_accepted: true };
  mocks.respond.mockResolvedValue({ data: ready, error: null });
  render(<RankedOfferPanel />);
  const accept = await screen.findByRole('button', { name: 'Accept' });
  mocks.get.mockResolvedValue({ data: { ...ready, state: 'completed', outcome: 'win', net_mc: 24, net_rp: 8 }, error: null });
  fireEvent.click(accept);

  const result = await screen.findByRole('region', { name: 'Battle result' });
  expect(within(result).getByText('+24 MC')).toBeTruthy();
  expect(within(result).getByText('+8 RP')).toBeTruthy();
  expect(within(result).queryByText('+100 MC')).toBeNull();
});

it('counts down to the server deadline, disables responses, and renders expiry', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
  const panel = render(<RankedOfferPanel />);
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const timer = screen.getByRole('timer');
    const accept = screen.getByRole<HTMLButtonElement>('button', { name: 'Accept' });
    const decline = screen.getByRole<HTMLButtonElement>('button', { name: 'Decline' });
    expect(timer.textContent).toBe('10s to respond');

    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(timer.textContent).toBe('1s to respond');
    expect(accept.disabled).toBe(false);
    expect(decline.disabled).toBe(false);

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(timer.textContent).toBe('0s to respond');
    expect(accept.disabled).toBe(true);
    expect(decline.disabled).toBe(true);

    mocks.get.mockResolvedValue({ data: { ...offer, state: 'expired' }, error: null });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByText('The offer expired.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(mocks.respond).not.toHaveBeenCalled();
  } finally {
    panel.unmount();
    vi.useRealTimers();
  }
});

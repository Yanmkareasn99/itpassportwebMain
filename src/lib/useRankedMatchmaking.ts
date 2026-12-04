import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cancelRankedMatchmaking, findRankedMatch, getRankedMatchmaking, type RankedMatchmakingStatus,
} from './rankedMatchmaking';
import { respondToRankedOffer } from './rankedOffers';

export function useRankedMatchmaking(playerId: string | undefined) {
  const [status, setStatus] = useState<RankedMatchmakingStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [notice, setNotice] = useState<'offerEnded' | 'requeued' | 'searchEnded' | null>(null);
  const current = useRef<RankedMatchmakingStatus | null>(null);
  const request = useRef<Promise<void> | null>(null);
  const action = useRef(false);
  const session = useRef(0);

  const update = useCallback((next: RankedMatchmakingStatus) => {
    if (current.current?.status === 'offer' && next.status !== 'offer' && next.status !== 'active') {
      setNotice(next.status === 'searching' ? 'requeued' : 'offerEnded');
    } else if (current.current?.status === 'searching' && next.status === 'idle') {
      setNotice('searchEnded');
    }
    current.current = next;
    setStatus(next);
    setError(false);
  }, []);

  const refresh = useCallback((read: () => Promise<RankedMatchmakingStatus>) => {
    if (request.current || action.current) return;
    const generation = session.current;
    const pending = read().then(next => {
      if (generation === session.current) update(next);
    }).catch(() => {
      if (generation === session.current) setError(true);
    }).finally(() => {
      if (request.current === pending) request.current = null;
    });
    request.current = pending;
  }, [update]);

  useEffect(() => {
    current.current = null;
    setStatus(null);
    setError(false);
    setNotice(null);
    if (playerId) refresh(getRankedMatchmaking);
    return () => {
      session.current += 1;
      request.current = null;
      action.current = false;
    };
  }, [playerId, refresh]);

  const state = status?.status;
  const searchId = status?.status === 'searching' || status?.status === 'offer' ? status.search_id : null;
  const interval = status?.status === 'searching' ? status.heartbeat_seconds * 1000
    : status?.status === 'offer' ? 1000
    : status?.status === 'active' || status?.status === 'cooldown' || status?.status === 'busy' ? 5000 : 0;

  useEffect(() => {
    if (!playerId || !interval) return;
    const poll = () => refresh(searchId ? () => findRankedMatch(searchId) : getRankedMatchmaking);
    const timer = window.setInterval(poll, interval);
    window.addEventListener('online', poll);
    window.addEventListener('focus', poll);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', poll);
      window.removeEventListener('focus', poll);
    };
  }, [interval, playerId, refresh, searchId, state]);

  async function perform(run: (latest: RankedMatchmakingStatus | null) => Promise<RankedMatchmakingStatus>) {
    if (action.current) return null;
    const generation = session.current;
    action.current = true;
    setBusy(true);
    setError(false);
    setNotice(null);
    try {
      await request.current;
      if (generation !== session.current) return null;
      const next = await run(current.current);
      if (generation !== session.current) return null;
      update(next);
      return next;
    } catch {
      if (generation === session.current) setError(true);
      return null;
    } finally {
      if (generation === session.current) {
        action.current = false;
        setBusy(false);
      }
    }
  }

  return {
    status, busy, error, notice,
    begin: () => perform(() => findRankedMatch()),
    cancel: () => perform(async () => {
      if (searchId) {
        const next = await cancelRankedMatchmaking(searchId);
        // Explicit cancellation has its own destination.
        current.current = null;
        return next;
      }
      return getRankedMatchmaking();
    }),
    respond: (matchId: string, accept: boolean) => perform(async () => {
      const offer = await respondToRankedOffer(matchId, accept);
      const latest = current.current;
      if (offer.state === 'awaiting_acceptance' && latest?.status === 'offer') return { ...latest, offer };
      return getRankedMatchmaking();
    }),
  };
}

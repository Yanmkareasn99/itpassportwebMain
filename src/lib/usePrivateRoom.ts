import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createPrivateRoom, getPrivateRoom, joinPrivateRoom, leavePrivateRoom, PrivateRoomError,
  regeneratePrivateCode, respondPrivateRematch, setPrivateRoomReady, startPrivateRoom, updatePrivateRoom,
  type PrivateRoom, type PrivateRoomSettings,
} from './privateRooms';

interface RoomUpdate {
  room: PrivateRoom | null;
  code?: string;
}

export function usePrivateRoom(playerId: string | undefined) {
  const [room, setRoom] = useState<PrivateRoom | null>(null);
  const [invite, setInvite] = useState<{ id: string; code: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PrivateRoomError | null>(null);
  const polling = useRef<Promise<void> | null>(null);
  const acting = useRef(false);
  const session = useRef(0);

  const update = useCallback(({ room: next, code }: RoomUpdate) => {
    setRoom(next);
    setInvite(current => {
      if (next?.invite_id && code) return { id: next.invite_id, code };
      return current?.id === next?.invite_id ? current : null;
    });
  }, []);

  const refresh = useCallback((roomId?: string) => {
    if (polling.current || acting.current) return;
    const generation = session.current;
    const pending = getPrivateRoom(roomId).then(next => {
      if (generation === session.current) update({ room: next });
    }).catch(() => {
      // A temporary poll failure keeps the last known room available.
    }).finally(() => {
      if (polling.current === pending) polling.current = null;
    });
    polling.current = pending;
  }, [update]);

  useEffect(() => {
    update({ room: null });
    setError(null);
    setBusy(false);
    if (playerId) refresh();
    return () => {
      session.current += 1;
      polling.current = null;
      acting.current = false;
    };
  }, [playerId, refresh, update]);

  const state = room?.state;
  const roomId = room?.room_id;
  useEffect(() => {
    if (!playerId || state === 'cancelled' || state === 'expired' || state === 'forfeited') return;
    const poll = () => refresh(state === 'completed' ? undefined : roomId);
    const timer = roomId ? window.setInterval(poll, 2000) : undefined;
    window.addEventListener('focus', poll);
    window.addEventListener('online', poll);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
      window.removeEventListener('online', poll);
    };
  }, [playerId, refresh, roomId, state]);

  async function perform(action: () => Promise<RoomUpdate>) {
    if (acting.current) return false;
    const generation = session.current;
    acting.current = true;
    setBusy(true);
    setError(null);
    try {
      await polling.current;
      if (generation !== session.current) return false;
      const result = await action();
      if (generation !== session.current) return false;
      update(result);
      return true;
    } catch (failure) {
      if (generation === session.current) {
        setError(failure instanceof PrivateRoomError ? failure : new PrivateRoomError('connectionError'));
      }
      return false;
    } finally {
      if (generation === session.current) {
        acting.current = false;
        setBusy(false);
      }
    }
  }

  return {
    room, code: invite?.code, busy, error,
    clearError: () => setError(null),
    dismiss: () => update({ room: null }),
    create: (settings: PrivateRoomSettings) => perform(() => createPrivateRoom(settings)),
    join: (code: string) => perform(() => joinPrivateRoom(code)),
    regenerate: (target: PrivateRoom) => perform(() => regeneratePrivateCode(target.room_id)),
    save: (target: PrivateRoom, settings: PrivateRoomSettings) => perform(async () => ({ room: await updatePrivateRoom(target, settings) })),
    ready: (target: PrivateRoom, ready: boolean) => perform(async () => ({ room: await setPrivateRoomReady(target, ready) })),
    start: (target: PrivateRoom) => perform(async () => ({ room: await startPrivateRoom(target) })),
    leave: (target: PrivateRoom) => perform(async () => {
      await leavePrivateRoom(target);
      return { room: null };
    }),
    rematch: (target: PrivateRoom, agree: boolean) => perform(async () => ({ room: await respondPrivateRematch(target, agree) })),
  };
}

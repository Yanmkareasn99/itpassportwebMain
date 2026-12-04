import type { BattleRoomState } from '../types';
import type { RankedOfferPlayer } from './rankedOffers';
import { supabase } from './supabase';

export const privateQuestionCounts = [5, 10, 15, 20];
export const privateQuestionTimers = [15, 30, 60];

export interface PrivateRoomSettings {
  question_count: number;
  seconds_per_question: number;
  subject_id: string | null;
}

interface PrivateRoomPlayer extends RankedOfferPlayer {
  ready: boolean;
  score: number;
}

export interface PrivateRoom extends PrivateRoomSettings {
  room_id: string;
  version: string;
  state: BattleRoomState;
  is_host: boolean;
  subject_name: string | null;
  invite_id: string | null;
  host: PrivateRoomPlayer;
  guest: PrivateRoomPlayer | null;
  draw: boolean;
  you_won: boolean | null;
  you_agreed: boolean | null;
  opponent_agreed: boolean | null;
  rematch_available: boolean;
}

export function canLeavePrivateRoom(room: PrivateRoom) {
  return room.state === 'private_room_waiting' || room.state === 'ready';
}

const errorKeys = [
  'unavailable', 'busy', 'closed', 'invalidSettings', 'notEnoughQuestions', 'settingsChanged',
  'readyRequired', 'alreadyStarted', 'invalidCode', 'rateLimited', 'connectionError',
] as const;

type RoomErrorKey = typeof errorKeys[number];

export class PrivateRoomError extends Error {
  constructor(readonly reason: RoomErrorKey, readonly retryAfter?: number) {
    super(`privateRoom.${reason}`);
  }
}

interface RoomResponse {
  room: PrivateRoom;
  code?: string;
}

async function roomRequest<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    const reason = errorKeys.find(key => error.message === `privateRoom.${key}`);
    throw new PrivateRoomError(reason ?? 'connectionError');
  }
  return data as T;
}

export function getPrivateRoom(roomId?: string) {
  return roomRequest<PrivateRoom | null>('get_private_room', roomId ? { target_room_id: roomId } : undefined);
}

export function createPrivateRoom(settings: PrivateRoomSettings) {
  return roomRequest<RoomResponse>('create_private_room', { ...settings });
}

export async function joinPrivateRoom(code: string) {
  const response = await roomRequest<RoomResponse | { error: 'rateLimited' | 'invalidCode'; retry_after_seconds?: number }>(
    'join_private_room', { invitation_code: code },
  );
  if ('error' in response) throw new PrivateRoomError(response.error, response.retry_after_seconds);
  return response;
}

export function regeneratePrivateCode(roomId: string) {
  return roomRequest<RoomResponse>('regenerate_private_room_code', { target_room_id: roomId });
}

export function updatePrivateRoom(room: PrivateRoom, settings: PrivateRoomSettings) {
  return roomRequest<PrivateRoom>('update_private_room', { target_room_id: room.room_id, expected_version: room.version, ...settings });
}

export function setPrivateRoomReady(room: PrivateRoom, ready: boolean) {
  return roomRequest<PrivateRoom>('set_private_room_ready', { target_room_id: room.room_id, expected_version: room.version, player_ready: ready });
}

export function startPrivateRoom(room: PrivateRoom) {
  return roomRequest<PrivateRoom>('start_private_room', { target_room_id: room.room_id, expected_version: room.version });
}

export function leavePrivateRoom(room: PrivateRoom) {
  return roomRequest<null>('leave_private_room', { target_room_id: room.room_id });
}

export function respondPrivateRematch(room: PrivateRoom, agree: boolean) {
  return roomRequest<PrivateRoom | null>('respond_private_rematch', { target_room_id: room.room_id, accept_rematch: agree });
}

import { useEffect, useState } from 'react';
import { UserRound } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { languageLocales, translate } from '../i18n';
import { canLeavePrivateRoom, type PrivateRoom, type PrivateRoomSettings } from '../lib/privateRooms';
import type { usePrivateRoom } from '../lib/usePrivateRoom';
import PrivateRoomSettingsFields from './PrivateRoomSettingsFields';
import RankBadge from './RankBadge';

type RoomController = ReturnType<typeof usePrivateRoom>;

const frame = 'space-y-4 rounded-3xl bg-white p-5 text-indigo-950 ring-1 ring-indigo-100 sm:p-6 dark:bg-[#0f1530] dark:text-white dark:ring-indigo-400/20';
const button = 'rounded-full px-4 py-2.5 text-sm font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:opacity-50';
const primary = `${button} bg-indigo-600 text-white`;
const secondary = `${button} bg-indigo-50 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-100`;

function RoomPlayer({ player, isHost, completed }: { player: PrivateRoom['guest']; isHost: boolean; completed: boolean }) {
  const { language } = useLanguage();
  const role = translate(language, isHost ? 'privateRoom.host' : 'privateRoom.guest');

  return (
    <div className="flex min-w-0 flex-col items-center gap-2 rounded-2xl bg-indigo-50 p-3 text-center dark:bg-white/5">
      <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">{role}</p>
      {player?.avatar_url
        ? <img src={player.avatar_url} alt="" className="h-12 w-12 rounded-full object-cover" />
        : <UserRound aria-hidden="true" className="h-12 w-12 rounded-full bg-indigo-200 p-3 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-100" />}
      <p className="w-full break-words text-sm font-bold">{player ? player.name ?? role : translate(language, 'privateRoom.waitingForGuest')}</p>
      {player && <>
        <RankBadge rating={player.rating} placementMatchesCompleted={player.placements} />
        <span className="text-xs tabular-nums">{translate(language, 'rank.amount', { count: player.rating.toLocaleString(languageLocales[language]) })}</span>
        <span className={completed ? 'text-2xl font-black tabular-nums' : 'text-xs font-semibold'}>
          {completed ? player.score : translate(language, player.ready ? 'privateRoom.ready' : 'privateRoom.notReady')}
        </span>
      </>}
    </div>
  );
}

function PrivateRoomEditor({ room, controller, onClose }: { room: PrivateRoom; controller: RoomController; onClose: () => void }) {
  const { language } = useLanguage();
  const [settings, setSettings] = useState<PrivateRoomSettings>({
    question_count: room.question_count, seconds_per_question: room.seconds_per_question, subject_id: room.subject_id,
  });
  return (
    <form className="space-y-3" onSubmit={async event => {
      event.preventDefault();
      if (await controller.save(room, settings)) onClose();
    }}>
      <PrivateRoomSettingsFields settings={settings} subjectName={room.subject_name} onChange={setSettings} disabled={controller.busy} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={controller.busy}>{translate(language, 'privateRoom.saveSettings')}</button>
        <button type="button" className={secondary} onClick={onClose} disabled={controller.busy}>{translate(language, 'privateRoom.cancel')}</button>
      </div>
    </form>
  );
}

export function PrivateRematchControls({ room, controller }: { room: PrivateRoom; controller: RoomController }) {
  const { language } = useLanguage();
  if (!room.rematch_available) return null;
  return (
    <div className="space-y-2">
      <p role="status" className="text-sm">
        {translate(language, room.you_agreed ? 'privateRoom.waitingForRematch' : room.opponent_agreed ? 'privateRoom.rematchRequested' : 'privateRoom.rematchHelp')}
      </p>
      <div className="flex flex-wrap gap-2">
        {!room.you_agreed && <button type="button" className={primary} disabled={controller.busy} onClick={() => void controller.rematch(room, true)}>
          {translate(language, room.opponent_agreed ? 'privateRoom.acceptRematch' : 'privateRoom.requestRematch')}
        </button>}
        {room.you_agreed !== false && <button type="button" className={secondary} disabled={controller.busy} onClick={() => void controller.rematch(room, false)}>
          {translate(language, room.you_agreed ? 'privateRoom.withdrawRematch' : 'privateRoom.declineRematch')}
        </button>}
      </div>
    </div>
  );
}

export default function PrivateRoomPanel({ room, controller }: { room: PrivateRoom; controller: RoomController }) {
  const { language } = useLanguage();
  const [editing, setEditing] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'copyFailed' | null>(null);
  const { code, busy, error } = controller;
  const waiting = room.state === 'private_room_waiting';
  const lobby = canLeavePrivateRoom(room);
  const closed = room.state === 'expired' || room.state === 'cancelled' || room.state === 'forfeited';
  const completed = room.state === 'completed';
  const youReady = room.is_host ? room.host.ready : room.guest?.ready ?? false;
  const title = completed ? 'privateRoom.result' : 'privateRoom.title';

  useEffect(() => { setCopyStatus(null); }, [code]);

  async function copy() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('copyFailed');
    }
  }

  return (
    <section aria-labelledby="private-room-title" className={frame}>
      <h2 id="private-room-title" className="text-xl font-extrabold">{translate(language, title)}</h2>
      {closed ? (
        <>
          <p role="status">{translate(language, room.state === 'expired' ? 'privateRoom.expired' : 'privateRoom.closed')}</p>
          <button type="button" className={secondary} onClick={controller.dismiss}>{translate(language, 'ui.backLobby')}</button>
        </>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <RoomPlayer player={room.host} isHost completed={completed} />
            <RoomPlayer player={room.guest} isHost={false} completed={completed} />
          </div>
          <div className="text-sm text-slate-700 dark:text-slate-300">
            <p>{translate(language, 'ui.roomRules', { count: room.question_count, seconds: room.seconds_per_question })}</p>
            <p>{room.subject_name ?? translate(language, 'privateRoom.mixedSubjects')}</p>
          </div>
          {waiting && room.is_host && (
            <div className="space-y-2 rounded-2xl border border-dashed border-indigo-300 p-3 dark:border-indigo-500/60">
              {code ? (
                <>
                  <p className="text-xs font-semibold">{translate(language, 'privateRoom.inviteCode')}</p>
                  <p className="font-mono text-2xl font-bold tracking-widest">{code}</p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{translate(language, 'privateRoom.shareCode')}</p>
                </>
              ) : <p className="text-sm">{translate(language, 'privateRoom.needCode')}</p>}
              {copyStatus && <p role="status" className="text-xs">{translate(language, `privateRoom.${copyStatus}`)}</p>}
              <div className="flex flex-wrap gap-2">
                {code && <button type="button" className={secondary} onClick={() => void copy()}>{translate(language, 'privateRoom.copyCode')}</button>}
                <button type="button" disabled={busy} className={secondary} onClick={() => void controller.regenerate(room)}>
                  {translate(language, code ? 'privateRoom.replaceCode' : 'privateRoom.generateCode')}
                </button>
              </div>
            </div>
          )}
          {room.is_host && lobby && (
            editing
              ? <PrivateRoomEditor key={room.version} room={room} controller={controller} onClose={() => setEditing(false)} />
              : <button type="button" className={secondary} disabled={busy} onClick={() => { controller.clearError(); setEditing(true); }}>
                {translate(language, 'privateRoom.editSettings')}
              </button>
          )}
          {lobby && (
            <div className="flex flex-wrap gap-2 border-t border-indigo-100 pt-3 dark:border-indigo-400/20">
              {room.guest && <button type="button" aria-pressed={youReady} className={secondary} disabled={busy || editing}
                onClick={() => void controller.ready(room, !youReady)}>
                {translate(language, youReady ? 'privateRoom.markNotReady' : 'privateRoom.markReady')}
              </button>}
              {room.is_host && <button type="button" className={primary}
                disabled={busy || editing || !room.host.ready || !room.guest?.ready} onClick={() => void controller.start(room)}>
                {translate(language, 'battlePage.startBattle')}
              </button>}
              <button type="button" className={secondary} disabled={busy} onClick={() => void controller.leave(room)}>
                {translate(language, 'privateRoom.leave')}
              </button>
            </div>
          )}
          {!lobby && !completed && <p role="status">{translate(language, 'privateRoom.started')}</p>}
          {completed && (
            <>
              <p className="font-semibold">{translate(language, room.draw ? 'ui.draw' : room.you_won ? 'ui.victory' : 'ui.defeat')}</p>
              <PrivateRematchControls room={room} controller={controller} />
            </>
          )}
        </>
      )}
      {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
        {translate(language, `privateRoom.${error.reason}`, { count: error.retryAfter ?? 0 })}
      </p>}
    </section>
  );
}

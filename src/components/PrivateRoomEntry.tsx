import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { KeyRound, Users, X } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { translate } from '../i18n';
import type { PrivateRoomSettings } from '../lib/privateRooms';
import type { usePrivateRoom } from '../lib/usePrivateRoom';
import PrivateRoomSettingsFields from './PrivateRoomSettingsFields';

export default function PrivateRoomEntry({ controller, disabled }: { controller: ReturnType<typeof usePrivateRoom>; disabled: boolean }) {
  const { language } = useLanguage();
  const [dialog, setDialog] = useState<'create' | 'join' | null>(null);
  const [settings, setSettings] = useState<PrivateRoomSettings>({ question_count: 5, seconds_per_question: 30, subject_id: null });
  const [code, setCode] = useState('');
  const { busy, error } = controller;
  const title = dialog === 'join' ? 'privateRoom.join' : 'privateRoom.create';

  useEffect(() => {
    if (!dialog) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [dialog]);

  function open(next: 'create' | 'join') {
    controller.clearError();
    setCode('');
    setDialog(next);
  }

  function close() {
    if (!busy) setDialog(null);
  }

  return (
    <div className="grid grid-cols-2 gap-3">
      <button type="button" onClick={() => open('create')} disabled={disabled || busy}
        className="flex min-h-28 flex-col items-center justify-center gap-2 rounded-3xl bg-gradient-to-b from-amber-200 to-orange-400 px-2 py-4 font-extrabold text-amber-950 shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:opacity-50">
        <Users aria-hidden="true" className="h-7 w-7" />
        {translate(language, 'privateRoom.create')}
      </button>
      <button type="button" onClick={() => open('join')} disabled={disabled || busy}
        className="flex min-h-28 flex-col items-center justify-center gap-2 rounded-3xl bg-gradient-to-b from-emerald-500 to-teal-700 px-2 py-4 font-extrabold text-white shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:opacity-50">
        <KeyRound aria-hidden="true" className="h-7 w-7" />
        {translate(language, 'privateRoom.join')}
      </button>
      {dialog && createPortal(
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-slate-950/50 sm:items-center sm:p-4"
          onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="private-room-dialog-title"
            onKeyDown={event => { if (event.key === 'Escape') close(); }}
            className="relative max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-slate-900 shadow-xl sm:rounded-3xl dark:bg-[#0f1530] dark:text-white">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 id="private-room-dialog-title" className="text-xl font-bold">{translate(language, title)}</h2>
              <button type="button" onClick={close} disabled={busy} aria-label={translate(language, 'privateRoom.close')}
                className="rounded-xl bg-indigo-50 p-2 focus-visible:outline-indigo-500 dark:bg-white/10">
                <X aria-hidden="true" className="h-5 w-5" />
              </button>
            </div>
            <form className="space-y-4" onSubmit={async event => {
              event.preventDefault();
              const saved = dialog === 'create' ? await controller.create(settings) : await controller.join(code);
              if (saved) setDialog(null);
            }}>
              {dialog === 'create'
                ? <PrivateRoomSettingsFields settings={settings} onChange={setSettings} disabled={busy} />
                : <label className="block text-sm font-medium">
                  {translate(language, 'privateRoom.inviteCode')}
                  <input autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false}
                    value={code} onChange={event => setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
                    disabled={busy} placeholder="ABC234"
                    className="mt-1 block w-full rounded-xl border border-indigo-100 px-3 py-2 font-mono text-lg tracking-widest focus-visible:outline-indigo-500 dark:border-indigo-400/25 dark:bg-[#161d3a]" />
                </label>}
              {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
                {translate(language, `privateRoom.${error.reason}`, { count: error.retryAfter ?? 0 })}
              </p>}
              <button type="submit" disabled={busy || (dialog === 'join' && code.length !== 6)}
                className="w-full rounded-full bg-indigo-600 px-5 py-2.5 font-semibold text-white focus-visible:outline-indigo-500 disabled:opacity-50">
                {translate(language, title)}
              </button>
            </form>
          </section>
        </div>,
        document.body,
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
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
  const modal = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const { busy, error } = controller;
  const title = dialog === 'join' ? 'privateRoom.join' : 'privateRoom.create';

  useEffect(() => {
    if (!dialog) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const opener = trigger.current;
    (modal.current?.querySelector<HTMLElement>('input, select') ?? modal.current?.querySelector('button'))?.focus();
    return () => { document.body.style.overflow = previous; opener?.focus(); };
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
    <div className="grid w-full grid-cols-2 gap-3">
      <button type="button" onClick={event => { trigger.current = event.currentTarget; open('create'); }} disabled={disabled || busy}
        className="battle-lobby-action w-full flex-col py-3 sm:min-h-20">
        <Users aria-hidden="true" className="h-5 w-5 text-indigo-700 dark:text-indigo-200" />
        {translate(language, 'privateRoom.create')}
      </button>
      <button type="button" onClick={event => { trigger.current = event.currentTarget; open('join'); }} disabled={disabled || busy}
        className="battle-lobby-action w-full flex-col py-3 sm:min-h-20">
        <KeyRound aria-hidden="true" className="h-5 w-5 text-indigo-700 dark:text-indigo-200" />
        {translate(language, 'privateRoom.join')}
      </button>
      {dialog && createPortal(
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-slate-950/50 sm:items-center sm:p-4"
          onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
          <section ref={modal} role="dialog" aria-modal="true" aria-labelledby="private-room-dialog-title"
            onKeyDown={event => {
              if (event.key === 'Escape') close();
              if (event.key !== 'Tab') return;
              const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled'));
              const first = controls[0];
              const last = controls[controls.length - 1];
              if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
              if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }}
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
                  <input autoComplete="off" autoCapitalize="characters" spellCheck={false}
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

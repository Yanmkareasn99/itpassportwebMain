import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { translate } from '../i18n';
import { privateQuestionCounts, privateQuestionTimers, type PrivateRoomSettings } from '../lib/privateRooms';
import { supabase } from '../lib/supabase';

export default function PrivateRoomSettingsFields({ settings, subjectName, onChange, disabled }: {
  settings: PrivateRoomSettings;
  subjectName?: string | null;
  onChange: (settings: PrivateRoomSettings) => void;
  disabled: boolean;
}) {
  const { language } = useLanguage();
  const [subjects, setSubjects] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState(false);

  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const { data, error } = await supabase.from('subjects').select('id, name').order('name');
        if (error) throw error;
        if (current) setSubjects(data ?? []);
      } catch {
        if (current) setError(true);
      }
    }
    void load();
    return () => { current = false; };
  }, []);

  const field = 'mt-1 block w-full rounded-xl border border-indigo-100 bg-white px-3 py-2 text-sm focus-visible:outline-indigo-500 dark:border-indigo-400/25 dark:bg-[#161d3a]';

  return (
    <fieldset disabled={disabled} className="grid grid-cols-2 gap-3 text-left text-sm font-medium">
      <label>
        {translate(language, 'privateRoom.questionCount')}
        <select className={field} value={settings.question_count}
          onChange={event => onChange({ ...settings, question_count: Number(event.target.value) })}>
          {privateQuestionCounts.map(count => <option key={count} value={count}>{count}</option>)}
        </select>
      </label>
      <label>
        {translate(language, 'privateRoom.timePerQuestion')}
        <select className={field} value={settings.seconds_per_question}
          onChange={event => onChange({ ...settings, seconds_per_question: Number(event.target.value) })}>
          {privateQuestionTimers.map(seconds => <option key={seconds} value={seconds}>{translate(language, 'ui.seconds', { count: seconds })}</option>)}
        </select>
      </label>
      <label className="col-span-2">
        {translate(language, 'privateRoom.subject')}
        <select className={field} value={settings.subject_id ?? ''}
          onChange={event => onChange({ ...settings, subject_id: event.target.value || null })}>
          <option value="">{translate(language, 'privateRoom.mixedSubjects')}</option>
          {settings.subject_id && subjectName && !subjects.some(subject => subject.id === settings.subject_id) &&
            <option value={settings.subject_id}>{subjectName}</option>}
          {subjects.map(subject => <option key={subject.id} value={subject.id}>{subject.name}</option>)}
        </select>
      </label>
      {error && <p role="status" className="col-span-2 text-sm text-slate-500 dark:text-slate-300">{translate(language, 'ui.loadSubjects')}</p>}
    </fieldset>
  );
}

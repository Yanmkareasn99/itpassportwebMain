import { Volume2, VolumeX } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { translate } from '../i18n';

export default function BattleSoundButton({ enabled, onToggle }: { enabled: boolean; onToggle: () => void }) {
  const { language } = useLanguage();
  const Icon = enabled ? Volume2 : VolumeX;
  return (
    <button type="button" aria-pressed={enabled} onClick={onToggle}
      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-current/25 px-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
      <Icon aria-hidden="true" className="h-4 w-4" />
      {translate(language, 'battleUi.sound')}
    </button>
  );
}

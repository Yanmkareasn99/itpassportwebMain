import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, CircleHelp, X } from 'lucide-react';
import { translate } from '../i18n';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { useLocation } from 'react-router-dom';
import { DEFAULT_POINT_SETTINGS, fetchPointSettings } from '../lib/points';

const onboardingKey = (userId: string) => `manabi-onboarding-complete:${userId}`;

const steps = [
  { image: '/streak.png', title: 'onboarding.welcomeTitle', description: 'onboarding.welcomeBody' },
  { image: '/coin.png', title: 'onboarding.practiceTitle', description: 'onboarding.practiceBody' },
  { image: '/manabi-battle.logo.png', title: 'onboarding.battleTitle', description: 'onboarding.battleBody' },
] as const;

export default function FirstLoginGuide() {
  const { user, needsGoogleAccountSetup } = useAuth();
  const { language } = useLanguage();
  const location = useLocation();
  const userId = user?.id;
  const [visible, setVisible] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [pointRewards, setPointRewards] = useState({
    daily: DEFAULT_POINT_SETTINGS.daily_login_points,
    correct: DEFAULT_POINT_SETTINGS.practice_correct_points,
    wrong: DEFAULT_POINT_SETTINGS.practice_wrong_points,
  });

  useEffect(() => {
    if (!userId) return;
    let active = true;
    void fetchPointSettings().then(settings => {
      if (!active) return;
      const settingsByKey = new Map(settings.map(setting => [setting.key, setting.value]));
      setPointRewards({
        daily: settingsByKey.get('daily_login_points') ?? DEFAULT_POINT_SETTINGS.daily_login_points,
        correct: settingsByKey.get('practice_correct_points') ?? DEFAULT_POINT_SETTINGS.practice_correct_points,
        wrong: settingsByKey.get('practice_wrong_points') ?? DEFAULT_POINT_SETTINGS.practice_wrong_points,
      });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    if (!userId || needsGoogleAccountSetup || location.pathname === '/login' || location.pathname === '/google-account-setup') {
      setVisible(false);
      return;
    }

    try {
      setVisible(window.localStorage.getItem(onboardingKey(userId)) !== '1');
    } catch {
      setVisible(true);
    }
    setStepIndex(0);
  }, [location.pathname, userId, needsGoogleAccountSetup]);

  useEffect(() => {
    if (!visible) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [visible]);

  if (!visible || !user) return null;

  const step = steps[stepIndex];
  const description = translate(language, step.description);
  const finish = () => {
    try {
      window.localStorage.setItem(onboardingKey(user.id), '1');
    } catch {
      // Keep the guide dismissible if browser storage is unavailable.
    }
    setVisible(false);
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm" role="presentation">
      <section
        aria-labelledby="first-login-guide-title"
        aria-describedby="first-login-guide-description"
        aria-modal="true"
        className="relative w-full max-w-md overflow-hidden rounded-3xl bg-white p-6 shadow-2xl dark:bg-slate-900 sm:p-8"
        role="dialog"
      >
        <button
          type="button"
          onClick={finish}
          aria-label={translate(language, 'onboarding.close')}
          className="absolute right-4 top-4 rounded-full p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="mb-6 pr-8">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-blue-600 dark:text-blue-400">
              {translate(language, 'onboarding.step', { current: stepIndex + 1, total: steps.length })}
            </p>
            <h2 id="first-login-guide-title" className="text-lg font-bold text-slate-900 dark:text-white">
              {translate(language, 'onboarding.title')}
            </h2>
          </div>
        </div>

        <div className="mb-7 flex gap-1.5" aria-hidden="true">
          {steps.map((item, index) => (
            <span key={item.title} className={`h-1.5 flex-1 rounded-full ${index <= stepIndex ? 'bg-blue-600' : 'bg-slate-200 dark:bg-slate-700'}`} />
          ))}
        </div>

        <div className="mb-5 flex h-36 items-center justify-center sm:h-40">
          <img
            src={step.image}
            alt={translate(language, step.title)}
            className={stepIndex === 2 ? 'h-full max-w-full object-contain drop-shadow-lg' : 'h-full w-36 object-contain drop-shadow-lg'}
          />
        </div>

        <div className="min-h-32 text-center">
          <h3 className="text-2xl font-bold leading-tight text-slate-900 dark:text-white">
            {translate(language, step.title)}
          </h3>
          <p id="first-login-guide-description" className="mt-3 text-base leading-7 text-slate-600 dark:text-slate-300">
            {description.split(/(\{daily\}|\{correct\}|\{wrong\})/g).map((part, index) => {
              const rewardKey = /^\{(daily|correct|wrong)\}$/.exec(part)?.[1] as keyof typeof pointRewards | undefined;
              return rewardKey
                ? <span key={index} className="font-bold text-yellow-500 dark:text-yellow-300">{pointRewards[rewardKey]}</span>
                : part;
            })}
          </p>
          <p className="mt-4 flex items-center justify-center gap-1.5 text-sm text-slate-500 dark:text-slate-400">
            <CircleHelp className="h-4 w-4 shrink-0" />
            {translate(language, 'onboarding.helpHint')}
          </p>
        </div>

        <div className="mt-8 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={finish}
            className="rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            {translate(language, 'onboarding.skip')}
          </button>
          <div className="flex items-center gap-2">
            {stepIndex > 0 && (
              <button
                type="button"
                onClick={() => setStepIndex(index => index - 1)}
                className="inline-flex items-center gap-1 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ChevronLeft className="h-4 w-4" />
                {translate(language, 'onboarding.previous')}
              </button>
            )}
            <button
              type="button"
              onClick={() => stepIndex === steps.length - 1 ? finish() : setStepIndex(index => index + 1)}
              className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
            >
              {translate(language, stepIndex === steps.length - 1 ? 'onboarding.finish' : 'onboarding.next')}
              {stepIndex < steps.length - 1 && <ChevronRight className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

import { nativeLanguageNames, translate } from '../i18n';
import { useState, useEffect, useRef } from 'react';
import {
  Calendar,
  Lock,
  CheckCircle,
  AlertCircle,
  Save,
  Languages,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  HelpCircle,
  UserRound,
  Moon,
  Shuffle,
  Trash2,
  Bug,
  Camera,
  IdCard,
  GraduationCap,
  Mail,
  Bell,
} from 'lucide-react';
import Layout from '../components/Layout';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { Language, useLanguage } from '../contexts/LanguageContext';
import { Page } from '../types';
import { getRandomizeAnswerChoicesPreference, setRandomizeAnswerChoicesPreference } from '../lib/questionRandomization';
import { useNotifications } from '../contexts/NotificationContext';

const AVATAR_CHOICES = [
  {
    id: 'avatar1',
    labelKey: 'settingsPage.avatarOptionAvatar1',
    src: '/avatars/avatar1.png',
  },
  {
    id: 'avatar2',
    labelKey: 'settingsPage.avatarOptionAvatar2',
    src: '/avatars/avatar2.png',
  },
  {
    id: 'avatar3',
    labelKey: 'settingsPage.avatarOptionAvatar3',
    src: '/avatars/avatar3.png',
  },
  {
    id: 'avatar4',
    labelKey: 'settingsPage.avatarOptionAvatar4',
    src: '/avatars/avatar4.png',
  },
  {
    id: 'avatar5',
    labelKey: 'settingsPage.avatarOptionAvatar5',
    src: '/avatars/avatar5.png',
  },
  {
    id: 'avatar6',
    labelKey: 'settingsPage.avatarOptionAvatar6',
    src: '/avatars/avatar6.png',
  },
  {
    id: 'avatar7',
    labelKey: 'settingsPage.avatarOptionAvatar7',
    src: '/avatars/avatar7.png',
  },
  {
    id: 'avatar8',
    labelKey: 'settingsPage.avatarOptionAvatar8',
    src: '/avatars/avatar8.png',
  },
] as const;

interface SettingsPageProps {
  currentPage: Page;
  onNavigate: (page: Page) => void;
  initialView?: 'target';
}

type SettingsView = 'home' | 'profile' | 'language' | 'target' | 'password' | 'deleteAccount' | 'help';

export default function SettingsPage({ currentPage, onNavigate, initialView }: SettingsPageProps) {
  const { user, profile, refreshProfile, deleteAccount } = useAuth();
  const { language, setLanguage } = useLanguage();
  const {
    systemPermission,
    systemNotificationsEnabled,
    setSystemNotificationsEnabled,
    requestSystemPermission,
  } = useNotifications();

  const [view, setView] = useState<SettingsView>(initialView ?? (currentPage === 'profile' ? 'profile' : 'home'));
  const [openFaq, setOpenFaq] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const savedTheme = window.localStorage.getItem('manabi-theme');
    return savedTheme === 'dark';
  });
  const [randomizeAnswerChoices, setRandomizeAnswerChoices] = useState(
    getRandomizeAnswerChoicesPreference,
  );

  const [name, setName] = useState(profile?.name ?? '');
  const [studentId, setStudentId] = useState(profile?.student_id ?? '');
  const [className, setClassName] = useState(profile?.class_name ?? '');
  const [avatarUrl, setAvatarUrl] = useState(profile?.avatar_url ?? '');
  const [avatarEditorOpen, setAvatarEditorOpen] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const profileSaveTimer = useRef<number | undefined>(undefined);
  const profileMessageTimer = useRef<number | undefined>(undefined);

  const [targetDate, setTargetDate] = useState('');
  const [examName, setExamName] = useState('');
  const [targetSaving, setTargetSaving] = useState(false);
  const [targetMsg, setTargetMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordMsg, setPasswordMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [accountDeleting, setAccountDeleting] = useState(false);
  const [deleteAccountMsg, setDeleteAccountMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setView(initialView ?? (currentPage === 'profile' ? 'profile' : 'home'));
  }, [currentPage, initialView]);

  useEffect(() => {
    if (profile) {
      setName(profile.name ?? '');
      setStudentId(profile.student_id ?? '');
      setClassName(profile.class_name ?? '');
      setAvatarUrl(profile.avatar_url ?? '');
    }
  }, [profile]);

  useEffect(() => {
    if (!profile || !user) return;
    const hasChanges = name.trim() !== (profile.name ?? '')
      || studentId.trim() !== (profile.student_id ?? '')
      || className.trim() !== (profile.class_name ?? '')
      || (avatarUrl || null) !== (profile.avatar_url ?? null);
    if (!hasChanges || !name.trim()) return;

    window.clearTimeout(profileSaveTimer.current);
    profileSaveTimer.current = window.setTimeout(() => {
      void (async () => {
        setProfileSaving(true);
        setProfileMsg(null);
        const { error } = await supabase
          .from('profiles')
          .update({
            name: name.trim(),
            student_id: studentId.trim() || null,
            class_name: className.trim() || null,
            avatar_url: avatarUrl || null,
          })
          .eq('id', user.id);
        if (error) {
          setProfileMsg({ type: 'err', text: translate(language, 'settingsPage.profileSaveFailed', { error: error.message }) });
        } else {
          await refreshProfile();
          setProfileMsg({ type: 'ok', text: translate(language, 'settingsPage.profileSaved') });
        }
        setProfileSaving(false);
      })();
    }, 650);

    return () => window.clearTimeout(profileSaveTimer.current);
  }, [avatarUrl, className, language, name, profile, refreshProfile, studentId, user]);

  useEffect(() => {
    if (!profileMsg) return;
    window.clearTimeout(profileMessageTimer.current);
    if (profileMsg.type === 'ok') {
      profileMessageTimer.current = window.setTimeout(() => setProfileMsg(null), 3500);
    }
    return () => window.clearTimeout(profileMessageTimer.current);
  }, [profileMsg]);

  useEffect(() => () => {
    window.clearTimeout(profileSaveTimer.current);
    window.clearTimeout(profileMessageTimer.current);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', darkMode);
    window.localStorage.setItem('manabi-theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    setRandomizeAnswerChoicesPreference(randomizeAnswerChoices);
  }, [randomizeAnswerChoices]);

  useEffect(() => {
    async function loadTarget() {
      const { data } = await supabase
        .from('exam_targets')
        .select('*')
        .maybeSingle();
      if (data) {
        setTargetDate(data.target_date);
        setExamName(data.exam_name ?? '');
      }
    }
    loadTarget();
  }, []);

  const panelClass = darkMode
    ? 'bg-slate-900 ring-slate-700 text-slate-100'
    : 'bg-white ring-black/5 text-gray-800';
  const panelSubtleClass = darkMode ? 'text-slate-300' : 'text-gray-500';
  const panelMutedClass = darkMode ? 'text-slate-400' : 'text-gray-400';
  const inputClass = darkMode
    ? 'w-full px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-800 text-slate-100 placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition'
    : 'w-full px-4 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition';
  
  const dateInputClass = darkMode
    ? 'w-full max-w-xs h-10 px-4 rounded-xl border border-slate-700 bg-slate-800 text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition appearance-none'
    : 'w-full max-w-xs h-10 px-4 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition appearance-none';

  async function saveTarget(e: React.FormEvent) {
    e.preventDefault();
    setTargetSaving(true);
    setTargetMsg(null);
    const { error } = await supabase
      .from('exam_targets')
      .upsert({ user_id: user!.id, target_date: targetDate, exam_name: examName.trim() || null }, { onConflict: 'user_id' });
    if (error) {
      setTargetMsg({ type: 'err', text: translate(language, 'settingsPage.profileSaveFailed', { error: error.message }) });
    } else {
      setTargetMsg({ type: 'ok', text: translate(language, 'settingsPage.targetSaved') });
    }
    setTargetSaving(false);
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    setPasswordMsg(null);
    if (!user?.email || !currentPassword) {
      setPasswordMsg({ type: 'err', text: translate(language, 'settingsPage.currentPasswordVerificationFailed') });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordMsg({ type: 'err', text: translate(language, 'settingsPage.passwordsDoNotMatch') });
      return;
    }
    if (newPassword.length < 6) {
      setPasswordMsg({ type: 'err', text: translate(language, 'settingsPage.passwordMinimum') });
      return;
    }
    setPasswordSaving(true);
    const { error: verificationError } = await supabase.auth.signInWithPassword({
      email: user.email,
      password: currentPassword,
    });
    if (verificationError) {
      setPasswordMsg({ type: 'err', text: translate(language, 'settingsPage.currentPasswordVerificationFailed') });
      setPasswordSaving(false);
      return;
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      setPasswordMsg({ type: 'err', text: translate(language, 'settingsPage.passwordChangeFailed', { error: error.message }) });
    } else {
      setPasswordMsg({ type: 'ok', text: translate(language, 'settingsPage.passwordChanged') });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    }
    setPasswordSaving(false);
  }

  async function handleDeleteAccount(e: React.FormEvent) {
    e.preventDefault();
    setDeleteAccountMsg(null);
    if (deleteConfirmation.trim().toLowerCase() !== (user?.email ?? '').trim().toLowerCase()) {
      setDeleteAccountMsg({ type: 'err', text: translate(language, 'settingsPage.deleteAccountEmailMismatch') });
      return;
    }

    setAccountDeleting(true);
    try {
      await deleteAccount();
    } catch (error) {
      setDeleteAccountMsg({
        type: 'err',
        text: translate(language, 'settingsPage.deleteAccountFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      });
      setAccountDeleting(false);
    }
  }

  function Feedback({ msg }: { msg: { type: 'ok' | 'err'; text: string } | null }) {
    if (!msg) return null;
    return (
      <div className={`flex items-center gap-2 p-3 rounded-lg text-sm ${msg.type === 'ok' ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' : 'bg-red-50 text-red-700 border border-red-100'}`}>
        {msg.type === 'ok' ? <CheckCircle className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
        {msg.text}
      </div>
    );
  }

  function DetailHeader({ title }: { title: string }) {
    function goBack() {
      if (currentPage === 'profile' && (view === 'password' || view === 'deleteAccount')) {
        setView('profile');
      } else if (currentPage === 'profile') {
        onNavigate('settings');
      } else {
        setView('home');
      }
    }

    return (
      <div className="flex items-center gap-3 mb-7">
        <button
          type="button"
          onClick={goBack}
          aria-label="Back"
          className={`flex h-10 w-10 items-center justify-center rounded-full transition ${darkMode ? 'text-slate-300 hover:bg-slate-800' : 'text-gray-500 hover:bg-gray-100'}`}
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <h2 className={`font-bold text-xl ${darkMode ? 'text-slate-100' : 'text-gray-800'}`}>{title}</h2>
      </div>
    );
  }

  function SettingRow({
    icon,
    iconBg,
    iconColor,
    label,
    value,
    onClick,
    href,
  }: {
    icon: React.ReactNode;
    iconBg: string;
    iconColor: string;
    label: string;
    value?: string;
    onClick?: () => void;
    href?: string;
  }) {
    const className = `no-press-animation flex w-full items-center gap-4 rounded-2xl px-3 py-3.5 text-left transition ${darkMode ? 'hover:bg-slate-800' : 'hover:bg-gray-50'}`;
    const content = <>
        <div
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full shadow-inner shadow-white/60"
          style={{ backgroundColor: iconBg, color: iconColor }}
        >
          {icon}
        </div>
        <div className="flex flex-1 items-center justify-between gap-3 min-w-0">
          <span className={`text-[15px] font-semibold ${darkMode ? 'text-slate-100' : 'text-gray-800'}`}>{label}</span>
          <div className="flex items-center gap-2 min-w-0">
            {value ? <span className={`text-sm truncate ${darkMode ? 'text-slate-400' : 'text-gray-400'}`}>{value}</span> : null}
            <ChevronRight className={`w-5 h-5 shrink-0 ${darkMode ? 'text-slate-500' : 'text-gray-300'}`} />
          </div>
        </div>
      </>;
    return href
      ? <a href={href} className={className}>{content}</a>
      : <button type="button" onClick={onClick} className={className}>{content}</button>;
  }

  const languageOptions: { code: Language; label: string; helper: string }[] = [
    { code: 'ja', label: nativeLanguageNames.ja, helper: translate(language, 'settingsPage.languageJapanese') },
    { code: 'en', label: nativeLanguageNames.en, helper: translate(language, 'settingsPage.languageEnglish') },
    { code: 'vi', label: nativeLanguageNames.vi, helper: translate(language, 'settingsPage.languageVietnamese') },
  ];

  const selectedAvatar = avatarUrl || profile?.avatar_url || '';
  const currentAvatarChoice = AVATAR_CHOICES.find(choice => choice.src === selectedAvatar) ?? null;

  return (
    <Layout
      currentPage={currentPage}
      onNavigate={onNavigate}
      title={translate(language, currentPage === 'profile' ? 'settingsPage.profile' : 'settingsPage.settings')}
      subtitle={translate(language, currentPage === 'profile' ? 'settingsPage.account' : 'settingsPage.preferences')}
    >
      <div className="app-shell max-w-3xl mx-auto space-y-6">

        {view === 'home' && (
          <div className={`rounded-[28px] shadow-[0_20px_40px_rgba(15,23,42,0.06)] ring-1 p-7 space-y-8 ${panelClass}`}>
            <div>
              <p className={`text-[17px] font-semibold px-1 mb-3 ${darkMode ? 'text-slate-100' : 'text-gray-800'}`}>
                {translate(language, 'settingsPage.preferences')}
              </p>
              <div className="space-y-1">
                <SettingRow
                  icon={<Languages className="w-5 h-5" />}
                  iconBg="#e0e7ff"
                  iconColor="#4f46e5"
                  label={translate(language, 'settingsPage.multilingualSupport')}
                  value={nativeLanguageNames[language]}
                  onClick={() => setView('language')}
                />
                <button
                  type="button"
                  role="switch"
                  aria-checked={systemNotificationsEnabled}
                  onClick={() => {
                    if (systemNotificationsEnabled) setSystemNotificationsEnabled(false);
                    else if (systemPermission === 'granted') setSystemNotificationsEnabled(true);
                    else if (systemPermission !== 'denied' && systemPermission !== 'unsupported') void requestSystemPermission();
                  }}
                  disabled={!systemNotificationsEnabled && (systemPermission === 'denied' || systemPermission === 'unsupported')}
                  className={`no-press-animation flex w-full items-center gap-4 rounded-2xl px-3 py-3.5 text-left transition ${darkMode ? 'hover:bg-slate-800 disabled:hover:bg-transparent' : 'hover:bg-gray-50 disabled:hover:bg-transparent'}`}
                >
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-600 shadow-inner shadow-white/60 dark:bg-indigo-950/50 dark:text-indigo-300">
                    <Bell className="h-5 w-5" />
                  </div>
                  <span className={`flex-1 text-[15px] font-semibold ${darkMode ? 'text-slate-100' : 'text-gray-800'}`}>
                    {translate(language, 'settingsPage.notifications')}
                  </span>
                  <span className={`text-sm font-medium ${systemNotificationsEnabled ? 'text-indigo-600 dark:text-indigo-300' : darkMode ? 'text-slate-400' : 'text-gray-400'}`}>
                    {translate(language, systemNotificationsEnabled ? 'settingsPage.notificationsOn' : 'settingsPage.notificationsOff')}
                  </span>
                  <span aria-hidden="true" className={`relative h-7 w-12 shrink-0 rounded-full transition-colors duration-200 ${systemNotificationsEnabled ? 'bg-indigo-500' : 'bg-gray-300 dark:bg-slate-600'}`}>
                    <span className={`absolute left-1 top-1 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${systemNotificationsEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
                  </span>
                </button>
                {(systemPermission === 'denied' || systemPermission === 'unsupported') && !systemNotificationsEnabled && (
                  <p className={`ml-[4.25rem] px-3 text-xs ${panelMutedClass}`}>
                    {translate(language, systemPermission === 'denied' ? 'header.systemNotificationsBlocked' : 'header.systemNotificationsUnsupported')}
                  </p>
                )}
                <button
                  type="button"
                  role="switch"
                  aria-checked={darkMode}
                  onClick={() => setDarkMode(prev => !prev)}
                  className={`no-press-animation flex w-full items-center gap-4 rounded-2xl px-3 py-3.5 text-left transition ${darkMode ? 'hover:bg-slate-800' : 'hover:bg-gray-50'}`}
                >
                  <div
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full shadow-inner shadow-white/60"
                    style={{
                      backgroundColor: darkMode ? '#1e293b' : '#e2e8f0',
                      color: darkMode ? '#f8fafc' : '#334155',
                    }}
                  >
                    <Moon className="w-5 h-5" />
                  </div>
                  <span className={`flex-1 text-[15px] font-semibold ${darkMode ? 'text-slate-100' : 'text-gray-800'}`}>
                    {translate(language, 'settingsPage.darkMode')}
                  </span>
                  <span className={`text-sm font-medium ${darkMode ? 'text-blue-300' : 'text-gray-400'}`}>
                    {darkMode ? translate(language, 'settingsPage.darkModeOn') : translate(language, 'settingsPage.darkModeOff')}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`relative h-7 w-12 shrink-0 rounded-full transition-colors duration-200 ${darkMode ? 'bg-blue-500' : 'bg-gray-300'}`}
                  >
                    <span
                      className={`absolute left-1 top-1 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${darkMode ? 'translate-x-5' : 'translate-x-0'}`}
                    />
                  </span>
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={randomizeAnswerChoices}
                  onClick={() => setRandomizeAnswerChoices(current => !current)}
                  className={`no-press-animation flex w-full items-center gap-4 rounded-2xl px-3 py-3.5 text-left transition ${darkMode ? 'hover:bg-slate-800' : 'hover:bg-gray-50'}`}
                >
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-600 shadow-inner shadow-white/60">
                    <Shuffle className="w-5 h-5" />
                  </div>
                  <span className={`flex-1 text-[15px] font-semibold ${darkMode ? 'text-slate-100' : 'text-gray-800'}`}>
                    {translate(language, 'settingsPage.randomizeAnswerChoices')}
                  </span>
                  <span className={`text-sm font-medium ${randomizeAnswerChoices ? 'text-blue-500' : darkMode ? 'text-slate-400' : 'text-gray-400'}`}>
                    {randomizeAnswerChoices ? translate(language, 'settingsPage.darkModeOn') : translate(language, 'settingsPage.darkModeOff')}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`relative h-7 w-12 shrink-0 rounded-full transition-colors duration-200 ${randomizeAnswerChoices ? 'bg-blue-500' : 'bg-gray-300'}`}
                  >
                    <span
                      className={`absolute left-1 top-1 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${randomizeAnswerChoices ? 'translate-x-5' : 'translate-x-0'}`}
                    />
                  </span>
                </button>
                <SettingRow
                  icon={<Calendar className="w-5 h-5" />}
                  iconBg="#d1fae5"
                  iconColor="#059669"
                  label={translate(language, 'settingsPage.targetExamDate')}
                  value={targetDate || undefined}
                  onClick={() => setView('target')}
                />
                <SettingRow
                  icon={<HelpCircle className="w-5 h-5" />}
                  iconBg="#fce7f3"
                  iconColor="#db2777"
                  label={translate(language, 'settingsPage.help')}
                  onClick={() => setView('help')}
                />
                <SettingRow
                  icon={<Bug className="w-5 h-5" />}
                  iconBg="#fee2e2"
                  iconColor="#dc2626"
                  label={translate(language, 'settingsPage.reportIssue')}
                  onClick={() => onNavigate('issues')}
                />
              </div>
            </div>
          </div>
        )}

        {view === 'profile' && (
          <div className={`min-w-0 rounded-[28px] shadow-[0_20px_40px_rgba(15,23,42,0.06)] ring-1 p-4 sm:p-7 ${panelClass}`}>
            <DetailHeader title={translate(language, 'settingsPage.profile')} />
            <div className="space-y-6">
              <div className="grid min-w-0 gap-7 md:grid-cols-[minmax(220px,0.8fr)_minmax(0,1.7fr)] md:gap-8">
                <div className={`flex flex-col items-center justify-center border-b pb-6 md:border-b-0 md:border-r md:pb-0 md:pr-8 ${darkMode ? 'border-slate-700' : 'border-indigo-100'}`}>
                  <div className={`flex h-44 w-44 items-center justify-center overflow-hidden rounded-full border-4 border-indigo-300 bg-indigo-50 shadow-sm sm:h-56 sm:w-56 ${darkMode ? 'bg-slate-800' : ''}`}>
                    {selectedAvatar ? (
                      <img src={selectedAvatar} alt={translate(language, 'settingsPage.avatar')} className="h-full w-full object-cover" />
                    ) : (
                      <UserRound className={`h-20 w-20 ${darkMode ? 'text-slate-400' : 'text-indigo-300'}`} />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setAvatarEditorOpen(open => !open)}
                    aria-expanded={avatarEditorOpen}
                    className="mt-4 inline-flex items-center gap-2 rounded-full bg-indigo-100 px-5 py-3 text-sm font-bold text-indigo-700 transition hover:bg-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:hover:bg-indigo-900/60"
                  >
                    <Camera className="h-5 w-5" />
                    {translate(language, avatarEditorOpen ? 'settingsPage.closeAvatarEditor' : 'settingsPage.editAvatar')}
                  </button>
                  <p className={`mt-2 text-xs ${panelMutedClass}`}>
                    {currentAvatarChoice ? translate(language, currentAvatarChoice.labelKey) : translate(language, 'settingsPage.avatarNone')}
                  </p>
                </div>
                <div className="min-w-0 space-y-3">
                  {[
                    { label: translate(language, 'settingsPage.name'), value: name, onChange: setName, placeholder: translate(language, 'settingsPage.namePlaceholder'), icon: UserRound, required: true },
                    { label: translate(language, 'settingsPage.studentId'), value: studentId, onChange: setStudentId, placeholder: translate(language, 'settingsPage.studentIdPlaceholder'), icon: IdCard },
                    { label: translate(language, 'settingsPage.class'), value: className, onChange: setClassName, placeholder: translate(language, 'settingsPage.classPlaceholder'), icon: GraduationCap },
                  ].map(field => {
                    const Icon = field.icon;
                    return (
                      <label key={field.label} className={`flex min-w-0 items-center gap-2.5 rounded-2xl border px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3 ${darkMode ? 'border-slate-700 bg-slate-800/60' : 'border-indigo-100 bg-white'}`}>
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300 sm:h-12 sm:w-12">
                          <Icon className="h-5 w-5 sm:h-6 sm:w-6" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={`block text-sm font-medium ${panelMutedClass}`}>{field.label}</span>
                          <input
                            type="text"
                            value={field.value}
                            onChange={event => field.onChange(event.target.value)}
                            placeholder={field.placeholder}
                            required={field.required}
                            className={`block min-w-0 max-w-full w-full border-0 bg-transparent p-0 text-sm font-semibold focus:outline-none focus:ring-0 sm:text-base ${darkMode ? 'text-slate-100 placeholder:text-slate-500' : 'text-indigo-950 placeholder:text-slate-400'}`}
                          />
                        </span>
                      </label>
                    );
                  })}
                  <div className={`flex min-w-0 items-center gap-2.5 rounded-2xl border px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3 ${darkMode ? 'border-slate-700 bg-slate-800/60' : 'border-indigo-100 bg-indigo-50/70'}`}>
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300 sm:h-12 sm:w-12">
                      <Mail className="h-5 w-5 sm:h-6 sm:w-6" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block text-sm font-medium ${panelMutedClass}`}>{translate(language, 'settingsPage.emailAddress')}</span>
                      <span className={`block truncate text-base font-semibold ${darkMode ? 'text-slate-100' : 'text-indigo-950'}`}>{user?.email ?? ''}</span>
                    </span>
                    <Lock className={`h-5 w-5 shrink-0 ${panelMutedClass}`} aria-label={translate(language, 'settingsPage.emailAddress')} />
                  </div>
                  </div>
              </div>
              {avatarEditorOpen && <div className={`rounded-2xl border p-4 ${darkMode ? 'border-slate-700 bg-slate-800/40' : 'border-indigo-100 bg-indigo-50/40'}`}>
                <p className={`mb-3 text-sm font-semibold ${panelSubtleClass}`}>{translate(language, 'settingsPage.chooseAvatarPreset')}</p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {AVATAR_CHOICES.map(choice => {
                    const active = selectedAvatar === choice.src;
                    return (
                      <button
                        key={choice.id}
                        type="button"
                        onClick={() => setAvatarUrl(choice.src)}
                        className={`rounded-2xl border p-3 text-left transition ${active ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-200 dark:border-indigo-400 dark:bg-indigo-950/40 dark:ring-indigo-900/60' : darkMode ? 'border-slate-700 bg-slate-800 hover:border-indigo-500' : 'border-gray-200 bg-white hover:border-indigo-200'}`}
                      >
                        <img src={choice.src} alt={translate(language, choice.labelKey)} className="mx-auto h-16 w-16 rounded-full object-cover shadow-sm" />
                        <span className={`mt-2 flex items-center justify-between gap-2 text-xs font-semibold ${darkMode ? 'text-slate-100' : 'text-gray-700'}`}>
                          {translate(language, choice.labelKey)}
                          {active && <CheckCircle className="h-4 w-4 shrink-0 text-indigo-600" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => setAvatarUrl('')}
                  className={`mt-3 text-sm font-semibold transition ${darkMode ? 'text-slate-300 hover:text-slate-100' : 'text-gray-500 hover:text-gray-800'}`}
                >
                  {translate(language, 'settingsPage.avatarNone')}
                </button>
              </div>}
              <Feedback msg={profileMsg} />
              {profileSaving && <p className={`text-xs ${panelMutedClass}`}>{translate(language, 'settingsPage.saving')}</p>}
            </div>

            <div className={`mt-8 border-t pt-6 ${darkMode ? 'border-slate-700' : 'border-gray-100'}`}>
              <p className={`mb-2 px-1 text-[17px] font-semibold ${darkMode ? 'text-slate-100' : 'text-gray-800'}`}>
                {translate(language, 'settingsPage.account')}
              </p>
              <div className="space-y-1">
                <SettingRow
                  icon={<Lock className="w-5 h-5" />}
                  iconBg="#fef3c7"
                  iconColor="#d97706"
                  label={translate(language, 'settingsPage.changePassword')}
                  onClick={() => setView('password')}
                />
                <SettingRow
                  icon={<Trash2 className="w-5 h-5" />}
                  iconBg="#fee2e2"
                  iconColor="#dc2626"
                  label={translate(language, 'settingsPage.deleteAccount')}
                  onClick={() => setView('deleteAccount')}
                />
              </div>
            </div>
          </div>
        )}

        {view === 'language' && (
          <div className={`rounded-[28px] shadow-[0_20px_40px_rgba(15,23,42,0.06)] ring-1 p-7 ${panelClass}`}>
            <DetailHeader title={translate(language, 'settingsPage.multilingualSupport')} />
            <p className={`text-xs -mt-3 mb-5 ${panelMutedClass}`}>
              {translate(language, 'settingsPage.chooseTheDisplayLanguage')}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {languageOptions.map(option => {
                const active = language === option.code;
                return (
                  <button
                    key={option.code}
                    type="button"
                    onClick={() => setLanguage(option.code)}
                    className={`text-left rounded-xl border px-4 py-3 transition ${
                      active
                        ? 'border-indigo-400 bg-indigo-50 text-indigo-700 shadow-sm dark:border-indigo-500 dark:bg-indigo-950/50 dark:text-indigo-200'
                        : darkMode
                          ? 'border-slate-700 bg-slate-800 text-slate-200 hover:border-indigo-500 hover:bg-slate-700'
                          : 'border-gray-200 bg-white text-gray-600 hover:border-indigo-200 hover:bg-indigo-50/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{option.label}</span>
                      {active && <CheckCircle className="w-4 h-4 text-indigo-600" />}
                    </div>
                    <p className={`text-xs mt-1 ${darkMode ? 'text-slate-400' : 'text-gray-400'}`}>{option.helper}</p>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {view === 'target' && (
          <div className={`rounded-[28px] shadow-[0_20px_40px_rgba(15,23,42,0.06)] ring-1 p-7 ${panelClass}`}>
            <DetailHeader title={translate(language, 'settingsPage.targetExamDate')} />
            <form onSubmit={saveTarget} className="space-y-4">
              <div>
                <label className={`block text-xs font-semibold mb-1.5 ${panelSubtleClass}`}>
                  {translate(language, 'settingsPage.examName')}
                </label>
                <input
                  type="text"
                  value={examName}
                  onChange={e => setExamName(e.target.value)}
                  placeholder={translate(language, 'settingsPage.examNamePlaceholder')}
                  className={inputClass}
                />
              </div>
              <div>
                <label className={`block text-xs font-semibold mb-1.5 ${panelSubtleClass}`}>
                  {translate(language, 'settingsPage.examDate')}
                </label>
                <input
                  type="date"
                  value={targetDate}
                  onChange={e => setTargetDate(e.target.value)}
                  className={dateInputClass}
                  required
                />
              </div>
              {targetDate && (
                <div className={`px-4 py-3 rounded-xl border ${darkMode ? 'bg-slate-800 border-slate-700' : 'bg-blue-50 border-blue-100'}`}>
                  <p className={`text-sm ${darkMode ? 'text-blue-300' : 'text-blue-700'}`}>
                    {translate(language, 'settingsPage.daysUntilExam', {
                      count: Math.max(0, Math.ceil((new Date(targetDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24))),
                    })}
                  </p>
                </div>
              )}
              <Feedback msg={targetMsg} />
              <button
                type="submit"
                disabled={targetSaving || !targetDate}
                className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 text-white rounded-xl text-sm font-semibold hover:bg-emerald-700 transition disabled:opacity-60"
              >
                <Save className="w-4 h-4" />
                {targetSaving ? translate(language, 'settingsPage.saving') : translate(language, 'settingsPage.saveAction')}
              </button>
            </form>
          </div>
        )}

        {view === 'password' && (
          <div className={`rounded-[28px] shadow-[0_20px_40px_rgba(15,23,42,0.06)] ring-1 p-7 ${panelClass}`}>
            <DetailHeader title={translate(language, 'settingsPage.changePassword')} />
            <form onSubmit={changePassword} className="space-y-4">
              <div>
                <label className={`block text-xs font-semibold mb-1.5 ${panelSubtleClass}`}>{translate(language, 'settingsPage.currentPassword')}</label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={e => setCurrentPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  className={inputClass}
                  required
                />
              </div>
              <div>
                <label className={`block text-xs font-semibold mb-1.5 ${panelSubtleClass}`}>{translate(language, 'settingsPage.newPassword')}</label>
                <input
                  type="password"
                  value={newPassword}
                  onChange={e => setNewPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="new-password"
                  className={inputClass}
                  required
                  minLength={6}
                />
              </div>
              <div>
                <label className={`block text-xs font-semibold mb-1.5 ${panelSubtleClass}`}>{translate(language, 'settingsPage.confirmNewPassword')}</label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="new-password"
                  className={inputClass}
                  required
                  minLength={6}
                />
              </div>
              <Feedback msg={passwordMsg} />
              <button
                type="submit"
                disabled={passwordSaving}
                className="flex items-center gap-2 px-5 py-2.5 bg-amber-500 text-white rounded-xl text-sm font-semibold hover:bg-amber-600 transition disabled:opacity-60"
              >
                <Lock className="w-4 h-4" />
                {passwordSaving ? translate(language, 'settingsPage.changing') : translate(language, 'settingsPage.changePasswordAction')}
              </button>
            </form>
          </div>
        )}

        {view === 'deleteAccount' && (
          <div className={`rounded-[28px] shadow-[0_20px_40px_rgba(15,23,42,0.06)] ring-1 p-7 ${panelClass}`}>
            <DetailHeader title={translate(language, 'settingsPage.deleteAccount')} />
            <div className={`mb-5 rounded-2xl border p-4 ${darkMode ? 'border-red-900/70 bg-red-950/30' : 'border-red-100 bg-red-50'}`}>
              <p className={`text-sm font-semibold ${darkMode ? 'text-red-300' : 'text-red-700'}`}>
                {translate(language, 'settingsPage.deleteAccountWarningTitle')}
              </p>
              <p className={`mt-1 text-sm leading-relaxed ${darkMode ? 'text-red-200/80' : 'text-red-600'}`}>
                {translate(language, 'settingsPage.deleteAccountWarningBody')}
              </p>
            </div>
            <form onSubmit={handleDeleteAccount} className="space-y-4">
              <div>
                <label className={`block text-xs font-semibold mb-1.5 ${panelSubtleClass}`}>
                  {translate(language, 'settingsPage.deleteAccountConfirmEmail', { email: user?.email ?? '' })}
                </label>
                <input
                  type="email"
                  value={deleteConfirmation}
                  onChange={event => setDeleteConfirmation(event.target.value)}
                  placeholder={user?.email ?? ''}
                  autoComplete="off"
                  className={inputClass}
                  required
                />
              </div>
              <Feedback msg={deleteAccountMsg} />
              <button
                type="submit"
                disabled={accountDeleting || deleteConfirmation.trim().toLowerCase() !== (user?.email ?? '').trim().toLowerCase()}
                className="flex items-center gap-2 px-5 py-2.5 bg-red-600 text-white rounded-xl text-sm font-semibold hover:bg-red-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-4 h-4" />
                {accountDeleting
                  ? translate(language, 'settingsPage.deletingAccount')
                  : translate(language, 'settingsPage.deleteAccountAction')}
              </button>
            </form>
          </div>
        )}

        {view === 'help' && (
          <div className={`rounded-[28px] shadow-[0_20px_40px_rgba(15,23,42,0.06)] ring-1 p-7 ${panelClass}`}>
            <DetailHeader title={translate(language, 'settingsPage.help')} />
            <p className={`text-sm -mt-4 mb-5 ${panelMutedClass}`}>
              {translate(language, 'settingsPage.helpIntro')}
            </p>
            <div className="space-y-2">
              {([
                ['practice', 'settingsPage.helpPracticeTitle', 'settingsPage.helpPracticeBody'],
                ['mockExam', 'settingsPage.helpMockExamTitle', 'settingsPage.helpMockExamBody'],
                ['battle', 'settingsPage.helpBattleTitle', 'settingsPage.helpBattleBody'],
                ['points', 'settingsPage.helpPointsTitle', 'settingsPage.helpPointsBody'],
                ['account', 'settingsPage.helpAccountTitle', 'settingsPage.helpAccountBody'],
              ] as const).map(([key, titleKey, bodyKey]) => {
                const isOpen = openFaq === key;
                return (
                  <div key={key} className={`rounded-2xl border overflow-hidden ${darkMode ? 'border-slate-700' : 'border-gray-100'}`}>
                    <button
                      type="button"
                      onClick={() => setOpenFaq(isOpen ? null : key)}
                      className={`flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition ${darkMode ? 'hover:bg-slate-800' : 'hover:bg-gray-50'}`}
                    >
                      <span className={`text-[15px] font-semibold ${darkMode ? 'text-slate-100' : 'text-gray-800'}`}>
                        {translate(language, titleKey)}
                      </span>
                      <ChevronDown
                        className={`w-4 h-4 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''} ${darkMode ? 'text-slate-400' : 'text-gray-400'}`}
                      />
                    </button>
                    {isOpen && (
                      <div className={`px-4 pb-4 text-sm leading-relaxed ${darkMode ? 'text-slate-300' : 'text-gray-500'}`}>
                        {translate(language, bodyKey)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

      </div>
    </Layout>
  );
}

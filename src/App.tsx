import { translateMessage, translate } from './i18n';
import { useLanguage } from './contexts/LanguageContext';
import { lazy, Suspense, useEffect, useState } from 'react';
import { createPracticeSession, loadPracticeSession, practiceErrorMessage, preloadQuestionCatalog } from './lib/practice';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { NotificationProvider } from './contexts/NotificationContext';
import FirstLoginGuide from './components/FirstLoginGuide';
import { isSupabaseEnabled, supabase } from './lib/supabase';
import { getActiveOnlineBattle } from './lib/onlineBattle';
import type { BattleRoom, Page, Question } from './types';

const AIChatPage = lazy(() => import('./pages/AIChatPage'));
const AdminPage = lazy(() => import('./pages/AdminPage'));
const BattlePage = lazy(() => import('./pages/BattlePage'));
const HomePage = lazy(() => import('./pages/HomePage'));
const GoogleAccountSetupPage = lazy(() => import('./pages/GoogleAccountSetupPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const MaterialsPage = lazy(() => import('./pages/MaterialsPage.tsx'));
const MockExamPage = lazy(() => import('./pages/MockExamPage'));
const PracticeListPage = lazy(() => import('./pages/PracticeListPage'));
const PracticeQuestionPage = lazy(() => import('./pages/PracticeQuestionPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const IssuesPage = lazy(() => import('./pages/IssuesPage'));

const pagePaths: Record<Page, string> = {
  home: '/',
  'practice-list': '/practice',
  'practice-question': '/practice/session',
  'mock-exam': '/mock-exam',
  battle: '/battle',
  'ai-chat': '/ai-chat',
  materials: '/materials',
  settings: '/settings',
  profile: '/settings/profile',
  issues: '/issues',
  results: '/results',
  admin: '/admin',
};

function LoadingScreen() {
  const { language } = useLanguage();
  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <div className="w-10 h-10 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-sm text-gray-500">{translate(language, 'ui.loading')}</p>
      </div>
    </div>
  );
}

function usePageNavigation() {
  const navigate = useNavigate();

  return (page: Page) => {
    navigate(pagePaths[page] ?? pagePaths.home);
  };
}

function ProtectedRoute({ children }: { children: JSX.Element }) {
  const { user, loading, needsGoogleAccountSetup } = useAuth();
  const location = useLocation();

  if (loading) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" replace state={{ from: location }} />;
  if (needsGoogleAccountSetup) return <Navigate to="/google-account-setup" replace />;

  return children;
}

function AdminRoute({ children }: { children: JSX.Element }) {
  const { isAdmin, loading } = useAuth();

  if (loading) return <LoadingScreen />;
  if (!isAdmin) return <Navigate to="/" replace />;

  return children;
}

export function LoginRoute() {
  const { user, loading, passwordRecoveryState, needsGoogleAccountSetup } = useAuth();

  if (loading) return <LoadingScreen />;
  if (user && (passwordRecoveryState === 'idle' || passwordRecoveryState === 'invalid')) {
    return <Navigate to={needsGoogleAccountSetup ? '/google-account-setup' : '/'} replace />;
  }

  return <LoginPage />;
}

function GoogleAccountSetupRoute() {
  const { user, loading, needsGoogleAccountSetup } = useAuth();

  if (loading) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" replace />;
  if (!needsGoogleAccountSetup) return <Navigate to="/" replace />;

  return <GoogleAccountSetupPage />;
}

function PracticeListRoute() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const onNavigate = usePageNavigation();

  return (
    <PracticeListPage
      currentPage="practice-list"
      onNavigate={onNavigate}
      onStartPractice={async (subjectId: string, questions: Question[]) => {
        if (!user) return;
        const id = await createPracticeSession(user.id, subjectId, questions);
        navigate(`/practice/session?id=${encodeURIComponent(id)}`);
      }}
    />
  );
}

function PracticeSessionRoute() {
  const { language } = useLanguage();
  const onNavigate = usePageNavigation();
  const { user } = useAuth();
  const location = useLocation();
  const userId = user?.id;
  const sessionId = new URLSearchParams(location.search).get('id');
  const [loaded, setLoaded] = useState<{ id: string; data: Awaited<ReturnType<typeof loadPracticeSession>> } | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!userId || !sessionId) return;
    let cancelled = false;
    setError('');
    setLoaded(null);
    loadPracticeSession(userId, sessionId).then(data => {
      if (!cancelled) setLoaded({ id: sessionId, data });
    }).catch(error => {
      if (!cancelled) setError(practiceErrorMessage(error, 'Unable to restore practice session.'));
    });
    return () => { cancelled = true; };
  }, [userId, sessionId, attempt]);

  if (!sessionId) return <Navigate to="/practice" replace />;
  if (error) return (
    <div className="max-w-lg mx-auto p-8 space-y-4">
      <p role="alert">{translateMessage(language, error)}</p>
      <button type="button" className="mr-4 text-blue-600" onClick={() => setAttempt(value => value + 1)}>{translate(language, 'ui.retry')}</button>
      <button type="button" className="text-blue-600" onClick={() => onNavigate('practice-list')}>{translate(language, 'ui.backPractice')}</button>
    </div>
  );
  if (!loaded || loaded.id !== sessionId) return <LoadingScreen />;
  return (
    <PracticeQuestionPage key={sessionId} currentPage="practice-question" onNavigate={onNavigate}
      questions={loaded.data.questions} sessionId={sessionId}
      initialAnswers={loaded.data.answers} initiallyFinished={loaded.data.finished} />
  );
}

function AppRoutes() {
  const onNavigate = usePageNavigation();
  const navigate = useNavigate();

  return (
    <>
      <Suspense fallback={<LoadingScreen />}>
        <Routes>
          <Route path="/login" element={<LoginRoute />} />
          <Route path="/google-account-setup" element={<GoogleAccountSetupRoute />} />
          <Route path="/" element={<ProtectedRoute><HomePage currentPage="home" onNavigate={onNavigate} onSetExamDate={() => navigate('/settings/exam-target')} /></ProtectedRoute>} />
          <Route path="/practice" element={<ProtectedRoute><PracticeListRoute /></ProtectedRoute>} />
          <Route path="/practice/session" element={<ProtectedRoute><PracticeSessionRoute /></ProtectedRoute>} />
          <Route path="/mock-exam" element={<ProtectedRoute><MockExamPage currentPage="mock-exam" onNavigate={onNavigate} /></ProtectedRoute>} />
          <Route path="/battle" element={<ProtectedRoute><BattlePage currentPage="battle" onNavigate={onNavigate} /></ProtectedRoute>} />
          <Route path="/ai-chat" element={<ProtectedRoute><AIChatPage currentPage="ai-chat" onNavigate={onNavigate} /></ProtectedRoute>} />
          <Route path="/materials" element={<ProtectedRoute><MaterialsPage currentPage="materials" onNavigate={onNavigate} /></ProtectedRoute>} />
          <Route path="/settings" element={<ProtectedRoute><SettingsPage currentPage="settings" onNavigate={onNavigate} /></ProtectedRoute>} />
          <Route path="/settings/exam-target" element={<ProtectedRoute><SettingsPage currentPage="settings" onNavigate={onNavigate} initialView="target" /></ProtectedRoute>} />
          <Route path="/settings/profile" element={<ProtectedRoute><SettingsPage currentPage="profile" onNavigate={onNavigate} /></ProtectedRoute>} />
          <Route path="/issues" element={<ProtectedRoute><IssuesPage currentPage="issues" onNavigate={onNavigate} /></ProtectedRoute>} />
          <Route path="/admin" element={<ProtectedRoute><AdminRoute><AdminPage currentPage="admin" onNavigate={onNavigate} /></AdminRoute></ProtectedRoute>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <FirstLoginGuide />
    </>
  );
}

function QuestionCatalogPreloader() {
  const { user } = useAuth();
  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;
    const timer = window.setTimeout(() => {
      void preloadQuestionCatalog().catch(() => undefined);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [userId]);

  return null;
}

export function ActiveBattleRedirector() {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const userId = user?.id;

  useEffect(() => {
    if (!isSupabaseEnabled || !userId || location.pathname === '/battle') return;
    let current = true;
    let checking = false;
    async function check() {
      if (checking) return;
      checking = true;
      try {
        const managed = await getActiveOnlineBattle().catch(() => null);
        if (!current) return;
        if (managed?.match_id) {
          navigate('/battle');
          return;
        }
        const { data, error } = await supabase.from('battle_rooms').select('*')
          .eq('creator_id', userId).eq('status', 'active')
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (current && !error && (data as BattleRoom | null)?.opponent_id) navigate('/battle');
      } catch {
        // A later focus or network event rechecks the server.
      } finally {
        checking = false;
      }
    }
    void check();
    window.addEventListener('online', check);
    window.addEventListener('focus', check);
    return () => {
      current = false;
      window.removeEventListener('online', check);
      window.removeEventListener('focus', check);
    };
  }, [location.pathname, navigate, userId]);

  useEffect(() => {
    if (!isSupabaseEnabled || !userId) return;

    const channel = supabase
      .channel(`creator-active-battle-${userId}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'battle_rooms',
        filter: `creator_id=eq.${userId}`,
      }, payload => {
        const room = payload.new as BattleRoom;
        if (room.status === 'active' && room.opponent_id && window.location.pathname !== '/battle') {
          navigate('/battle');
        }
      })
      .subscribe();

    return () => { void supabase.removeChannel(channel); };
  }, [navigate, userId]);

  return null;
}

export default function App() {
  useEffect(() => {
    const savedTheme = window.localStorage.getItem('manabi-theme');
    document.documentElement.classList.toggle('dark', savedTheme === 'dark');
  }, []);

  return (
    <BrowserRouter>
      <AuthProvider>
        <NotificationProvider>
          <QuestionCatalogPreloader />
          <ActiveBattleRedirector />
          <AppRoutes />
        </NotificationProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

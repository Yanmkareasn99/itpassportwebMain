import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { translate } from '../i18n';
import { useAuth } from './AuthContext';
import { useLanguage } from './LanguageContext';
import type { Page } from '../types';

export interface AppNotification {
  id: number;
  title: string;
  body: string;
  time: string;
  destination: Page;
}

type SystemNotificationPermission = NotificationPermission | 'unsupported';

interface NotificationContextValue {
  notifications: AppNotification[];
  readNotificationIds: Set<number>;
  unreadCount: number;
  systemPermission: SystemNotificationPermission;
  systemNotificationsEnabled: boolean;
  markAsRead: (id: number) => void;
  markAllAsRead: () => void;
  requestSystemPermission: () => Promise<SystemNotificationPermission>;
  setSystemNotificationsEnabled: (enabled: boolean) => void;
}

const DEFAULT_READ_NOTIFICATION_IDS = [3];

const NotificationContext = createContext<NotificationContextValue | null>(null);

function readSavedIds(storageKey: string, fallback: number[] = []) {
  try {
    const savedIds = window.localStorage.getItem(storageKey);
    return new Set(savedIds ? (JSON.parse(savedIds) as number[]) : fallback);
  } catch {
    return new Set(fallback);
  }
}

function currentSystemPermission(): SystemNotificationPermission {
  return typeof window !== 'undefined' && 'Notification' in window
    ? Notification.permission
    : 'unsupported';
}

async function showSystemNotification(item: AppNotification) {
  const url = item.destination === 'home'
    ? '/'
    : `/${item.destination === 'practice-list' ? 'practice' : item.destination}`;

  if ('serviceWorker' in navigator) {
    const registration = await navigator.serviceWorker.getRegistration();
    if (registration) {
      await registration.showNotification(item.title, {
        body: item.body,
        icon: '/manabi-home-icon-192.png',
        badge: '/manabi-home-icon-192.png',
        tag: `manabi-notification-${item.id}`,
        data: { url },
      });
      return;
    }
  }

  const notification = new Notification(item.title, {
    body: item.body,
    icon: '/manabi-home-icon-192.png',
    tag: `manabi-notification-${item.id}`,
  });
  notification.onclick = () => {
    window.focus();
    window.location.assign(url);
    notification.close();
  };
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  const { language } = useLanguage();
  const userKey = profile?.id ?? 'guest';
  const readStorageKey = `manabi-notifications-read:${userKey}`;
  const shownStorageKey = `manabi-system-notifications-shown:${userKey}`;
  const enabledStorageKey = `manabi-system-notifications-enabled:${userKey}`;
  const [readNotificationIds, setReadNotificationIds] = useState<Set<number>>(
    () => readSavedIds(readStorageKey, DEFAULT_READ_NOTIFICATION_IDS),
  );
  const [systemPermission, setSystemPermission] = useState<SystemNotificationPermission>(
    currentSystemPermission,
  );
  const [systemNotificationsEnabled, setSystemNotificationsEnabledState] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem(enabledStorageKey) !== 'false'
      && currentSystemPermission() === 'granted';
  });

  const notifications = useMemo<AppNotification[]>(() => [
    {
      id: 1,
      title: translate(language, 'header.todayStudyReminder'),
      body: translate(language, 'header.takeOneMockExamAndReviewWeakAreas'),
      time: translate(language, 'header.5MinAgo'),
      destination: 'mock-exam',
    },
    {
      id: 2,
      title: translate(language, 'header.materialsAreAvailable'),
      body: translate(language, 'header.studentsCanCheckMaterialsAnytimeMakingInformationSharing'),
      time: translate(language, 'header.1HourAgo'),
      destination: 'materials',
    },
    {
      id: 3,
      title: translate(language, 'header.reviewRecommended'),
      body: translate(language, 'header.reviewTheQuestionsYouMissedLastTime'),
      time: translate(language, 'header.yesterday'),
      destination: 'practice-list',
    },
  ], [language]);

  useEffect(() => {
    setReadNotificationIds(readSavedIds(readStorageKey, DEFAULT_READ_NOTIFICATION_IDS));
  }, [readStorageKey]);

  useEffect(() => {
    const savedPreference = window.localStorage.getItem(enabledStorageKey);
    setSystemNotificationsEnabledState(savedPreference === null
      ? currentSystemPermission() === 'granted'
      : savedPreference === 'true');
  }, [enabledStorageKey]);

  const saveReadIds = useCallback((ids: Set<number>) => {
    setReadNotificationIds(ids);
    window.localStorage.setItem(readStorageKey, JSON.stringify([...ids]));
  }, [readStorageKey]);

  const markAsRead = useCallback((id: number) => {
    setReadNotificationIds(current => {
      const next = new Set(current);
      next.add(id);
      window.localStorage.setItem(readStorageKey, JSON.stringify([...next]));
      return next;
    });
  }, [readStorageKey]);

  const markAllAsRead = useCallback(() => {
    saveReadIds(new Set(notifications.map(item => item.id)));
  }, [notifications, saveReadIds]);

  const publishUnreadNotifications = useCallback(async () => {
    if (!profile?.id || !systemNotificationsEnabled || currentSystemPermission() !== 'granted') return;

    const shownIds = readSavedIds(shownStorageKey);
    const pending = notifications.filter(
      item => !readNotificationIds.has(item.id) && !shownIds.has(item.id),
    );

    for (const item of pending) {
      try {
        await showSystemNotification(item);
        shownIds.add(item.id);
      } catch (error) {
        console.warn('Unable to show system notification:', error);
      }
    }
    window.localStorage.setItem(shownStorageKey, JSON.stringify([...shownIds]));
  }, [notifications, profile?.id, readNotificationIds, shownStorageKey, systemNotificationsEnabled]);

  useEffect(() => {
    if (systemPermission === 'granted' && systemNotificationsEnabled) void publishUnreadNotifications();
  }, [publishUnreadNotifications, systemNotificationsEnabled, systemPermission]);

  const setSystemNotificationsEnabled = useCallback((enabled: boolean) => {
    setSystemNotificationsEnabledState(enabled);
    window.localStorage.setItem(enabledStorageKey, String(enabled));
  }, [enabledStorageKey]);

  const requestSystemPermission = useCallback(async () => {
    if (!('Notification' in window)) {
      setSystemPermission('unsupported');
      return 'unsupported' as const;
    }

    const permission = await Notification.requestPermission();
    setSystemPermission(permission);
    if (permission === 'granted') setSystemNotificationsEnabled(true);
    return permission;
  }, [setSystemNotificationsEnabled]);

  const value = useMemo<NotificationContextValue>(() => ({
    notifications,
    readNotificationIds,
    unreadCount: notifications.filter(item => !readNotificationIds.has(item.id)).length,
    systemPermission,
    systemNotificationsEnabled,
    markAsRead,
    markAllAsRead,
    requestSystemPermission,
    setSystemNotificationsEnabled,
  }), [
    markAllAsRead,
    markAsRead,
    notifications,
    readNotificationIds,
    requestSystemPermission,
    systemPermission,
    systemNotificationsEnabled,
    setSystemNotificationsEnabled,
  ]);

  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
}

// Hooks intentionally share this module with their provider component.
// eslint-disable-next-line react-refresh/only-export-components
export function useNotifications() {
  const context = useContext(NotificationContext);
  if (!context) throw new Error('useNotifications must be used inside NotificationProvider');
  return context;
}

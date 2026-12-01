import { isRunningInExpoGo } from 'expo';
import { Platform } from 'react-native';

type NotificationsModule = typeof import('expo-notifications');

/**
 * FR-10 phone notifications.
 *
 * Since SDK 53, Expo Go on Android doesn't include expo-notifications: just importing the
 * package there throws "Android Push notifications ... removed from Expo Go". So the package is
 * loaded lazily, and never on Android Expo Go. In that case the app shows alerts as an in-app
 * banner instead. iOS Expo Go and development builds on both platforms get real notifications.
 */
export const phoneNotificationsAvailable = !(Platform.OS === 'android' && isRunningInExpoGo());

let cached: NotificationsModule | null | undefined;

function load(): NotificationsModule | null {
  if (cached !== undefined) return cached;
  if (!phoneNotificationsAvailable) {
    cached = null;
    return cached;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-notifications') as NotificationsModule;
    mod.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
    cached = mod;
  } catch {
    cached = null;
  }
  return cached;
}

export async function requestNotificationPermission(): Promise<boolean> {
  const mod = load();
  if (!mod) return false;
  try {
    return (await mod.requestPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/** Shows a local notification. Returns false if the caller should fall back to an in-app banner. */
export async function showLocalNotification(title: string, body: string, data: Record<string, unknown> = {}): Promise<boolean> {
  const mod = load();
  if (!mod) return false;
  try {
    await mod.scheduleNotificationAsync({ content: { title, body, data }, trigger: null });
    return true;
  } catch {
    return false;
  }
}

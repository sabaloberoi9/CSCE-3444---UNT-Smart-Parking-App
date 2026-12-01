import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { InAppAlertBanner, StatusBanner, TabBar } from './src/components/Chrome';
import { AppProvider, useApp } from './src/state/AppContext';
import { NavProvider } from './src/state/NavContext';
import AlertsScreen from './src/screens/AlertsScreen';
import LoginScreen from './src/screens/LoginScreen';
import MapScreen from './src/screens/MapScreen';
import ParkedScreen from './src/screens/ParkedScreen';
import PlanScreen from './src/screens/PlanScreen';
import ProfileScreen from './src/screens/ProfileScreen';
import ScheduleScreen from './src/screens/ScheduleScreen';
import { colors } from './src/theme';

function Root() {
  const { ready, user, tab } = useApp();

  if (!ready) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.green} />
      </View>
    );
  }
  if (!user) return <LoginScreen />;

  return (
    <View style={{ flex: 1 }}>
      <StatusBanner />
      <View style={{ flex: 1 }}>
        {/* Map and Park stay mounted so routes, selections and recommendations survive tab switches */}
        <View style={[StyleSheet.absoluteFill, tab !== 'map' && styles.hidden]}><MapScreen /></View>
        <View style={[StyleSheet.absoluteFill, tab !== 'plan' && styles.hidden]}><PlanScreen /></View>
        {tab === 'schedule' && <ScheduleScreen />}
        {tab === 'parked' && <ParkedScreen />}
        {tab === 'alerts' && <AlertsScreen />}
        {tab === 'profile' && <ProfileScreen />}
        <InAppAlertBanner />
      </View>
      <TabBar />
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppProvider>
        <NavProvider>
          <SafeAreaView style={{ flex: 1, backgroundColor: colors.card }} edges={['top', 'bottom']}>
            <StatusBar style="dark" />
            <Root />
          </SafeAreaView>
        </NavProvider>
      </AppProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  hidden: { display: 'none' },
});

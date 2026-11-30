import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useState } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ReportFlow } from "./src/components/ReportFlow";
import { fontAssets } from "./src/theme/fonts";

const FONT_WAIT_MS = 3_000;

// Keep the splash up until the first real screen is ready.
SplashScreen.preventAutoHideAsync().catch(() => {});

export default function App() {
  const [loaded, error] = useFonts(fontAssets);
  const [waited, setWaited] = useState(false);
  const [flowReady, setFlowReady] = useState(false);
  const onReady = useCallback(() => setFlowReady(true), []);

  // A font that is slow or fails must not stop a report being sent: fall back to system fonts.
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), FONT_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (error) console.error("GridLock: fonts failed to load", error);
  }, [error]);

  const fontsDone = loaded || error !== null || waited;

  useEffect(() => {
    if (fontsDone && flowReady) SplashScreen.hideAsync().catch(() => {});
  }, [fontsDone, flowReady]);

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {fontsDone ? <ReportFlow onReady={onReady} /> : null}
    </SafeAreaProvider>
  );
}

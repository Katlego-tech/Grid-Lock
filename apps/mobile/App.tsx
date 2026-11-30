import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ReportFlow } from "./src/components/ReportFlow";
import { fontAssets } from "./src/theme/fonts";

export default function App() {
  const [loaded, error] = useFonts(fontAssets);
  // A font that fails to load must not stop a report being sent: fall back to the system font.
  const ready = loaded || error !== null;
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {ready ? <ReportFlow /> : null}
    </SafeAreaProvider>
  );
}

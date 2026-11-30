import { Linking, Pressable, StyleSheet, Text, View } from "react-native";

export default function App() {
  return (
    <View style={styles.emergencyLine}>
      <Text>In danger right now?</Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => void Linking.openURL("tel:10111")}
        style={styles.button}
      >
        <Text>Call SAPS 10111</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  emergencyLine: { padding: 16 },
  button: { minHeight: 44, minWidth: 44, justifyContent: "center" },
});

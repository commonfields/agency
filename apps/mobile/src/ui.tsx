import { createContext, useContext, type ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
  type TextInputProps,
} from "react-native";
export const light = {
  canvas: "#f9f9f9",
  paper: "#ffffff",
  ink: "#242424",
  muted: "#727272",
  line: "#e2e2e2",
  action: "#272727",
  onAction: "#ffffff",
  wrong: "#b9382f",
  soft: "#eeeeee",
};
export type Palette = typeof light;
const dark: Palette = {
  canvas: "#1a1a1a",
  paper: "#242424",
  ink: "#ececec",
  muted: "#a0a0a0",
  line: "#393939",
  action: "#ececec",
  onAction: "#1a1a1a",
  wrong: "#ff9a90",
  soft: "#303030",
};
const Theme = createContext(light);
export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <Theme.Provider value={useColorScheme() === "dark" ? dark : light}>
      {children}
    </Theme.Provider>
  );
}
export const usePalette = () => useContext(Theme);
export function Txt({
  children,
  muted = false,
  large = false,
  error = false,
}: {
  children: ReactNode;
  muted?: boolean;
  large?: boolean;
  error?: boolean;
}) {
  const t = usePalette();
  return (
    <Text
      selectable
      style={{
        color: error ? t.wrong : muted ? t.muted : t.ink,
        fontSize: large ? 24 : 15,
        lineHeight: large ? 31 : 23,
        fontWeight: large ? "600" : "400",
      }}
    >
      {children}
    </Text>
  );
}
export function Button({
  title,
  onPress,
  secondary = false,
  disabled = false,
  busy = false,
}: {
  title: string;
  onPress: () => void;
  secondary?: boolean;
  disabled?: boolean;
  busy?: boolean;
}) {
  const t = usePalette();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 46,
        borderRadius: 9,
        paddingHorizontal: 14,
        paddingVertical: 11,
        backgroundColor: secondary ? t.soft : t.action,
        opacity: disabled || busy ? 0.45 : pressed ? 0.75 : 1,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
      })}
    >
      {busy && <ActivityIndicator color={secondary ? t.ink : t.onAction} />}
      <Text
        style={{
          fontSize: 14,
          fontWeight: "600",
          color: secondary ? t.ink : t.onAction,
        }}
      >
        {title}
      </Text>
    </Pressable>
  );
}
export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const t = usePalette();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: t.muted, fontSize: 13 }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={t.muted}
        {...props}
        style={[
          {
            borderWidth: 1,
            borderColor: t.line,
            borderRadius: 9,
            minHeight: 48,
            color: t.ink,
            fontSize: 16,
            padding: 12,
            textAlignVertical: props.multiline ? "top" : "center",
          },
          props.style,
        ]}
      />
    </View>
  );
}
export function Box({ children }: { children: ReactNode }) {
  const t = usePalette();
  return (
    <View
      style={{
        backgroundColor: t.paper,
        borderWidth: 1,
        borderColor: t.line,
        borderRadius: 12,
        padding: 16,
        gap: 12,
      }}
    >
      {children}
    </View>
  );
}
export function ErrorNote({ message }: { message: string | null }) {
  return message ? (
    <View accessibilityRole="alert">
      <Txt error>{message}</Txt>
    </View>
  ) : null;
}
export const styles = StyleSheet.create({
  page: { padding: 18, gap: 18 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  grow: { flex: 1 },
  separator: { height: 12 },
});

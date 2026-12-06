import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Modal,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { fetch as nativeFetch } from "expo/fetch";
import * as Linking from "expo-linking";
import * as Crypto from "expo-crypto";
import { Api, Ack } from "./src/api";
import { Businesses, Catalog, type Credential } from "./src/contracts";
import { vault } from "./src/vault";
import { Pair } from "./src/Pair";
import {
  ChatList,
  ConversationScreen,
  selectionOf,
  type ChatTarget,
  type ModelChoice,
  type Pending,
} from "./src/Chat";
import { TaskScreen } from "./src/Tasks";
import { AccountScreen, UsageScreen } from "./src/Account";
import { InboxScreen } from "./src/Inbox";
import {
  ThemeProvider,
  Button,
  ErrorNote,
  Txt,
  styles,
  usePalette,
} from "./src/ui";
import { useResource, messageOf } from "./src/resource";

type Session =
  | { kind: "loading" }
  | { kind: "signedOut"; error: string | null }
  | { kind: "ready"; credential: Credential };
export default function App() {
  const [session, setSession] = useState<Session>({ kind: "loading" });
  const [link, setLink] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void vault
      .load()
      .then((credential) => {
        if (live)
          setSession(
            credential
              ? { kind: "ready", credential }
              : { kind: "signedOut", error: null },
          );
      })
      .catch(() => {
        if (live)
          setSession({
            kind: "signedOut",
            error:
              "Protected storage is unavailable. Unlock this phone and reopen OpenRecord.",
          });
      });
    void Linking.getInitialURL().then((url) => {
      if (live) setLink(url);
    });
    const sub = Linking.addEventListener("url", (event) => setLink(event.url));
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  const invalidate = useCallback((credential: Credential) => {
    setSession((previous) =>
      previous.kind === "ready" &&
      previous.credential.token === credential.token &&
      previous.credential.server === credential.server
        ? {
            kind: "signedOut",
            error:
              "This device’s access ended. Create a new pairing link to reconnect.",
          }
        : previous,
    );
    void vault.clear(credential).catch(() => undefined);
  }, []);
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <Frame>
          {session.kind === "loading" ? (
            <ActivityIndicator />
          ) : session.kind === "signedOut" ? (
            <>
              <ErrorNote message={session.error} />
              <Pair
                initialLink={link}
                onConnected={(credential) => {
                  setLink(null);
                  setSession({ kind: "ready", credential });
                }}
              />
            </>
          ) : (
            <Workspace
              key={`${session.credential.server}:${session.credential.deviceId ?? "device"}`}
              credential={session.credential}
              onInvalid={invalidate}
            />
          )}
        </Frame>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
function Frame({ children }: { children: React.ReactNode }) {
  const t = usePalette();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.canvas }}>
      {children}
    </SafeAreaView>
  );
}
type Tab = "Chat" | "Inbox" | "Tasks" | "Usage" | "Account";
const tabs: readonly Tab[] = ["Chat", "Inbox", "Tasks", "Usage", "Account"];
function Workspace({
  credential,
  onInvalid,
}: {
  credential: Credential;
  onInvalid: (credential: Credential) => void;
}) {
  const t = usePalette();
  const api = useMemo(
    () => new Api(credential, nativeFetch, () => onInvalid(credential)),
    [credential, onInvalid],
  );
  const [tab, setTab] = useState<Tab>("Chat");
  const [business, setBusiness] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [target, setTarget] = useState<ChatTarget | null>(null);
  const [foreground, setForeground] = useState(
    AppState.currentState === "active",
  );
  const [selected, setSelected] = useState<ModelChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selectionChosen = useRef(false);
  const drafts=useRef(new Map<string,{text:string;pending:Pending|null}>());
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [businesses, catalog] = await Promise.all([
        api.request("/api/businesses", Businesses, { signal }),
        api.request("/api/agent/providers", Catalog, { signal }),
      ]);
      return { businesses: businesses.businesses, catalog };
    },
    [api],
  );
  const { state, refresh } = useResource(load, foreground ? 30000 : 0);
  const data = state.kind === "ready" ? state.value : null;
  const models = useMemo(() => {
    const choices: ModelChoice[] = [];
    if (data?.catalog.hosted)
      choices.push({ kind: "hosted", label: data.catalog.hosted.model });
    for (const i of data?.catalog.instances ?? []) {
      if (
        !i.enabled ||
        !i.installed ||
        i.state !== "ready" ||
        i.auth === "unauthenticated"
      )
        continue;
      for (const m of i.models) {
        if (!i.disabledModels?.includes(m.id))
          choices.push({
            kind: "subscription",
            label: `${m.name} · ${i.name}`,
            selection: { instanceId: i.id, model: m.id },
          });
      }
    }
    return choices;
  }, [data?.catalog]);
  useEffect(() => {
    if (!selectionChosen.current && models.length) {
      const first = models[0];
      if (first) {
        setSelected(first);
        selectionChosen.current = true;
      }
    }
  }, [models]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) =>
      setForeground(s === "active"),
    );
    return () => sub.remove();
  }, []);
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (picker) {
        setPicker(false);
        return true;
      }
      if (target) {
        setTarget(null);
        return true;
      }
      if (tab !== "Chat") {
        setTab("Chat");
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [picker, target, tab]);
  // A deleted business never silently becomes a different chat scope.
  const missing =
    business !== null &&
    data !== null &&
    !data.businesses.some((b) => b.id === business);
  const signOut = async () => {
    setError(null);
    try {
      await api.request("/api/auth/signout", Ack, { method: "POST", body: {} });
      await vault.clear(credential);
      onInvalid(credential);
    } catch (e) {
      setError(
        `${messageOf(e)} Revoke this phone from your Mac if it cannot reach the server.`,
      );
    }
  };
  const chooseBusiness = (id: string | null) => {
    setBusiness(id);
    setTarget(null);
    setPicker(false);
  };
  const content = () => {
    if (missing)
      return (
        <View style={styles.page}>
          <ErrorNote message="This business is no longer available. Choose another business above." />
        </View>
      );
    switch (tab) {
      case "Chat":
        return target ? (
          <ConversationScreen
            key={target.id}
            api={api}
            target={target}
            models={models}
            selected={selected}
            onModel={(m) => {
              selectionChosen.current = true;
              setSelected(m);
            }}
            onBack={() => setTarget(null)}
            active={foreground}
              drafts={drafts.current}
          />
        ) : (
          <ChatList
            key={business ?? "general"}
            api={api}
            business={business}
            onNew={() =>
              setTarget({ id: Crypto.randomUUID(), business, fresh: true })
            }
            onOpen={(c) =>
              setTarget({ id: c.id, business: c.businessId, fresh: false })
            }
          />
        );
      case "Inbox":
        return (
          <InboxScreen
            api={api}
            business={business}
            active={foreground}
            onOpen={(id, b) => {
              setBusiness(b);
              setTarget({ id, business: b, fresh: false });
              setTab("Chat");
            }}
          />
        );
      case "Tasks":
        return (
          <TaskScreen
            key={business ?? "general"}
            api={api}
            business={business}
            selection={selectionOf(selected)}
          />
        );
      case "Usage":
        return <UsageScreen api={api} />;
      case "Account":
        return (
          <AccountScreen api={api} business={business} onSignOut={signOut} />
        );
    }
  };
  return (
    <View style={styles.grow}>
      <View
        style={{
          paddingHorizontal: 18,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: t.line,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Choose business"
          onPress={() => setPicker(true)}
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          <Txt large>
            {business === null
              ? "OpenRecord"
              : (data?.businesses.find((b) => b.id === business)?.name ??
                "Business unavailable")}
          </Txt>
          <Txt muted>Change business ▾</Txt>
        </Pressable>
      </View>
      <ErrorNote message={error} />
      {state.kind === "loading" ? (
        <ActivityIndicator style={{ margin: 24 }} />
      ) : state.kind === "error" ? (
        <View style={styles.page}>
          <ErrorNote message={state.message} />
          <Button title="Retry connection" onPress={refresh} />
          <Button
            secondary
            title="Account and sign out"
            onPress={() => setTab("Account")}
          />
          {tab === "Account" && (
            <AccountScreen api={api} business={business} onSignOut={signOut} />
          )}
        </View>
      ) : (
        <View style={styles.grow}>
          <ErrorNote message={state.stale} />
          {content()}
        </View>
      )}
      <View
        accessibilityRole="tablist"
        style={{
          flexDirection: "row",
          borderTopWidth: 1,
          borderTopColor: t.line,
          backgroundColor: t.paper,
        }}
      >
        {tabs.map((item) => (
          <Pressable
            key={item}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === item }}
            onPress={() => setTab(item)}
            style={{
              flex: 1,
              minHeight: 58,
              alignItems: "center",
              justifyContent: "center",
              borderTopWidth: 2,
              borderTopColor: tab === item ? t.ink : "transparent",
            }}
          >
            <Txt muted={tab !== item}>{item}</Txt>
          </Pressable>
        ))}
      </View>
      <Modal
        visible={picker}
        animationType="none"
        presentationStyle="pageSheet"
        onRequestClose={() => setPicker(false)}
      >
        <ScrollView
          style={{ backgroundColor: t.canvas }}
          contentContainerStyle={styles.page}
        >
          <Txt large>Choose business</Txt>
          <Button
            secondary
            title="General workspace"
            onPress={() => chooseBusiness(null)}
          />
          {data?.businesses.map((b) => (
            <Button
              key={b.id}
              secondary
              title={b.name}
              onPress={() => chooseBusiness(b.id)}
            />
          ))}
          <Button title="Close" onPress={() => setPicker(false)} />
        </ScrollView>
      </Modal>
    </View>
  );
}

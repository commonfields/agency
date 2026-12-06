import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  ScrollView,
  View,
} from "react-native";
import { Api, Ack } from "./api";
import { Devices, McpConnected, McpConnections, Usage } from "./contracts";
import { Box, Button, ErrorNote, Field, Txt, styles } from "./ui";
import { useResource, messageOf } from "./resource";
export function UsageScreen({ api }: { api: Api }) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/usage?days=30", Usage, { signal }),
    [api],
  );
  const { state, refresh } = useResource(load);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Txt large>Usage and cost</Txt>
      <Txt muted>Last 30 days</Txt>
      {state.kind === "loading" ? (
        <ActivityIndicator />
      ) : state.kind === "error" ? (
        <ErrorNote message={state.message} />
      ) : (
        <>
          <ErrorNote message={state.stale} />
          <Box>
            <Txt large>{state.value.agent.turns.toLocaleString()} turns</Txt>
            <Txt>
              {state.value.agent.totalTokens === null
                ? "Token counts unavailable"
                : `${state.value.agent.totalTokens.toLocaleString()} reported tokens`}
            </Txt>
            <Txt>
              {state.value.agent.estimatedUsd === null
                ? "Model cost is unpriced"
                : `Estimated model cost: $${state.value.agent.estimatedUsd.toFixed(2)}`}
            </Txt>
            <Txt muted>{state.value.agent.unpricedTurns} unpriced turns</Txt>
          </Box>
          <Box>
            <Txt>{state.value.research.calls} research calls</Txt>
            <Txt>
              ${state.value.research.chargedUsd.toFixed(2)} charged from
              research credit
            </Txt>
          </Box>
          {state.value.byModel.map((m, i) => (
            <Box key={`${m.provider}-${m.model}-${i}`}>
              <Txt>{m.model}</Txt>
              <Txt muted>
                {m.provider} · {m.turns} turns ·{" "}
                {m.estimatedUsd === null
                  ? "Unpriced"
                  : `$${m.estimatedUsd.toFixed(2)} estimated`}
              </Txt>
            </Box>
          ))}
          <Txt muted>{state.value.note}</Txt>
        </>
      )}
      <Button secondary title="Refresh usage" onPress={refresh} />
    </ScrollView>
  );
}
export function AccountScreen({
  api,
  business,
  onSignOut,
}: {
  api: Api;
  business: string | null;
  onSignOut: () => Promise<void>;
}) {
  const load = useCallback(
    (signal: AbortSignal) => api.request("/api/devices", Devices, { signal }),
    [api],
  );
  const { state, refresh } = useResource(load);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const revoke = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.request(`/api/devices/${id}`, Ack, { method: "DELETE" });
      if (id === api.credential.deviceId) await onSignOut();
      else refresh();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.page}
    >
      <Txt large>Account</Txt>
      <Box>
        <Txt>OpenRecord server</Txt>
        <Txt muted>{api.credential.server}</Txt>
        <Txt muted>
          Your session stays in this device’s protected storage. Agent work runs
          on your server, including while this phone is closed.
        </Txt>
        <Button
          secondary
          title="Sign out on this phone"
          busy={busy}
          onPress={() => {
            void onSignOut();
          }}
        />
      </Box>
      <ErrorNote message={error} />
      <Txt large>Paired devices</Txt>
      {state.kind === "loading" ? (
        <ActivityIndicator />
      ) : state.kind === "error" ? (
        <ErrorNote message={state.message} />
      ) : (
        state.value.devices.map((d) => (
          <Box key={d.id}>
            <Txt>
              {d.label}
              {d.id === api.credential.deviceId ? " (this phone)" : ""}
            </Txt>
            <Txt muted>{d.active ? "Access enabled" : "Access ended"}</Txt>
            <Button
              secondary
              title="Revoke access"
              disabled={!d.active || busy}
              onPress={() =>
                Alert.alert(
                  "Revoke this device?",
                  d.id === api.credential.deviceId
                    ? "This phone will be signed out. Pair it again to reconnect."
                    : "This device will need a new pairing link to sign in again.",
                  [
                    { text: "Keep", style: "cancel" },
                    {
                      text: "Revoke",
                      style: "destructive",
                      onPress: () => {
                        void revoke(d.id);
                      },
                    },
                  ],
                )
              }
            />
          </Box>
        ))
      )}
      <Button secondary title="Refresh devices" onPress={refresh} />
      <McpSettings key={business ?? "general"} api={api} business={business} />
    </ScrollView>
  );
}
function McpSettings({ api, business }: { api: Api; business: string | null }) {
  const [provider, setProvider] = useState<"linear" | "jira" | null>(null);
  const [email, setEmail] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = useCallback(
    (signal: AbortSignal) =>
      business
        ? api.request(
            `/api/businesses/${business}/mcp-connections`,
            McpConnections,
            { signal },
          )
        : Promise.resolve({ connections: [] }),
    [api, business],
  );
  const { state, refresh } = useResource(load);
  const save = async () => {
    if (!business || !provider) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api.request(
        `/api/businesses/${business}/mcp-connections`,
        McpConnected,
        {
          method: "POST",
          body: {
            preset: provider,
            label: provider === "linear" ? "Linear" : "Jira (Atlassian)",
            url:
              provider === "linear"
                ? "https://mcp.linear.app/mcp/readonly"
                : "https://mcp.atlassian.com/v2/mcp",
            authKind: provider === "linear" ? "BEARER" : "BASIC",
            credential:
              provider === "linear"
                ? secret.trim()
                : `${email.trim()}:${secret.trim()}`,
          },
        },
      );
      setNotice(
        `Connected: ${result.readOnlyTools} read-only tools available out of ${result.tools} checked.${result.catalogTruncated ? " The catalog is partial; some tools were not loaded." : ""}`,
      );
      setSecret("");
      setProvider(null);
      refresh();
    } catch (e) {
      setSecret("");
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async (id: string) => {
    if (!business) return;
    setBusy(true);
    setError(null);
    try {
      await api.request(
        `/api/businesses/${business}/mcp-connections/${id}`,
        Ack,
        { method: "DELETE" },
      );
      refresh();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 12 }}>
      <Txt large>Connections</Txt>
      <Txt muted>
        Linear and Jira MCP connections belong to the business selected above.
        Credentials are encrypted on the server and never appear in the chat.
      </Txt>
      {!business ? (
        <Txt>Select a business to connect its tools.</Txt>
      ) : (
        <>
          <View style={styles.row}>
            <Button
              secondary
              title="Connect Linear"
              onPress={() => {
                setProvider("linear");
                setSecret("");
              }}
            />
            <Button
              secondary
              title="Connect Jira"
              onPress={() => {
                setProvider("jira");
                setSecret("");
              }}
            />
          </View>
          {provider && (
            <Box>
              <Txt>
                {provider === "linear" ? "Linear MCP" : "Jira / Atlassian MCP"}
              </Txt>
              {provider === "jira" && (
                <>
                  <Txt muted>
                    Your administrator must enable API-token authentication for
                    Atlassian’s MCP server. Token scopes and your Atlassian
                    permissions still apply.
                  </Txt>
                  <Field
                    label="Atlassian account email"
                    value={email}
                    onChangeText={setEmail}
                    autoCapitalize="none"
                    keyboardType="email-address"
                    autoCorrect={false}
                  />
                </>
              )}
              <Field
                label={
                  provider === "linear"
                    ? "Restricted Linear API key"
                    : "Atlassian API token"
                }
                value={secret}
                onChangeText={setSecret}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                textContentType="none"
              />
              <Button
                secondary
                title="Get API token"
                onPress={() => {
                  void Linking.openURL(
                    provider === "linear"
                      ? "https://linear.app/settings/account/security"
                      : "https://id.atlassian.com/manage-profile/security/api-tokens",
                  ).catch(() =>
                    setError(
                      "The browser could not open the provider’s token page.",
                    ),
                  );
                }}
              />
              <Button
                title="Check tools and connect"
                busy={busy}
                disabled={
                  !secret.trim() || (provider === "jira" && !email.trim())
                }
                onPress={() => {
                  void save();
                }}
              />
              <Button
                secondary
                title="Cancel"
                disabled={busy}
                onPress={() => {
                  setSecret("");
                  setProvider(null);
                }}
              />
            </Box>
          )}
          <ErrorNote message={error} />
          {notice && <Txt>{notice}</Txt>}
          {state.kind === "ready" &&
            state.value.connections
              .filter((c) => c.active)
              .map((c) => (
                <Box key={c.id}>
                  <Txt>{c.label}</Txt>
                  <Txt muted>{c.url}</Txt>
                  <Button
                    secondary
                    title="Disconnect"
                    disabled={busy}
                    onPress={() => {
                      void disconnect(c.id);
                    }}
                  />
                </Box>
              ))}
        </>
      )}
    </View>
  );
}

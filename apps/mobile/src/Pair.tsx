import { useEffect, useState } from "react";
import { Platform, ScrollView } from "react-native";
import { fetch as nativeFetch } from "expo/fetch";
import { Api, Ack, pairingLink, serverOrigin } from "./api";
import { Invitation, NativeSession, type Credential } from "./contracts";
import { vault } from "./vault";
import { Box, Button, ErrorNote, Field, Txt, styles } from "./ui";
import { messageOf } from "./resource";
export function Pair({
  initialLink,
  onConnected,
}: {
  initialLink: string | null;
  onConnected: (value: Credential) => void;
}) {
  const [link, setLink] = useState(initialLink ?? "");
  const [name, setName] = useState(
    Platform.OS === "ios" ? "My iPhone" : "My Android phone",
  );
  const [verified, setVerified] = useState<{
    server: string;
    token: string;
    accountName: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (initialLink) {
      setLink(initialLink);
      setVerified(null);
    }
  }, [initialLink]);
  const inspect = async () => {
    const pair = pairingLink(link, __DEV__);
    if (!pair) {
      setError(
        "Paste the complete pairing link created in OpenRecord’s Account settings. Use HTTPS for your server.",
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const invitation = await new Api(
        { server: pair.server, token: "" },
        nativeFetch,
      ).request("/api/devices/inspect", Invitation, {
        method: "POST",
        body: { token: pair.token },
      });
      setVerified({ ...pair, accountName: invitation.accountName });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const connect = async () => {
    if (!verified || serverOrigin(verified.server, __DEV__) !== verified.server)
      return;
    setBusy(true);
    setError(null);
    try {
      const result = await new Api(
        { server: verified.server, token: "" },
        nativeFetch,
      ).request("/api/devices/redeem", NativeSession, {
        method: "POST",
        body: { token: verified.token, label: name.trim(), delivery: "native" },
      });
      const credential = {
        server: verified.server,
        token: result.token,
        deviceId: result.deviceId,
      };
      try {
        await vault.save(credential);
      } catch {
        await new Api(credential, nativeFetch)
          .request(`/api/devices/${result.deviceId}`, Ack, { method: "DELETE" })
          .catch(() => undefined);
        throw Error(
          "This phone could not store its session securely. Unlock it, create a new pairing link, and try again.",
        );
      }
      setLink("");
      setVerified(null);
      onConnected(credential);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.page, { paddingTop: 42, gap: 24 }]}
    >
      <Txt large>OpenRecord</Txt>
      <Txt>One business, one agent, and the work you need to review.</Txt>
      <Box>
        <Txt large>Connect your phone</Txt>
        <Txt muted>
          On your signed-in Mac, open Settings → Account → Remote devices and
          create a pairing link. The link lasts five minutes and can be used
          once.
        </Txt>
        <Field
          label="Pairing link"
          value={link}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="none"
          secureTextEntry
          multiline={false}
          onChangeText={(text) => {
            setLink(text);
            setVerified(null);
          }}
          placeholder="https://your-server/pair#token=…"
        />
        <Button
          title="Verify invitation"
          busy={busy}
          disabled={!link.trim()}
          onPress={() => {
            void inspect();
          }}
        />
      </Box>
      {verified && (
        <Box>
          <Txt>Account: {verified.accountName}</Txt>
          <Txt muted>Server: {verified.server}</Txt>
          <Txt muted>
            Continue only if this is your account and server. This device will
            have your account access until you sign out, the session expires, or
            you revoke it.
          </Txt>
          <Field
            label="Device name"
            value={name}
            maxLength={80}
            onChangeText={setName}
          />
          <Button
            title="Connect this device"
            disabled={!name.trim()}
            busy={busy}
            onPress={() => {
              void connect();
            }}
          />
        </Box>
      )}
      <ErrorNote message={error} />
      <Txt muted>
        Your login is stored in this device’s protected credential storage. Your
        server must remain running and reachable.
      </Txt>
    </ScrollView>
  );
}

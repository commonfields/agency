import * as SecureStore from "expo-secure-store";
import {
  Credential,
  parse,
  type Credential as SavedCredential,
} from "./contracts";
import { serverOrigin } from "./api";
const KEY = "openrecord.session.v1";
const options = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
let pending: Promise<void> = Promise.resolve();
function serial<A>(work: () => Promise<A>): Promise<A> {
  const next = pending.then(work);
  pending = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}
export const vault = {
  load: () =>
    serial(async () => {
      const text = await SecureStore.getItemAsync(KEY);
      if (!text) return null;
      try {
        const value = parse(Credential, JSON.parse(text));
        return serverOrigin(value.server, __DEV__) === value.server
          ? value
          : null;
      } catch {
        return null;
      }
    }),
  save: (credential: SavedCredential) =>
    serial(() =>
      SecureStore.setItemAsync(KEY, JSON.stringify(credential), options),
    ),
  clear: (credential: SavedCredential) =>
    serial(async () => {
      const text = await SecureStore.getItemAsync(KEY);
      if (!text) return;
      try {
        const previous = parse(Credential, JSON.parse(text));
        if (
          previous.server === credential.server &&
          previous.token === credential.token
        )
          await SecureStore.deleteItemAsync(KEY);
      } catch {
        await SecureStore.deleteItemAsync(KEY);
      }
    }),
};

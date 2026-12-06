# Build and connect the native phone app

This package builds OpenRecord for iPhone and Android with Expo and React Native. It uses native views and the same authenticated server as the Mac app.

## Build locally

Use Node 24 and pnpm from the repository root:

```sh
pnpm install
pnpm --filter @openrecord/mobile typecheck
pnpm --filter @openrecord/mobile test
pnpm --filter @openrecord/mobile export
```

Export checks both platform JavaScript bundles. It does not produce an installable app or verify native behavior.

For iPhone, install Xcode and its iOS simulator tooling, then run:

```sh
pnpm --filter @openrecord/mobile ios
```

For Android, install Android Studio and its SDK, set `ANDROID_HOME`, start an emulator or connect a device, then run:

```sh
pnpm --filter @openrecord/mobile android
```

The included `eas.json` defines development, preview, and production builds. Distribution requires your signing credentials and developer accounts. No signing secrets belong in this repository.

## Connect your phone

1. Keep the OpenRecord server running at a reachable HTTPS origin. This feature does not create a public tunnel.
2. In the signed-in Mac app, open **Settings → Account → Remote devices**.
3. Create a pairing link. Each link lasts five minutes and works once.
4. Paste the complete link into the native app, or open it in your phone browser and select **Open native iPhone or Android app**.
5. Verify the server and account, then select **Connect this device**.

Pairing grants your account access for the session lifetime. The phone stores its credential in Keychain or Android protected storage. Revoke the device from Account settings to end access. Removing account membership also revokes paired sessions permanently.

## Use the app

Choose a business above the tabs. Chat opens existing conversations, starts new ones, selects available models, changes idle-chat permission mode, stops work, and creates live read-only share links. Tasks creates and manages recurring research. Usage displays recorded usage and estimated or unknown model costs. Account manages devices and business-scoped Linear and Jira MCP connections.

Inbox opens conversations that need review. External approvals remain on the Mac, where the full evidence and exact changes are available. Model subscriptions are also connected on the Mac; their credentials stay on its bridge.

The server runs agent work while the phone is closed. The phone refreshes conversations while active. Native push notifications, phone window capture, and App Store or Play Store distribution are not configured.

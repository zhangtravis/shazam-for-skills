# Renaming this MacBook to `Traviss-MacBook-Pro` and verifying the app can reach `api/`

Scratch notes, not part of the repo. Written 2026-09-06.

## Why

`app/.env` used to hold a literal LAN IP (`192.168.50.124:8787`). That breaks every time the
laptop changes Wi-Fi networks, and it breaks silently: packets to a host that does not exist on
the current network get no reply at all, so iOS's own 60s URLSession timeout fires instead of a
connection refused. On the phone that surfaced as:

```
ERROR  [record] listSkills failed, keeping the stored skill:
  [Error: fetch failed: UnexpectedException: The request timed out. (at ExpoModulesCore/Promise.swift:56)]
```

An mDNS name (`<LocalHostName>.local`) resolves to whatever LAN IP the laptop currently has, so it
survives changing networks. This Mac's name was `Traviss-MacBook-Pro-2` — the `-2` is a Bonjour
collision suffix, added because the other MacBook was already announcing `Traviss-MacBook-Pro`.
The plan is to free that name on the other machine and take it here.

## Steps

### 1. Rename the OTHER MacBook first

This has to happen first. While the other machine still announces `Traviss-MacBook-Pro.local`,
renaming this one collides and macOS pushes it straight back to `-2`.

On the other MacBook, either:

- System Settings → General → Sharing → Local hostname → Edit, set it to `Traviss-MacBook-Pro-2`, or
- ```
  sudo scutil --set LocalHostName Traviss-MacBook-Pro-2
  ```

Taking it off the network entirely also works for the moment of the rename, but the name will
collide again the next time both are on the same Wi-Fi, so it is worth actually renaming it.

### 2. Rename this MacBook

```
sudo scutil --set LocalHostName Traviss-MacBook-Pro
```

Capital **B** in `MacBook` — that is the casing macOS derived from the computer name originally.
Resolution is case-insensitive, but this is what the machine will announce.

### 3. Restart the Expo dev server

Not a hot reload. `app/app.config.js` reads `EXPO_PUBLIC_API_URL` into `extra` at config-eval
time, so a running server keeps serving the old value.

```
# in app/
npx expo start
```

## Verification

Run these in order. Each one rules out a different layer.

### The name actually took

```
scutil --get LocalHostName
```

Expect exactly `Traviss-MacBook-Pro`. If it comes back with `-2` still attached, the other Mac is
still holding the name — go back to step 1.

### The name resolves on this machine

```
ping -c 1 Traviss-MacBook-Pro.local
```

Expect a reply. From the Mac itself this usually resolves to `127.0.0.1` (loopback), which is
fine — it proves the name exists, not that the phone can reach it.

### `api/` is actually running and listening on all interfaces

```
lsof -nP -iTCP:8787 -sTCP:LISTEN
```

Expect a `node` row reading `TCP *:8787 (LISTEN)`. The `*` matters: bound to `127.0.0.1` only, the
phone could never reach it regardless of naming. Start it with `npm run dev --workspace api` if
nothing is listening.

### `api/` answers over the name

```
curl -s -m 5 http://Traviss-MacBook-Pro.local:8787/v1/skills
```

Expect `["basketball-free-throw","golf-iron-swing"]`.

### The phone can reach it — the only test that counts

Everything above passes from the laptop even when the phone is on a different network. Open the
app and watch the terminal running `expo start`:

- **Skills load, no `listSkills failed` error** → done.
- **Same `ExpoModulesCore/Promise.swift` timeout** → the phone cannot resolve or route to the
  name. Two likely reasons:
  - the phone is on a different network (cellular, or a guest SSID), or
  - the network blocks mDNS between clients (client isolation, common on guest and corporate
    Wi-Fi).

  Fall back to the literal IP for that location: `ipconfig getifaddr en0` on the laptop, then set
  `EXPO_PUBLIC_API_URL=http://<that IP>:8787` in `app/.env` and restart `expo start`. Known-good
  values so far are in the comments in that file (`192.168.50.124` main, `192.168.1.58` other).

## What already changed in the repo

- `app/.env` (gitignored) → `http://Traviss-MacBook-Pro.local:8787`, with both known LAN IPs kept
  as commented fallbacks.
- `app/.env.example` → documents both forms, why the mDNS name is preferred, and the restart
  requirement.

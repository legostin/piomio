# Piomio push relay

Apple delivers pushes to iPhones only from the holder of the app's APNs key, so hubs, which run anywhere, ask this
relay to wake a phone. Nothing personal passes through it:

- A hub registers a phone's APNs token once (`POST /v1/register {token, environment}`) and gets back a **handle**: the
  token sealed with the relay's secret (AES-256-GCM). The hub keeps only the handle, the relay keeps nothing.
- To wake the phone the hub sends `POST /v1/push {handle, id?, kind?, badge?, silent?}`. The relay sends Apple an
  alert with a fixed text key ("New message" or "Waiting for your answer", looked up on the phone in its language),
  `mutable-content` and the opaque `id`. The app's notification extension asks its own hub for that id and shows the
  words. Any other field a hub sends is ignored.
- To take notifications down (what they were about was answered elsewhere) the hub sends
  `POST /v1/clear {handle, ids, badge?}`: `ids` is 1 to 20 ids of earlier pushes, each as it was sent
  (`[A-Za-z0-9_-]`, up to 64). The relay sends Apple a background push, `{aps: {"content-available": 1}, clear: ids,
  b?: badge}` with `apns-push-type: background`, `apns-priority: 5` and `apns-expiration: 0` (not stored: a phone that
  misses it sets itself right when the app next opens). No alert, no sound. A relay from before this route answers
  `404`, and the hub then asks again no sooner than an hour later.
- `410 {gone: true}` means Apple says the app is no longer on that phone: the hub drops the handle.
- Nothing about a push is logged; Apple's error reasons are.

Limits: 30 registrations an hour per address, 1200 pushes an hour per address and 300 per phone; a clear counts as a
push.

## Running it

Node ≥ 24 runs `src/main.ts` as is; `npm run build -w @piomio/push-relay` makes `dist/relay.mjs`, one file for older
Node (20 and up).

| Variable | |
|---|---|
| `RELAY_SECRET_FILE` | a file with the secret that seals handles (32+ characters; changing it voids every handle, phones register again at their next launch) |
| `RELAY_APNS_KEY_FILE` | the APNs auth key (`AuthKey_XXXXXXXXXX.p8`) from developer.apple.com → Keys |
| `RELAY_APNS_KEY_ID` | its Key ID |
| `RELAY_APNS_TEAM_ID` | the Apple developer team |
| `RELAY_APNS_TOPIC` | the app's bundle id, `app.piomio.ios` |
| `RELAY_HOST`, `RELAY_PORT` | where it listens, `127.0.0.1:8795` |
| `RELAY_TRUST_PROXY` | `0` when it faces the internet itself (otherwise it takes the client's address from `X-Forwarded-For`) |

`deploy/` has the systemd unit and the nginx site Piomio's own relay runs with, `https://relay.piomio.io` (the hubs'
default `PIOMIO_PUSH_RELAY`), on the server behind legost.in:

```sh
npm run build -w @piomio/push-relay
scp packages/push-relay/dist/relay.mjs root@legost.in:/opt/piomio-push-relay/relay.mjs
ssh root@legost.in systemctl restart piomio-push-relay
```

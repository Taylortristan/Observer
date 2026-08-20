# Observer

Observer is a local network operations dashboard for a MikroTik RouterOS v7 gateway. It is designed to run inside the same network as the router so credentials and management traffic stay local.

All app data is stored by the local Node server in `data/observer-data.json`. The browser does not use `localStorage` for network data. The file includes the account, router connection, preferences, recent telemetry snapshots, and an audit log. It is created with owner-only permissions and is ignored by Git.

## Run it

1. Create a read-only RouterOS user and enable the REST service over HTTPS. Do not expose the REST service to the public internet.
2. Copy `.env.example` to `.env` and fill in the router URL, scoped username, password, and physical router location.
3. Export the values in your shell, then run `npm start`.

The current version reads `/system/resource`, `/interface`, `/ip/hotspot/active`, and optionally `/ip/neighbor` for LLDP/CDP topology discovery. Each successful refresh stores a small telemetry snapshot locally. If the router is not configured or cannot be reached, the UI shows an explicit setup/offline state and never substitutes sample network data.

For neighbor data, enable the RouterOS discovery protocol on the interfaces that connect to your switches or access points. In WebFig, check `IP → Neighbors → Discovery Settings` and enable `lldp` (and `cdp` only where required). The Observer RouterOS account needs read access to `/ip/neighbor`. Neighbor discovery is local-link data; it will not reveal devices across routed networks.

## Email alerts

Observer sends alerts to the Observer account email when SMTP is configured. Add `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and optionally `SMTP_FROM` to `.env`. Alerts are sent when the alert state changes and once when the network recovers; repeated 30-second refreshes are deduplicated. SMTP secrets stay in the server environment and are not returned to the browser.

Example:

```sh
export MIKROTIK_URL=https://192.168.88.1
export MIKROTIK_USER=observer-readonly
export MIKROTIK_PASSWORD='use-your-local-secret'
export ROUTER_LOCATION='Main site / network closet'
npm start
```

Open `http://localhost:4173`. Before adding client-management actions, confirm the router model, RouterOS version, hotspot setup, and the exact controls you want exposed. Those actions will require separate scoped permissions and audit logging.
# Observer
network management app

# Live demo · browser sandbox

After installing workspace dependencies run `node apps/landing/build.mjs` at the repository root. Open `apps/landing/dist/demo/index.html` or use **Live demo** on the [English or German landing page](../../landing/README.md).

1. Create a fictional product, for example PINE-042.
2. Receive 12 units into A-01-01. Move 5 to A-02-01.
3. Reserve 3 at A-02-01 under Orders. The bin now has 2 available.
4. Simulate shipment and check Activity. Reset the demo to restore the original 123 units.

To try cleanup, create another product and skip receiving stock. In **Catalog**, rename or archive the empty product. Open **Archive** to restore it or permanently delete it by typing its exact SKU. The simulated Operator role has no product management actions. The role switch is a demonstration within this browser tab. It gives no server permissions.

Hazel is a fictional admin. There is no account, password or privileged session. This is a limited simulation using whole units, two bins, and the same sample products and opening balances as setup. It makes no changes to any warehouse. AI, external services, email, workflows, file transfers, account management and security changes are unavailable.

Try entering **Forest** in **New product**. Keep typing freely or choose **Forest Moss Planter** with the arrow keys and Enter. A warning identifies the existing SKU. As the demo admin, turn off **Allow duplicate product names** in **Catalog**. Now creating or renaming an item to an existing name is blocked, even for archived names. Existing duplicates remain editable. This setting only affects the current tab.

Each tab replays up to 500 validated local operations from its own session storage. Reloading retains the demo. Browser duplication can copy the initial state into a new tab, after which changes are independent. If storage is unavailable, the demo uses memory. Reset only clears the sandbox key. Use fictional information and reset on shared devices as browsers may restore closed sessions.

The static build has no production API client or service worker. Content Security Policy blocks requests via fetch, workers, embedded frames and form submissions. Serve the static site separately from the production application.

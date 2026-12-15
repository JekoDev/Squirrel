# One HTTPS proxy in front of Squirrel

The default listener uses the socket address for authentication limits. It ignores forwarded client addresses. Configure proxy mode only when one operator-controlled HTTPS endpoint connects directly to the API. This mode has no proxy chains, trusted network ranges or automatic discovery.

## Deployment

1. Complete first-admin setup locally before exposing the service. Proxy mode blocks the bootstrap route. Remove the bootstrap token after setup.
2. Keep the API private. Restrict its listener and network so only the intended proxy can reach it. Use a protected upstream link. Keep the existing loopback publishing restriction in Compose.
3. Configure the proxy to accept the public HTTPS hostname, preserve its public Host including any nondefault port, and **replace** incoming `X-Forwarded-For` with the single IP of its client socket. Remove other incoming forwarding metadata. Preserve browser Origin, cookies and CSRF headers. Apply the site's TLS and HSTS policy at the proxy.
4. Configure every API instance consistently and restart it. For the PostgreSQL Compose profile, place these variables in the same private environment file used to start the project. This example uses documentation-only values.

```dotenv
SQUIRREL_ALLOWED_HOSTS=localhost,127.0.0.1,warehouse.example.test
SQUIRREL_ALLOWED_ORIGINS=https://warehouse.example.test
SQUIRREL_TRUSTED_PROXY_IPS=192.0.2.10
```

Use the proxy's exact IP **as seen by the API socket**. A comma-separated list can name multiple independent peers, each one hop away. Never trust a shared NAT address or loopback if other callers can reach the same port with that source address. If container networking collapses addresses, isolate the proxy connection before enabling this mode. A forwarded address is meaningful only within this trust boundary. See [MDN's discussion of forwarded client addresses](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-For#security_and_privacy_concerns).

## Expected behavior

- Each forwarded request requires an allowed peer, exactly one unscoped IPv4 or IPv6 address and a Host matching an explicitly configured HTTPS origin. When present, browser Origin must equal that public origin. Forwarded host and protocol do not affect these checks. HTTPS origins force Secure cookies.
- Missing, malformed and multi-address client headers are rejected. The exception for internal probes is a direct loopback GET to `/api/v1/health` with an allowed loopback Host and no client address header.
- Login, authenticator setup, password changes and recovery use the normalized address. IPv4-mapped IPv6 addresses share an address counter with the corresponding IPv4 address. The separate per-account limit applies across addresses.
- Each API process also allows 60 login requests per address per fixed minute, including successful and malformed attempts. It checks this before reading the login body or looking up the workspace. A shared connection shares this allowance. HTTP 429 includes a Retry-After header for this limit. At 4,096 active address windows, new addresses must wait for capacity. The database still enforces the separate failed-attempt limits across processes.

## Verification

Run `node --import tsx --test tests/proxy.test.mjs` with OpenSSL on PATH. The test creates a short-lived certificate in a temporary directory, trusts it only in the test client and runs the API and Node HTTPS proxy on ephemeral local ports. The certificate is never added to the operating system trust store.

Before release, verify the real listener restrictions, proxy source identity, public hostname and port, certificate chain, redirects, HSTS, request size and timeout settings. Exercise login, logout and normal work from distinct test clients. Confirm that shared addresses behave as intended. Record the deployment configuration and results without secrets. The local fixture cannot validate the installation's network topology.

"""Synchronous Squirrel v1 client. Use a separate instance per signed-in user."""

import json
import re
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from http.cookies import CookieError, SimpleCookie
from typing import Any
from urllib.parse import urlencode, urlsplit

__all__ = ["Client", "OfflineScope", "SquirrelError"]


@dataclass(frozen=True)
class OfflineScope:
    """Keep this identity with the original operation, including across retries."""

    origin: str
    tenant_id: str
    user_id: str
    generation: int

    def __post_init__(self):
        if not all(isinstance(value, str) and value for value in (self.origin, self.tenant_id, self.user_id)):
            raise ValueError("Incomplete offline identity")
        if type(self.generation) is not int or not 0 <= self.generation <= 2147483647:
            raise ValueError("Invalid workspace generation")


class SquirrelError(Exception):
    """Stable error code, HTTP status (None for local errors) and safe summary."""

    def __init__(self, code: str, message: str, status: int | None = None):
        self.code = code
        self.status = status
        super().__init__(f"{code}: {message}")


class Client:
    def __init__(self, origin: str, *, timeout: float = 15):
        url = urlsplit(origin)
        if (url.scheme not in ("https", "http") or not url.hostname
                or url.username is not None or url.path not in ("", "/")
                or url.query or url.fragment or "\\" in origin
                or any(c.isspace() or ord(c) < 32 for c in origin)):
            raise ValueError("Provide the server origin without credentials or a path")
        if url.scheme == "http" and url.hostname not in ("127.0.0.1", "localhost", "::1"):
            raise ValueError("Use HTTPS outside loopback")
        if not 0 < timeout <= 300 or url.port == 0:
            raise ValueError("Invalid timeout or port")
        self._host = url.hostname
        self._port = url.port
        self._tls = url.scheme == "https"
        self._timeout = timeout
        self._cookie = self._csrf = ""

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        try:
            self.logout()
        except SquirrelError:
            if exc_type is None:
                raise
            # Preserve the exception that interrupted the script.
            if hasattr(exc, "add_note"):
                exc.add_note("Could not verify Squirrel logout.")

    def _call(self, method: str, path: str, payload=None, *, key=None, login=False, scope=None):
        headers = {"Accept": "application/json", "User-Agent": "LeafyPaw-Squirrel-Python/1"}
        if not login:
            if not self._cookie:
                raise SquirrelError("NO_SESSION", "Sign in first")
            headers["Cookie"] = self._cookie
            if method != "GET":
                headers["X-CSRF-Token"] = self._csrf
        if key is not None:
            if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9._:-]{8,128}", key):
                raise ValueError("Invalid idempotency key")
            headers["Idempotency-Key"] = key
        body = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(payload, allow_nan=False).encode("utf-8")
        if scope is not None:
            if not isinstance(scope, OfflineScope) or method != "POST":
                raise ValueError("Use an OfflineScope for a POST operation")
            current = self.offline_scope()
            if (scope.origin, scope.tenant_id, scope.user_id) != (current.origin, current.tenant_id, current.user_id):
                raise SquirrelError("OFFLINE_IDENTITY_CHANGED", "Sign in to the original server, workspace and account")
            if scope.generation != current.generation:
                raise SquirrelError("OFFLINE_GENERATION_CHANGED", "Reconcile obsolete work before recording a new action")
            headers["X-Squirrel-Generation"] = str(scope.generation)

        connection = (HTTPSConnection if self._tls else HTTPConnection)(
            self._host, self._port, timeout=self._timeout)
        try:
            connection.request(method, "/api/v1/" + path, body=body, headers=headers)
            response = connection.getresponse()
            status = response.status
            if status == 401:
                self._cookie = self._csrf = ""
            if 300 <= status < 400:
                raise SquirrelError("REDIRECT", "Use the final API origin", status)
            raw = response.read(16 * 1024 * 1024 + 1)
            if len(raw) > 16 * 1024 * 1024:
                raise SquirrelError("RESPONSE_TOO_LARGE", "Response exceeds 16 MiB", status)
            cookies = response.headers.get_all("Set-Cookie", [])
        except (HTTPException, OSError):
            raise SquirrelError("TRANSPORT", "Request failed. Verify the outcome before retrying") from None
        finally:
            connection.close()
        try:
            data = json.loads(raw) if status != 204 else None
        except (ValueError, UnicodeError):
            raise SquirrelError("INVALID_RESPONSE", "Expected JSON from Squirrel", status) from None
        if status >= 400:
            error = data.get("error") if isinstance(data, dict) else None
            code = error.get("code") if isinstance(error, dict) else None
            if not isinstance(code, str) or not re.fullmatch(r"[A-Z0-9_]{1,96}", code):
                code = "HTTP_ERROR"
            raise SquirrelError(code, f"Squirrel returned HTTP {status}", status)
        if login:
            if status == 202:
                raise SquirrelError("ENROLLMENT_REQUIRED", "Complete authenticator setup in the web app", status)
            token = data.get("csrfToken") if isinstance(data, dict) else None
            jar = SimpleCookie()
            try:
                for header in cookies:
                    jar.load(header)
            except CookieError:
                raise SquirrelError("INVALID_SESSION", "Invalid session cookie", status) from None
            cookie = jar.get("squirrel_session")
            if (not cookie or (cookie["secure"] and not self._tls)
                    or not re.fullmatch(r"[a-zA-Z0-9_-]+", cookie.value)
                    or not isinstance(token, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", token)
                    or not isinstance(data.get("user"), dict)):
                raise SquirrelError("INVALID_SESSION", "No usable session. Check HTTPS settings", status)
            self._cookie = "squirrel_session=" + cookie.value
            self._csrf = token
            return data["user"]
        if path == "auth/me" and isinstance(data, dict):
            data.pop("csrfToken", None)
        return data

    def login(self, username: str, password: str, *, tenant_id: str | None = None,
              otp: str | None = None) -> dict:
        if self._cookie:
            raise SquirrelError("ALREADY_SIGNED_IN", "Log out before switching users")
        payload = {"username": username, "password": password}
        if tenant_id is not None:
            payload["tenantId"] = tenant_id
        if otp is not None:
            payload["otp"] = otp
        return self._call("POST", "auth/login", payload, login=True)

    def logout(self) -> None:
        if self._cookie:
            try:
                self._call("POST", "auth/logout")
            finally:
                self._cookie = self._csrf = ""

    def me(self) -> dict:
        return self._call("GET", "auth/me")

    def offline_scope(self) -> OfflineScope:
        """Capture the signed-in workspace before recording work for later submission."""
        session = self.me()
        host = f"[{self._host}]" if ":" in self._host else self._host
        scheme = "https" if self._tls else "http"
        port = self._port or (443 if self._tls else 80)
        try:
            user = session["user"]
            return OfflineScope(f"{scheme}://{host}:{port}", session["tenantId"], user["id"], user.get("generation", 0))
        except (KeyError, TypeError, ValueError, AttributeError):
            raise SquirrelError("INVALID_SESSION", "Missing or invalid offline identity") from None

    def request(self, method: str, path: str, *, body: dict | None = None,
                params: dict | None = None, idempotency_key: str | None = None,
                scope: OfflineScope | None = None) -> Any:
        """Call a JSON endpoint relative to /api/v1. Never follows redirects or retries."""
        if method not in ("GET", "POST", "PUT", "PATCH", "DELETE"):
            raise ValueError("Unsupported HTTP method")
        if not re.fullmatch(r"[a-zA-Z0-9_~-]+(?:/[a-zA-Z0-9_.~-]+)*", path) or any(
                segment in (".", "..") for segment in path.split("/")):
            raise ValueError("Use a relative endpoint and pass query parameters separately")
        if path.split("/")[0].lower() == "auth":
            raise ValueError("Use login(), me() or logout() for session management")
        if method == "GET" and body is not None:
            raise ValueError("GET does not accept a body")
        if params:
            path += "?" + urlencode(params, doseq=True)
        return self._call(method, path, body, key=idempotency_key, scope=scope)

    def count(self, count: dict, *, idempotency_key: str, scope: OfflineScope) -> dict:
        """Submit a physical count in its original workspace and balance version."""
        if not idempotency_key or not isinstance(scope, OfflineScope):
            raise ValueError("A count needs an idempotency key and its original offline scope")
        return self.request("POST", "counts", body=count, idempotency_key=idempotency_key, scope=scope)

    def products(self) -> list[dict]:
        return self.request("GET", "products")

    def agent_tools(self) -> list[dict]:
        """Return the versioned schemas available to the current session."""
        catalog = self.request("GET", "agent/tools")
        if catalog.get("version") != 1:
            raise SquirrelError("AGENT_VERSION", "Unsupported tool catalog version")
        return catalog["tools"]

    def invoke_tool(self, name: str, arguments: dict, *, locale: str = "en") -> dict:
        """Read or propose. A draft requires a separate review in Squirrel."""
        return self.request("POST", "agent/invoke", body={
            "version": 1, "tool": name, "arguments": arguments, "locale": locale,
        })

    def agent_reviews(self) -> list[dict]:
        """List recent decisions and pending drafts for this account."""
        return self.request("GET", "agent/reviews")

    def inventory(self) -> list[dict]:
        return self.request("GET", "inventory")

    def orders(self) -> list[dict]:
        return self.request("GET", "orders")

    def receive(self, receipt: dict, *, idempotency_key: str) -> dict:
        """Post a receipt. Reuse the same key and payload for a retry of this receipt."""
        if not idempotency_key:
            raise ValueError("A receipt needs an idempotency key")
        return self.request("POST", "receipts", body=receipt, idempotency_key=idempotency_key)

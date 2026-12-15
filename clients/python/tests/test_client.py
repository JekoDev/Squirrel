from contextlib import redirect_stdout
from dataclasses import asdict, replace
from io import StringIO
import json
import os
import sys
import unittest
from unittest.mock import patch
from uuid import uuid4

from squirrel_wms import Client, OfflineScope, SquirrelError
from squirrel_wms.__main__ import main


class ClientTests(unittest.TestCase):
    @patch("squirrel_wms.HTTPSConnection")
    def test_scoped_submission(self, connection):
        client = Client("https://example.test")
        client._cookie = "squirrel_session=fixture"
        client._csrf = "fixture"
        response = connection.return_value.getresponse.return_value
        response.headers.get_all.return_value = []
        response.status = 200
        response.read.return_value = b'{"user":{"id":"a"},"tenantId":"main"}'
        scope = client.offline_scope()
        self.assertEqual(scope, OfflineScope("https://example.test:443", "main", "a", 0))
        for invalid in (False, -1, 2147483648, 1.0, "0", None):
            with self.assertRaises(ValueError):
                replace(scope, generation=invalid)
        for changed in (replace(scope, origin="https://elsewhere.test:443"),
                        replace(scope, tenant_id="other"), replace(scope, user_id="b")):
            with self.assertRaises(SquirrelError) as failure:
                client.count({}, scope=changed, idempotency_key=str(uuid4()))
            self.assertEqual(failure.exception.code, "OFFLINE_IDENTITY_CHANGED")
        self.assertTrue(all(call.args[0] == "GET" for call in connection.return_value.request.call_args_list))
        for path in ("counts", "orders/item/pick", "purchase-orders/id/lines/line/receive",
                     "putaway-tasks/item/complete", "bridge/connector-runs/dead-letters/id/replay"):
            client.request("POST", path, body={}, scope=scope)
            sent = connection.return_value.request.call_args
            self.assertEqual(sent.kwargs["headers"]["X-Squirrel-Generation"], "0")
            self.assertEqual(sent.args, ("POST", "/api/v1/" + path))

    def test_origin_and_paths(self):
        for origin in ("http://example.test", "https://user:pass@example.test",
                       "https://example.test/api", "https://example.test?x=1",
                       "http://127.0.0.1@other.test", "file:///tmp/test"):
            with self.assertRaises(ValueError):
                Client(origin)
        client = Client("https://example.test")
        for path in ("//other.test", "https://other.test", "products/../users",
                     "auth/login", "auth/me", "products?mine=1", "orders/%2F"):
            with self.assertRaises(ValueError):
                client.request("GET", path)

    @patch("squirrel_wms.HTTPSConnection")
    def test_write_boundaries(self, connection):
        client = Client("https://example.test")
        client._cookie = "squirrel_session=fixture"
        client._csrf = "fixture"
        for key in ("", "short", "x" * 129, "invalid header", "invalid\nheader"):
            with self.assertRaises(ValueError):
                client.receive({}, idempotency_key=key)
        connection.assert_not_called()
        connection.return_value.request.side_effect = TimeoutError()
        with self.assertRaises(SquirrelError) as failure:
            client.receive({}, idempotency_key=str(uuid4()))
        self.assertEqual(failure.exception.code, "TRANSPORT")
        self.assertEqual(connection.return_value.request.call_count, 1)
        with self.assertRaises(SquirrelError):
            client.logout()
        self.assertFalse(client._cookie)
        self.assertFalse(client._csrf)

    @patch("squirrel_wms.HTTPSConnection")
    def test_session_boundaries(self, connection):
        response = connection.return_value.getresponse.return_value
        response.headers.get_all.return_value = []
        client = Client("https://example.test")
        for status, body, code in (
            (302, b"", "REDIRECT"),
            (202, b'{"enrollment":true}', "ENROLLMENT_REQUIRED"),
            (200, b'{}', "INVALID_SESSION"),
            (503, b"not-json", "INVALID_RESPONSE"),
        ):
            response.status = status
            response.read.return_value = body
            with self.assertRaises(SquirrelError) as failure:
                client.login("tester", "fixture")
            self.assertEqual(failure.exception.code, code)
            with self.assertRaises(SquirrelError) as missing:
                client.inventory()
            self.assertEqual(missing.exception.code, "NO_SESSION")
        self.assertEqual(connection.return_value.request.call_count, 4)

    @unittest.skipUnless(os.getenv("SQUIRREL_PYTHON_FIXTURE"), "Start via tests/python-client.test.mjs")
    def test_live_session(self):
        origin = os.environ["SQUIRREL_PYTHON_FIXTURE"]
        fixture = json.loads(sys.stdin.readline())
        if "recovered" in fixture:
            with Client(origin) as client:
                client.login(**fixture["recovered"])
                scope = client.offline_scope()
                self.assertEqual(scope.generation, fixture["generation"])
                row = next(item for item in client.inventory()
                           if item["locationCode"] == "A-02-01" and item["sku"] == "MOSS-001")
                lot, = row["lots"]
                payload = {"locationId": row["locationId"], "locationScanCode": row["locationCode"],
                           "sku": row["sku"], "lotId": lot["id"], "expectedBalanceVersion": lot["version"],
                           "countedQuantity": "10", "reason": "Recovery test"}
                key = str(uuid4())
                with self.assertRaises(SquirrelError) as stale:
                    client.count(payload, scope=replace(scope, generation=0), idempotency_key=key)
                self.assertEqual(stale.exception.code, "OFFLINE_GENERATION_CHANGED")
                self.assertIsNone(stale.exception.status)
                with self.assertRaises(SquirrelError) as omitted:
                    client.request("POST", "counts", body=payload, idempotency_key=key)
                self.assertEqual(omitted.exception.status, 409)
                self.assertEqual(omitted.exception.code, "OFFLINE_GENERATION_CHANGED")
                saved = OfflineScope(**json.loads(json.dumps(asdict(scope))))
                first = client.count(payload, scope=saved, idempotency_key=key)
                again = client.count(payload, scope=saved, idempotency_key=key)
                self.assertEqual(first, again)
            return
        if "otp" in fixture:
            args = ["squirrel_wms", "--origin", origin, "--user", "pyadmin", "--sku", "MOSS-001"]
            output = StringIO()
            with patch.object(sys, "argv", args), redirect_stdout(output), patch(
                "squirrel_wms.__main__.getpass", side_effect=[fixture["password"], fixture["otp"]]
            ) as prompt:
                self.assertEqual(main(), 0)
                self.assertEqual(prompt.call_count, 2)
            rows = [json.loads(line) for line in output.getvalue().splitlines()]
            self.assertTrue(rows)
            self.assertEqual({row["sku"] for row in rows}, {"MOSS-001"})
            self.assertTrue(any(row["locationCode"] == "RCV-01" and row["onHand"] == "2" for row in rows))
            return
        if "parent" in fixture:
            with Client(origin) as parent, Client(origin) as child:
                parent.login(**fixture["parent"], tenant_id="api-process")
                child.login(**fixture["child"], tenant_id="api-child")
                self.assertEqual(parent.me()["tenantId"], "api-process")
                self.assertEqual(child.me()["tenantId"], "api-child")
                self.assertTrue(any(row["sku"] == "TEST-SKU" for row in parent.inventory()))
                self.assertEqual(child.inventory(), [])
                self.assertEqual(child.products(), [])
                self.assertEqual(child.invoke_tool("inventory.search", {"query": "TEST-SKU"})["result"], [])
            return
        password = fixture["password"]
        receipt = {"sku": "MOSS-001", "locationId": "loc-receiving", "quantity": "2",
                   "lotCode": "PY-DEMO", "expiryDate": "2099-01-01"}
        key = str(uuid4())
        with Client(origin) as client:
            with self.assertRaises(SquirrelError) as denied:
                client.login("pyadmin", "incorrect-test-password")
            self.assertEqual(denied.exception.status, 401)
            self.assertEqual(denied.exception.code, "AUTH_FAILED")
            user = client.login("pyadmin", password, tenant_id="demo-leafypaw")
            self.assertEqual(user["role"], "admin")
            self.assertNotIn("csrfToken", user)
            self.assertEqual(client.me()["tenantId"], "demo-leafypaw")
            self.assertNotIn("csrfToken", client.me())
            self.assertTrue(any(p["sku"] == "MOSS-001" for p in client.products()))
            self.assertIn("product.propose_create", [tool["name"] for tool in client.agent_tools()])
            self.assertEqual(client.invoke_tool("inventory.search", {"query": "0"})["status"], "clarification_needed")
            draft = client.invoke_tool("product.propose_update", {"sku": "MOSS-001", "name": "New title"})
            self.assertEqual(draft["status"], "awaiting_confirmation")
            self.assertEqual(client.agent_reviews()[0]["requestId"], draft["requestId"])
            self.assertIsInstance(client.orders(), list)
            client.request("POST", "users", body={"username": "pyviewer", "displayName": "Viewer",
                                                   "role": "viewer", "password": password})
            with self.assertRaises(SquirrelError) as missing_scan:
                client.receive(receipt, idempotency_key=str(uuid4()))
            self.assertEqual(missing_scan.exception.code, "LOCATION_SCAN_REQUIRED")
            receipt["locationScanCode"] = "RCV-01"
            first = client.receive(receipt, idempotency_key=key)
            again = client.receive(receipt, idempotency_key=key)
            self.assertEqual(first["qualityInspectionId"], again["qualityInspectionId"])
            with self.assertRaises(SquirrelError) as reused:
                client.receive(dict(receipt, quantity="3"), idempotency_key=key)
            self.assertEqual(reused.exception.code, "IDEMPOTENCY_KEY_REUSED")
            row = next(item for item in client.inventory()
                       if item["locationCode"] == "RCV-01" and item["sku"] == "MOSS-001")
            self.assertEqual(row["onHand"], "2")
            old_cookie = client._cookie
        with self.assertRaises(SquirrelError) as logged_out:
            client.me()
        self.assertEqual(logged_out.exception.code, "NO_SESSION")
        client._cookie = old_cookie
        with self.assertRaises(SquirrelError) as revoked:
            client.me()
        self.assertEqual(revoked.exception.status, 401)
        self.assertFalse(client._cookie)
        with Client(origin) as viewer:
            viewer.login("pyviewer", password)
            self.assertIsInstance(viewer.inventory(), list)
            with self.assertRaises(SquirrelError) as forbidden:
                viewer.receive(receipt, idempotency_key=str(uuid4()))
            self.assertEqual(forbidden.exception.status, 403)

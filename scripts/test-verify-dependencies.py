"""Offline regression checks for the release archive verifier."""
import base64
import hashlib
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

verify = runpy.run_path(str(Path(__file__).with_name("verify-dependencies.py")))
npm, crates = verify["npm"], verify["crates"]
archive, advisories = verify["archive"], verify["advisories"]
digest = base64.b64encode(hashlib.sha512(b"approved").digest()).decode()
lock = f"""
packages:
  '@example/pkg@1.2.3':
    resolution: {{integrity: sha512-{digest}}}

snapshots:
"""


class ReleaseDependencies(unittest.TestCase):
    def test_pins(self):
        item, = npm(lock)
        self.assertEqual(item.url, "https://registry.npmjs.org/@example/pkg/-/pkg-1.2.3.tgz")
        for bad in (lock.replace(digest, "abcd"), lock.replace("sha512-", "sha1-"),
                    lock.replace("integrity:", "tarball: local, integrity:"),
                    lock.replace("  '@example", "    '@example")):
            with self.assertRaises(ValueError):
                list(npm(bad))
        with self.assertRaises(ValueError):
            list(crates('[[package]]\nname="sample"\nversion="1.0.0"\nsource="file:local"'))

    def test_only_verified_bytes_are_staged(self):
        item, = npm(lock)
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            with patch.dict(archive.__globals__, fetch=lambda *_: b"altered"):
                with self.assertRaisesRegex(ValueError, "Digest mismatch"):
                    archive(item, directory)
                self.assertFalse(list(directory.iterdir()))
            with patch.dict(archive.__globals__, fetch=lambda *_: b"approved"):
                self.assertEqual(archive(item, directory), 8)
                with self.assertRaises(FileExistsError):
                    archive(item, directory)

    def test_incomplete_or_flagged_results_never_pass(self):
        for bad in (b'{"results":[]}', b'{"results":[{"next_page_token":"next"}]}'):
            with patch.dict(advisories.__globals__, fetch=lambda *_: bad):
                with self.assertRaises(ValueError):
                    advisories(list(npm(lock)))
        with patch.dict(advisories.__globals__, fetch=lambda *_: b'{"results":[{"vulns":[{"id":"test"}]}]}'):
            self.assertEqual(advisories(list(npm(lock))), 1)


if __name__ == "__main__":
    unittest.main()

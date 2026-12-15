"""Check public lock records against OSV and optionally stage verified archives for offline scanning."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import re
import time
import tomllib
from urllib.error import URLError
from urllib.request import build_opener, HTTPRedirectHandler, Request

ROOT = Path(__file__).resolve().parents[1]
VERSION = r"[0-9][0-9A-Za-z.+-]*"


@dataclass(frozen=True)
class Package:
    ecosystem: str
    name: str
    version: str
    url: str
    digest: bytes


def npm(text):
    if text.count("\npackages:\n") != 1 or text.count("\nsnapshots:\n") != 1:
        raise ValueError("Unexpected pnpm lockfile sections")
    body = text.split("\npackages:\n")[1].split("\nsnapshots:\n")[0]
    entries = re.split(r"(?m)^  (?=\S)", body)
    if len(entries)-1 != text.count("resolution:"):
        raise ValueError("Unaccounted pnpm resolution")
    for entry in entries:
        if not entry.strip():
            continue
        match = re.match(r"'?((?:@[a-z0-9._-]+/)?[a-z0-9._-]+)@(" + VERSION +
                         r")'?:\n    resolution: \{integrity: sha512-([A-Za-z0-9+/=]+)\}\n", entry)
        if not match or entry.count("resolution:") != 1 or "tarball:" in entry:
            raise ValueError("Unsupported npm resolution: " + entry.splitlines()[0])
        name, version, checksum = match.groups()
        digest = base64.b64decode(checksum, validate=True)
        if len(digest) != 64:
            raise ValueError("Invalid npm digest")
        url = f"https://registry.npmjs.org/{name}/-/{name.split('/')[-1]}-{version}.tgz"
        yield Package("npm", name, version, url, digest)


def crates(text):
    for p in tomllib.loads(text)["package"]:
        if p["name"] == "squirrel-desktop" and "source" not in p:
            continue
        name, version = p["name"], p["version"]
        if (p.get("source") != "registry+https://github.com/rust-lang/crates.io-index"
                or not re.fullmatch(r"[a-zA-Z0-9_-]+", name) or not re.fullmatch(VERSION, version)
                or not re.fullmatch(r"[a-f0-9]{64}", p.get("checksum", ""))):
            raise ValueError("Unsupported Cargo resolution: " + name)
        url = f"https://static.crates.io/crates/{name}/{name}-{version}.crate"
        yield Package("crates.io", name, version, url, bytes.fromhex(p["checksum"]))


def webkit(source):
    path = re.search(r'webkit = "(androidx/webkit/webkit/([0-9.]+)/webkit-\2\.aar)"', source)
    pin = re.search(r'sha256\(aar.read_bytes\(\)\).hexdigest\(\) != "([a-f0-9]{64})"', source)
    if not path or not pin:
        raise ValueError("Review Android WebKit pin")
    return Package("Maven", "androidx.webkit:webkit", path[2],
                   "https://dl.google.com/dl/android/maven2/" + path[1], bytes.fromhex(pin[1]))


def inventory():
    packages = []
    for path, parse in [("pnpm-lock.yaml", npm), ("apps/desktop/Cargo.lock", crates)]:
        raw = (ROOT / path).read_bytes()
        rows = list(parse(raw.decode().replace("\r\n", "\n")))
        if not rows or len(set((p.name, p.version) for p in rows)) != len(rows):
            raise ValueError("Missing or repeated records in " + path)
        print(path, hashlib.sha256(raw).hexdigest(), len(rows), flush=True)
        packages.extend(rows)
    packages.append(webkit((ROOT / "apps/android/build.py").read_text(encoding="utf-8")))
    return packages


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(request, limit):
    for attempt in range(3):
        try:
            with build_opener(NoRedirect).open(request, timeout=45) as response:
                data = response.read(limit + 1)
                if response.status != 200 or len(data) > limit:
                    raise ValueError("Unexpected response for " + request.full_url)
                return data
        except (URLError, TimeoutError, ConnectionError):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def advisories(packages):
    found = 0
    for start in range(0, len(packages), 50):
        batch = packages[start:start+50]
        queries = [{"package": {"ecosystem": p.ecosystem, "name": p.name}, "version": p.version}
                   for p in batch]
        request = Request("https://api.osv.dev/v1/querybatch", json.dumps({"queries": queries}).encode(),
                          {"Content-Type": "application/json"})
        results = json.loads(fetch(request, 4_000_000))["results"]
        for p, result in zip(batch, results, strict=True):
            if set(result) - {"vulns"}:
                raise ValueError("Incomplete OSV result for " + p.name)
            for alert in result.get("vulns", []):
                print(p.ecosystem, p.name, p.version, alert["id"], flush=True)
                found += 1
    print("OSV records checked:", len(packages), "advisory matches:", found, flush=True)
    return found


def archive(p, directory):
    raw = fetch(Request(p.url), 64 * 1024 * 1024)
    algorithm = "sha512" if p.ecosystem == "npm" else "sha256"
    if hashlib.new(algorithm, raw).digest() != p.digest:
        raise ValueError("Digest mismatch for " + p.url)
    extension = ".aar" if p.ecosystem == "Maven" else ".tgz"
    with (directory / (p.digest.hex() + extension)).open("xb") as out:
        out.write(raw)
    return len(raw)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archives", type=Path, help="Create a new directory for the verified archives")
    parser.add_argument("--osv", action="store_true", help="Send public names and versions to OSV")
    args = parser.parse_args()
    packages = inventory()
    print("Total packages:", len(packages), flush=True)
    if args.archives:
        args.archives.mkdir(mode=0o700)
        with ThreadPoolExecutor(max_workers=5) as pool:
            size = sum(pool.map(lambda p: archive(p, args.archives), packages))
        print("Verified archives:", len(packages), "bytes:", size, flush=True)
    if args.osv and advisories(packages):
        raise SystemExit("Review the matching OSV records before release")


if __name__ == "__main__":
    main()

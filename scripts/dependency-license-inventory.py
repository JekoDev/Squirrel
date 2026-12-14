#!/usr/bin/env python3
"""Generate a provisional dependency/license inventory from pnpm's lockfile and local metadata."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import re
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
LOCK = ROOT / "pnpm-lock.yaml"
OUTPUT = ROOT / "docs" / "dependency-license-inventory.md"


def lock_records():
    text = LOCK.read_text(encoding="utf-8")
    lines = text.splitlines()
    in_packages = False
    records = []
    for line in lines:
        if line == "packages:":
            in_packages = True
            continue
        if in_packages and line and not line.startswith(" "):
            break
        if not in_packages or not line.startswith("  ") or line.startswith("    "):
            continue
        match = re.match(r"^  (.+?):(?:\s|$)", line)
        if not match:
            continue
        key = match.group(1).strip("'")
        base = key.split("(", 1)[0]
        split_at = base.rfind("@")
        if split_at <= 0:
            raise ValueError(f"Cannot parse package identity from lock key: {key}")
        records.append((key, base[:split_at], base[split_at + 1:]))
    return records


def local_metadata():
    found = {}
    store = ROOT / "node_modules" / ".pnpm"
    for path in sorted(store.rglob("package.json")):
        try:
            package = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if package.get("name") and package.get("version"):
            found.setdefault((package["name"], package["version"]), []).append(
                (package, path.relative_to(ROOT).as_posix())
            )
    return found


def cell(value):
    return str(value).replace("|", "\\|").replace("\n", " ")


def registry_metadata(record):
    key, name, version = record
    if not re.fullmatch(r"(?:@[a-z0-9._-]+/)?[a-z0-9._-]+", name) or not re.fullmatch(r"[0-9][0-9a-zA-Z.+-]*", version):
        raise ValueError(f"Unexpected npm identity {key}")
    url = f"https://registry.npmjs.org/{name.replace('/', '%2f')}/{version}"
    with urlopen(url, timeout=20) as response:
        manifest = json.loads(response.read(2_000_000))
    if (manifest.get("name"), manifest.get("version")) != (name, version):
        raise ValueError(f"Registry identity mismatch for {key}")
    lock = LOCK.read_text(encoding="utf-8").split("\npackages:\n", 1)[1].split("\nsnapshots:", 1)[0]
    match = re.search(r"^  '?"+re.escape(key)+r"'?:\n    resolution: \{integrity: (sha512-[A-Za-z0-9+/=]+)\}", lock, re.M)
    if not match or manifest.get("dist", {}).get("integrity") != match.group(1):
        raise ValueError(f"Registry integrity mismatch for {key}")
    return (name, version), [(manifest, url)]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--registry", action="store_true", help="Compare npm version metadata with every locked SHA-512 value")
    args = parser.parse_args()
    records = lock_records()
    if args.registry:
        with ThreadPoolExecutor(max_workers=5) as pool:
            manifests = dict(pool.map(registry_metadata, records))
    else:
        manifests = local_metadata()
    lines = [
        "# Provisional dependency and license inventory", "",
        "**Provisional working inventory only.** This is not a legal compatibility or clearance review. "
        "Squirrel uses the [MIT License](../LICENSE). A license value is reproduced from locally installed package metadata; "
        "it has not been independently verified.", "",
        "Generated from `pnpm-lock.yaml` v9 package records and locally installed manifests.",
        "The report omits a generation timestamp so identical inputs produce identical Markdown.",
        "Only package entries in the lockfile `packages` section are listed; importer declarations are not separate records.",
        "The metadata source path is relative to the repository. When several local manifests match a package name/version, the first filesystem match is shown.",
        "Records without a matching local manifest are marked **Unresolved: no local metadata**; no license is inferred.", "",
        "| Lock record | Package | Version | License field in local metadata | Metadata source |",
        "|---|---|---|---|---|",
    ]
    rows = []
    missing = 0
    with_license = 0
    for key, name, version in records:
        candidates = manifests.get((name, version), [])
        if not candidates:
            missing += 1
            license_text, source = "Unresolved: no local metadata", "—"
        else:
            manifest, source = candidates[0]
            license_value = manifest.get("license")
            if license_value is None:
                license_text = "No `license` field in local metadata"
            else:
                license_text = json.dumps(license_value, ensure_ascii=False, sort_keys=True)
                with_license += 1
        rows.append(f"| `{cell(key)}` | `{cell(name)}` | `{cell(version)}` | {cell(license_text)} | `{source}` |")
    lines += rows + ["", "## Scope and limitations", "",
              f"- {len(records)} exact lock records are included; {missing} have no matching local package manifest, and {with_license} available manifests currently contain a `license` field.",
              "- Local metadata is limited to the currently installed `node_modules/.pnpm` contents on the machine that generated this file. It may be incomplete or stale relative to the lockfile.",
              "- Platform-specific, optional, and otherwise uninstalled packages may have no local metadata; this report does not fetch package data or run `pnpm licenses`.",
              "- License expressions/objects are reported as package metadata provides them, without SPDX normalization, license text review, dependency relationship analysis, or compatibility assessment.",
              "- Regenerate from the repository root with `python scripts/dependency-license-inventory.py`. The script uses only the Python standard library and performs no network access or package installation.", ""]
    if args.registry:
        lines = [
            "# Dependency and license inventory", "",
            "The npm registry name, version and published SHA-512 integrity value matched each package entry in the pnpm lockfile. "
            "This compares metadata only. It does not verify installed bytes or establish license compatibility with the [MIT License](../LICENSE).", "",
            "Regenerate with python scripts/dependency-license-inventory.py --registry. "
            "This reads public npm version records without installing or executing packages.", "",
            "| Lock record | Package | Version | Declared license | Registry source |",
            "|---|---|---|---|---|",
            *rows,
            "", f"Declared license fields found for {with_license} of {len(records)} locked package versions.", "",
        ]
    OUTPUT.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    print(f"Wrote {OUTPUT.relative_to(ROOT)}: {len(records)} records, {missing} without matching metadata, {with_license} with license fields")


if __name__ == "__main__":
    main()

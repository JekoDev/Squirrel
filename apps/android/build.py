"""Build the Android client using the installed SDK and JDK."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile

app = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument("--release", action="store_true")
parser.add_argument("--scanner", action="store_true")
parser.add_argument("--output-dir", type=Path, default=app / "dist")
args = parser.parse_args()
release = args.release
package = "de.leafypaw.squirrel" + (".scanner" if args.scanner else "") + ("" if release else ".preview")
label = ("Squirrel Scanner" if args.scanner else "Squirrel") + ("" if release else " Preview")
version = "1.0.0" + ("" if release else "-preview")
prefix = "SQUIRREL_ANDROID_"


def run(*args, capture=False, passwords=None):
    env = {k: v for k, v in os.environ.items() if not k.startswith(prefix)}
    env.update(passwords or {})
    return subprocess.run(args, check=True, stdout=subprocess.PIPE if capture else None,
                          env=env, encoding="utf-8", errors="replace").stdout


def required(name):
    value = os.getenv(prefix + name)
    if not value:
        raise SystemExit("Missing " + prefix + name)
    return value


with tempfile.TemporaryDirectory(prefix="squirrel-build-") as tmp:
    work = Path(tmp)
    if release:
        store = Path(required("KEYSTORE")).resolve(strict=True)
        if store.is_relative_to(app.parents[1]) or not store.is_file():
            raise SystemExit("Keep the release keystore outside the source tree")
        alias = required("ALIAS")
        pin = required("CERT_SHA256").lower().replace(":", "")
        if not re.fullmatch("[a-f0-9]{64}", pin):
            raise SystemExit("Invalid certificate SHA-256")
        passwords = dict(STORE_PASS=required("STORE_PASSWORD"), KEY_PASS=required("KEY_PASSWORD"))
    else:
        store = work / "preview.p12"
        alias = "preview"
        password = secrets.token_hex(24)
        passwords = dict(STORE_PASS=password, KEY_PASS=password)
        run("keytool", "-genkeypair", "-keystore", store, "-storetype", "PKCS12",
            "-keyalg", "RSA", "-keysize", "3072", "-validity", "3650", "-alias", alias,
            "-dname", "CN=Squirrel Preview", "-storepass:env", "STORE_PASS", passwords=passwords)

    sdk = Path(os.getenv("ANDROID_HOME") or os.getenv("ANDROID_SDK_ROOT") or "")
    tools = sdk / "build-tools/36.0.0"
    android = sdk / "platforms/android-37.0/android.jar"
    exe = ".exe" if os.name == "nt" else ""
    aapt = tools / ("aapt2" + exe)
    signer = tools / "lib/apksigner.jar"
    if not android.exists() or not aapt.exists():
        raise SystemExit("Set ANDROID_HOME to an SDK with android-37.0 and build-tools 36.0.0")
    src = app / "src"
    # Pin the complete Google Maven archive before extracting any classes or rules.
    webkit = "androidx/webkit/webkit/1.14.0/webkit-1.14.0.aar"
    aar = work / "webkit.aar"
    if source := os.environ.get("SQUIRREL_WEBKIT_AAR"):
        shutil.copyfile(source, aar)
    else:
        with urllib.request.urlopen("https://dl.google.com/dl/android/maven2/" + webkit, timeout=30) as response:
            aar.write_bytes(response.read(4 * 1024 * 1024))
    if hashlib.sha256(aar.read_bytes()).hexdigest() != "265604786ea1c9679e3f860f7f13072375c141f46db9092ed8ef5ecd599a516d":
        raise SystemExit("Unexpected AndroidX WebKit archive digest")
    library = work / "webkit.jar"
    rules = work / "rules.pro"
    with zipfile.ZipFile(aar) as archive:
        library.write_bytes(archive.read("classes.jar"))
        license_text = archive.read("META-INF/androidx/webkit/webkit/LICENSE.txt")
        rules.write_bytes(archive.read("proguard.txt") + b"""
-dontobfuscate
-dontoptimize
-keep class de.leafypaw.squirrel.** { *; }
-dontwarn androidx.annotation.**
-dontwarn org.jspecify.annotations.**
""")
    run("javac", "-d", work, src / "ServerOrigin.java", app / "test/ServerOriginTest.java")
    run("java", "-cp", work, "de.leafypaw.squirrel.ServerOriginTest")
    res = work / "res"
    shutil.copytree(app / "res", res)
    (res / "drawable-nodpi").mkdir()
    shutil.copyfile(app.parent / "web/public/squirrel-logo-hex-maskable.png", res / "drawable-nodpi/squirrel.png")
    manifest = work / "AndroidManifest.xml"
    xml = (app / manifest.name).read_text(encoding="utf8")
    if not release:
        xml = xml.replace('versionName="1.0.0"', f'versionName="{version}"')
    for strings in res.glob("values*/strings.xml"):
        contents = strings.read_text(encoding="utf8").replace('name="app_name">Squirrel<', f'name="app_name">{label}<')
        strings.write_text(contents, encoding="utf8")
    start = "/scanner/" if args.scanner else "/"
    (res / "values/entry.xml").write_text(f'<resources><string name="start_path" translatable="false">{start}</string></resources>', encoding="utf8")
    manifest.write_text(xml, encoding="utf8")
    base = work / "base.apk"
    run(aapt, "compile", "--dir", res, "-o", work / "res.zip")
    run(aapt, "link", "-I", android, "--manifest", manifest, "--java", work / "gen",
        "--rename-manifest-package", package, "-o", base, work / "res.zip")
    classes = work / "classes"
    run("javac", "-encoding", "UTF-8", "--release", "11", "-classpath", os.pathsep.join(map(str,[android,library])), "-d", classes,
        *src.glob("*.java"), *(work / "gen").rglob("*.java"))
    with zipfile.ZipFile(work / "classes.jar", "w") as jar:
        for path in classes.rglob("*.class"):
            jar.write(path, path.relative_to(classes))
    run("java", "-cp", tools / "lib/d8.jar", "com.android.tools.r8.R8", "--min-api", "28",
        "--lib", android, "--pg-conf", rules, "--output", work, work / "classes.jar", library)
    with zipfile.ZipFile(base, "a") as apk:
        apk.write(work / "classes.dex", "classes.dex")
        apk.writestr("assets/licenses/androidx-webkit-1.14.0.txt", license_text)
    aligned = work / "aligned.apk"
    run(tools / ("zipalign" + exe), "-P", "16", "4", base, aligned)
    artifact = "Squirrel-Scanner" if args.scanner else "Squirrel"
    signed = work / f"{artifact}-{version}.apk"
    run("java", "-jar", signer, "sign", "--ks", store, "--ks-key-alias", alias,
        "--ks-pass", "env:STORE_PASS", "--key-pass", "env:KEY_PASS", "--v4-signing-enabled",
        "false", "--out", signed, aligned, passwords=passwords)
    report = run("java", "-jar", signer, "verify", "--verbose", "--print-certs", signed, capture=True)
    certs = re.findall(r"Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})", report)
    if len(certs) != 1 or (release and certs[0] != pin) or "Verified using v3 scheme (APK Signature Scheme v3): true" not in report:
        raise SystemExit("Unexpected signing certificate")
    run(tools / ("zipalign" + exe), "-c", "-P", "16", "4", signed)
    info = run(aapt, "dump", "badging", signed, capture=True)
    for expected in [f"package: name='{package}'", f"application-label:'{label}'", f"versionName='{version}'", "versionCode='10000'",
                     "minSdkVersion:'28'", "targetSdkVersion:'37'", "uses-feature-not-required: name='android.hardware.camera'",
                     "launchable-activity: name='de.leafypaw.squirrel.MainActivity'", "application-icon-"]:
        if expected not in info or "application-debuggable" in info:
            raise SystemExit("Unexpected manifest: " + expected + "\n" + info[:1300])
    permissions = run(aapt, "dump", "permissions", signed, capture=True)
    if sorted(line for line in permissions.splitlines() if line.startswith("uses-permission")) != [
        "uses-permission: name='android.permission.CAMERA'",
        "uses-permission: name='android.permission.INTERNET'",
    ]:
        raise SystemExit("Unexpected APK permissions")
    tree = run(aapt, "dump", "xmltree", "--file", "AndroidManifest.xml", signed, capture=True)
    for attribute in ("allowBackup", "usesCleartextTraffic", "debuggable"):
        if re.findall(rf"android:{attribute}\(0x[0-9a-f]+\)=(\S+)", tree) != ["false"]:
            raise SystemExit("Unsafe or missing manifest flag: " + attribute)
    resources = run(aapt, "dump", "resources", signed, capture=True)
    if re.findall(r'string/start_path\s+\(\) "([^"]+)"', resources) != [start]:
        raise SystemExit("Wrong workspace entry point")
    out = args.output_dir / signed.name
    out.parent.mkdir(exist_ok=True, parents=True)
    digest = hashlib.sha256(signed.read_bytes()).hexdigest()
    shutil.copyfile(signed, out)
    out.with_suffix(".apk.sha256").write_text(f"{digest}  {out.name}\n", encoding="ascii")
    print(out, "\nSHA256", digest, "\nCertificate SHA256", certs[0])

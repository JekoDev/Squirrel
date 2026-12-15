"""Exercise the release signing path using a disposable key and temporary APKs."""
import hashlib
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import zipfile


build = Path(__file__).resolve().parents[1] / "build.py"
env = {k: v for k, v in os.environ.items() if not k.startswith("SQUIRREL_ANDROID_")}


def expect_failure(output, message):
    result = subprocess.run([sys.executable, build, "--release", "--output-dir", output],
                            env=env, capture_output=True)
    if result.returncode == 0 or message.encode() not in result.stderr or output.exists():
        raise RuntimeError("Unexpected signing result for " + message)


with tempfile.TemporaryDirectory(prefix="squirrel-signing-test-") as directory:
    root = Path(directory)
    output = root / "artifacts"
    expect_failure(output, "Missing SQUIRREL_ANDROID_KEYSTORE")
    store = root / "fixture.p12"
    password = secrets.token_hex(32)
    keytool = ["keytool", "-keystore", store, "-alias", "fixture", "-storepass:env", "TEST_PASSWORD"]
    key_env = dict(env, TEST_PASSWORD=password)
    subprocess.run([*keytool, "-genkeypair", "-storetype", "PKCS12", "-keyalg", "RSA",
                    "-keysize", "3072", "-validity", "2", "-dname", "CN=Disposable signing test"],
                   env=key_env, check=True)
    der = subprocess.check_output([*keytool, "-exportcert"], env=key_env)
    env.update(SQUIRREL_ANDROID_KEYSTORE=str(store), SQUIRREL_ANDROID_ALIAS="fixture",
               SQUIRREL_ANDROID_STORE_PASSWORD=password, SQUIRREL_ANDROID_KEY_PASSWORD=password,
               SQUIRREL_ANDROID_CERT_SHA256="0" * 64)
    original = env.get("SQUIRREL_WEBKIT_AAR")
    invalid = root / "changed.aar"
    invalid.write_bytes(b"fixture")
    env["SQUIRREL_WEBKIT_AAR"] = str(invalid)
    expect_failure(output, "Unexpected AndroidX WebKit archive digest")
    if original:
        env["SQUIRREL_WEBKIT_AAR"] = original
    else:
        del env["SQUIRREL_WEBKIT_AAR"]
    expect_failure(output, "Unexpected signing certificate")
    env["SQUIRREL_ANDROID_CERT_SHA256"] = hashlib.sha256(der).hexdigest()
    for name, options in [("Squirrel", []), ("Squirrel-Scanner", ["--scanner"])]:
        subprocess.run([sys.executable, build, "--release", "--output-dir", output, *options],
                       env=env, check=True, stdout=subprocess.DEVNULL)
        apk = output / f"{name}-1.0.0.apk"
        with zipfile.ZipFile(apk) as package:
            if b"Apache License" not in package.read("assets/licenses/androidx-webkit-1.14.0.txt"):
                raise RuntimeError("Missing WebKit license")
        expected = hashlib.sha256(apk.read_bytes()).hexdigest() + "  " + apk.name
        if apk.with_suffix(".apk.sha256").read_text(encoding="ascii").strip() != expected:
            raise RuntimeError("Checksum mismatch for " + name)

print("Verified missing key rejection, wrong signer rejection and both disposable release builds.")

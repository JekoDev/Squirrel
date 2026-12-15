"""Exercise both Android upgrades on a dedicated, disposable API 37 emulator."""
from pathlib import Path
import hashlib
import os
import re
import secrets
import shutil
import sqlite3
import subprocess as sp
import sys
import tempfile
import time
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[3]
SDK = Path(os.environ["ANDROID_HOME"])
ADB = SDK / "platform-tools" / ("adb.exe" if os.name == "nt" else "adb")
ORIGIN = "https://localhost:39447"
OLD = "9b85ef049d10c831afad8391d5ce57e39bd7f529"
IMMEDIATE = os.environ.get("SQUIRREL_IMMEDIATE_UPGRADE") == "1"
CAMERA_TEST = os.environ.get("SQUIRREL_CAMERA_TEST") == "1"
BASELINE, TARGET = (10000, 10001) if IMMEDIATE else (9999, 10000)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def adb(*args):
    return sp.check_output([ADB, "-s", "emulator-5584", *args], timeout=45).decode().strip()


def shell(*args):
    return adb("shell", *args)


def nodes():
    file = "/data/local/tmp/squirrel-upgrade.xml"
    for attempt in range(3):
        try:
            result = shell("uiautomator", "dump", file)
            if file in result:
                return list(ET.fromstring(adb("exec-out", "cat", file)).iter("node"))
        except sp.CalledProcessError as error:
            if error.returncode != 137 or attempt == 2:
                raise
        time.sleep(1)
    raise RuntimeError("Could not read a fresh Android accessibility snapshot")


def find(items, value, key="text"):
    for n in items:
        if n.get(key, "").lower() == value.lower() or (key == "text" and n.get("content-desc", "").lower() == value.lower()):
            return n
    raise RuntimeError("Missing control: " + value)


def bounds(node):
    return list(map(int, re.findall("[0-9]+", node.get("bounds"))))


def tap(node):
    x, y, right, bottom = bounds(node)
    shell("input", "tap", str((x + right) // 2), str((y + bottom) // 2))


def fill(x, y, value):
    shell("input", "tap", str(x), str(y))
    time.sleep(.5)
    shell("input", "text", value)
    time.sleep(.5)
    if "mInputShown=true" in shell("dumpsys", "input_method"):
        shell("input", "keyevent", "4")
        time.sleep(.8)


def launch(pkg, upgraded):
    shell("am", "start", "-W", "-n", pkg + "/de.leafypaw.squirrel.MainActivity")
    time.sleep(2)
    ui = nodes()
    field = find(ui, "android.widget.EditText", "class")
    if upgraded:
        require(field.get("text") == ORIGIN, "Lost server selection")
    else:
        tap(field)
        shell("input", "text", ORIGIN)
        time.sleep(.6)
        shell("input", "keyevent", "111")
        time.sleep(.6)
    tap(find(ui, "android.widget.Button", "class"))
    time.sleep(6)


def sign_in(password):
    shell("input", "tap", "260", "817")
    time.sleep(.5)
    shell("input", "text", "tester")
    shell("input", "keyevent", "61")
    time.sleep(.5)
    shell("input", "text", password)
    time.sleep(.5)
    if "mInputShown=true" in shell("dumpsys", "input_method"):
        shell("input", "keyevent", "4")
        time.sleep(1)
    shell("input", "tap", "395", "1290")
    time.sleep(6)


def await_control(label):
    for _ in range(4):
        ui = nodes()
        try:
            return find(ui, label)
        except RuntimeError:
            time.sleep(.5)
    raise RuntimeError("Missing scanner control: " + label)


def camera_state(pkg, active):
    for _ in range(10):
        state = shell("dumpsys", "media.camera").split("Active Camera Clients:", 1)[1]
        clients = state.split("Allowed user IDs:", 1)[0].strip()
        if (pkg in clients if active else clients == "[]"):
            return
        time.sleep(.3)
    raise RuntimeError("Unexpected virtual camera client state")


def verify_camera(pkg, scanner):
    ready = "Camera ready. Hold the code inside the frame."
    denied = "Allow camera access in the browser, then try again."
    if not scanner:
        tap(await_control("Open menu"))
        tap(await_control("Inventory"))
        time.sleep(1)
        for _ in range(18):
            if any(n.get("content-desc") == "Open camera scanner" and 360 <= bounds(n)[1] <= 1310
                   for n in nodes()):
                break
            shell("input", "swipe", "400", "1220", "400", "570", "780")
            time.sleep(.5)
        else:
            raise RuntimeError("Inventory camera button did not scroll into view")

    def prompt():
        tap(await_control("Open camera scanner"))
        await_control("Allow this server to use your camera for scanning?")

    def close():
        tap(await_control("Close scanner"))
        camera_state(pkg, False)

    def background():
        shell("input", "keyevent", "HOME")
        time.sleep(2)
        camera_state(pkg, False)
        shell("am", "start", "-W", "-n", pkg + "/de.leafypaw.squirrel.MainActivity")
        time.sleep(2)
        await_control("Open camera scanner")
        camera_state(pkg, False)
        require(not any(n.get("text", "").lower() in (ready.lower(), "allow camera") for n in nodes()),
                "Camera prompt survived HOME")

    prompt()
    tap(await_control("Cancel"))
    await_control(denied)
    close()
    require("android.permission.CAMERA: granted=true" not in shell("dumpsys", "package", pkg),
            "Cancel unexpectedly granted camera permission")
    print("In-app denial passed", flush=True)
    prompt()
    tap(await_control("Allow camera"))
    tap(await_control("Don’t allow"))
    await_control(denied)
    close()
    print("Android denial passed", flush=True)
    prompt()
    tap(await_control("Allow camera"))
    tap(await_control("While using the app"))
    await_control(ready)
    camera_state(pkg, True)
    close()
    print("Virtual camera opened and closed", flush=True)
    prompt()
    background()
    prompt()
    tap(await_control("Allow camera"))
    await_control(ready)
    camera_state(pkg, True)
    background()
    print(pkg, "background cancellation, explicit reopening and camera release passed", flush=True)


def queue_count():
    nodes()  # Initialize WebView accessibility before reading form controls.
    fill(245, 591, "MOSS-001")
    fill(220, 759, "A-01-01")
    shell("input", "swipe", "710", "1390", "710", "342", "480")
    time.sleep(1)
    y = bounds(find(nodes(), "Submit count"))[1]
    fill(220, y - 83, "34")
    adb("reverse", "--remove", "tcp:39447")
    tap(find(nodes(), "Submit count"))
    time.sleep(.7)
    tap(find(nodes(), "OK"))
    time.sleep(3)
    find(nodes(), "Count queue · 1")


def build_pair(work, scanner):
    # All mutations, trust anchors and signing material stay in a temporary fixture.
    test = work / "apps/android"
    shutil.copytree(ROOT / "apps/android", test, ignore=shutil.ignore_patterns("dist", "__pycache__"))
    logo = Path("apps/web/public/squirrel-logo-hex-maskable.png")
    (work / logo.parent).mkdir(parents=True)
    shutil.copyfile(ROOT / logo, work / logo)
    raw, xml = test / "res/raw", test / "res/xml"
    raw.mkdir()
    xml.mkdir()
    conf = work / "ssl.cnf"
    conf.write_text("[req]\ndistinguished_name=dn\n[dn]\n")

    def sslcmd(*cmd):
        sp.run(["openssl", *cmd], check=True, stderr=sp.PIPE)
    sslcmd("req", "-config", conf, "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
           "-subj", "/CN=Squirrel Local CA", "-addext", "basicConstraints=critical,CA:TRUE",
           "-keyout", work/"ca.key", "-out", raw/"fixture.pem")
    sslcmd("req", "-config", conf, "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost",
           "-keyout", work/"tls.key", "-out", work/"req")
    (work/"ext").write_text("subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n")
    sslcmd("x509", "-req", "-in", work/"req", "-CA", raw/"fixture.pem", "-CAkey", work/"ca.key",
           "-set_serial", "555", "-days", "1", "-extfile", work/"ext", "-out", work/"tls.crt")
    (xml/"test_trust.xml").write_text('<network-security-config><domain-config cleartextTrafficPermitted="false">'
        '<domain>localhost</domain><trust-anchors><certificates src="@raw/fixture"/></trust-anchors>'
        '</domain-config></network-security-config>')
    manifest = test / "AndroidManifest.xml"
    template = manifest.read_text().replace("<application ", '<application android:networkSecurityConfig="@xml/test_trust" ')
    build = test / "build.py"
    source = build.read_text().replace('("" if release else ".preview")', '".upgradefixture"')
    require('".upgradefixture"' in source, "Isolated package required")
    store = work.parent / "temporary.p12"
    env = {k:v for k,v in os.environ.items() if not k.startswith("SQUIRREL_") or k == "SQUIRREL_WEBKIT_AAR"}
    secret = secrets.token_hex(24)
    cmd = ["keytool", "-keystore", store, "-alias", "fixture", "-storepass:env", "TEST_PASSWORD"]
    sp.run([*cmd, "-genkeypair", "-storetype", "PKCS12", "-keyalg", "RSA", "-keysize", "3072",
            "-validity", "2", "-dname", "CN=Squirrel Upgrade Test"], env=dict(env, TEST_PASSWORD=secret), check=True)
    der = sp.check_output([*cmd, "-exportcert"], env=dict(env, TEST_PASSWORD=secret))
    env.update(SQUIRREL_ANDROID_KEYSTORE=str(store), SQUIRREL_ANDROID_ALIAS="fixture",
               SQUIRREL_ANDROID_STORE_PASSWORD=secret, SQUIRREL_ANDROID_KEY_PASSWORD=secret,
               SQUIRREL_ANDROID_CERT_SHA256=hashlib.sha256(der).hexdigest())
    activity = test / "src/MainActivity.java"
    current = activity.read_bytes()
    old = current if IMMEDIATE or CAMERA_TEST else sp.check_output(
        ["git", "show", OLD + ":apps/android/src/MainActivity.java"], cwd=ROOT)
    for code, java in [(BASELINE, old), (TARGET, current)]:
        if CAMERA_TEST and code == BASELINE:
            continue
        manifest.write_text(template.replace('versionCode="10000"', f'versionCode="{code}"'))
        build.write_text(source.replace("versionCode='10000'", f"versionCode='{code}'"))
        activity.write_bytes(java)
        sp.run([sys.executable, build, "--release", "--output-dir", work / str(code),
                *(["--scanner"] if scanner else [])], env=env, check=True, stdout=sp.DEVNULL)


def check_expiry(work, pkg, log, password):
    # Expire only this disposable server's session while its client is stopped.
    shell("am", "force-stop", pkg)
    db = sqlite3.connect((work / "sessions.sqlite").as_uri() + "?mode=rw", uri=True)
    try:
        with db:
            result = db.execute("UPDATE auth_sessions SET expires_at=created_at WHERE revoked_at IS NULL")
            require(result.rowcount == 1, "Expected exactly one test session")
    finally:
        db.close()
    offset = len(log.read_text())
    launch(pkg, True)
    requests = log.read_text()[offset:]
    require("GET /api/v1/auth/me 401 with-session" in requests and "GET /api/v1/auth/status 200" in requests,
            "Expired session did not return to sign-in")
    require("GET /api/v1/auth/me 200" not in requests and "POST /api/v1/counts" not in requests,
            "Expired session resumed")
    sign_in(password)
    require("POST /api/v1/auth/login 200" in log.read_text()[offset:], "Reauthentication failed")
    print(pkg, "expired session rejected and fresh login passed", flush=True)


def verify(work, scanner, log, port, password):
    pkg = "de.leafypaw.squirrel" + (".scanner" if scanner else "") + ".upgradefixture"
    apk = ("Squirrel-Scanner" if scanner else "Squirrel") + "-1.0.0.apk"
    require(not shell("pm", "list", "packages", pkg), "Test package already installed")
    previous, current = [work / str(code) / apk for code in (BASELINE, TARGET)]
    require("Success" in adb("install", str(current if CAMERA_TEST else previous)), "Initial install failed")
    try:
        require(f"versionCode={TARGET if CAMERA_TEST else BASELINE} " in shell("dumpsys", "package", pkg), "Unexpected baseline")
        launch(pkg, False)
        sign_in(password)
        require("POST /api/v1/auth/login 200" in log.read_text(), "Initial login failed")
        if CAMERA_TEST:
            verify_camera(pkg, scanner)
            require("POST /api/v1/counts" not in log.read_text(), "Camera test submitted a count")
            return
        if scanner:
            queue_count()
            require("POST /api/v1/counts" not in log.read_text(), "Unexpected online write")
        paused = time.monotonic()
        shell("input", "keyevent", "HOME")
        if not IMMEDIATE:
            time.sleep(30)
        offset = len(log.read_text())
        delay = time.monotonic() - paused
        if IMMEDIATE:
            require(delay < 2, "Update was not requested within two seconds of HOME")
        print(f"HOME to install request: {delay:.3f}s", flush=True)
        require("Success" in adb("install", "-r", str(current)), "Upgrade failed")
        require(f"versionCode={TARGET} " in shell("dumpsys", "package", pkg), "New version missing")
        if scanner:
            adb("reverse", "--no-rebind", "tcp:39447", "tcp:" + port)
        launch(pkg, True)
        for _ in range(20):
            after = log.read_text()[offset:]
            if "GET /api/v1/auth/me 200" in after and (not scanner or "POST /api/v1/counts 201" in after):
                break
            time.sleep(.5)
        print("After upgrade:", [line for line in after.splitlines() if "/auth/" in line or "/counts " in line],flush=True)
        require("GET /api/v1/auth/me 200" in after and "POST /api/v1/auth/login" not in after, "Session lost")
        if scanner:
            require(after.count("POST /api/v1/counts 201") == 1, "Queued count missing")
        check_expiry(work, pkg, log, password)
        nodes()  # First accessibility snapshot can precede WebView attachment.
        if not scanner:
            menu = nodes()
            tap(find(menu, "Open menu"))
            time.sleep(.8)
        tap(find(nodes(), "Sign out"))
        time.sleep(3)
        require("POST /api/v1/auth/logout 2" in log.read_text(), "Sign-out failed")
        require(log.read_text().count("POST /api/v1/counts") == int(scanner), "Unexpected replay")
        print(pkg, f"{BASELINE} -> {TARGET} passed", hashlib.sha256(current.read_bytes()).hexdigest(), flush=True)
    finally:
        adb("uninstall", pkg)


def run(scanner):
    with tempfile.TemporaryDirectory(prefix="squirrel-upgrade-") as tmp:
        work = Path(tmp) / "fixture"
        build_pair(work, scanner)
        log = work / "test.log"
        password = secrets.token_hex(12)
        env = {k:v for k,v in os.environ.items() if not k.startswith("SQUIRREL_")}
        with log.open("w") as out:
            server = sp.Popen(["node", "--import", "tsx", "apps/android/test/upgrade.mjs", work/"tls.key", work/"tls.crt"],
                              env=dict(env, GATE_TEST=password), cwd=ROOT, stdout=out)
            try:
                for _ in range(60):
                    if "READY " in log.read_text() or server.poll() is not None:
                        break
                    time.sleep(.25)
                require("READY " in log.read_text(), "Test server did not start")
                port = log.read_text().split("READY ")[1].split()[0]
                adb("reverse", "--no-rebind", "tcp:39447", "tcp:" + port)
                try:
                    verify(work, scanner, log, port, password)
                finally:
                    if any(" tcp:39447 " in row for row in adb("reverse", "--list").splitlines()):
                        adb("reverse", "--remove", "tcp:39447")
            finally:
                server.terminate()
                server.wait(timeout=10)


if __name__ == "__main__":
    require(adb("emu", "avd", "name").splitlines()[0] == "SquirrelSwitch", "Use the dedicated emulator")
    require(shell("getprop", "sys.boot_completed") == "1" and "800x1600" in shell("wm", "size"), "Check emulator")
    if CAMERA_TEST:
        hardware = Path(os.environ["ANDROID_AVD_HOME"]) / "SquirrelSwitch.avd/hardware-qemu.ini"
        config = hardware.read_text(encoding="utf-8").splitlines()
        require("hw.camera.back = emulated" in config and "hw.camera.front = none" in config,
                "Start this AVD with -camera-back emulated -camera-front none")
    for mode in ([True] if os.environ.get("SQUIRREL_SCANNER_ONLY")=="1" else [False, True]):
        run(mode)

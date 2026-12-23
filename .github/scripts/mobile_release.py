"""GitHub release guard. Only 'publish' writes to GitHub, never to master."""
import base64
import hashlib
import http.client
import time
import json
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
PREFIX = "mobile-v"


def build(version):
    match = re.fullmatch(r"(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]?)\.(0|[1-9][0-9]?)(?:-beta\.([1-9][0-9]?))?", version)
    if not match:
        raise ValueError("Expected X.Y.Z or X.Y.Z-beta.N")
    major, minor, patch, beta = match.groups()
    code = int(major) * 1000000 + int(minor) * 10000 + int(patch) * 100 + int(beta or 99)
    if beta == "99" or code > 2100000000:
        raise ValueError("Unsupported build number")
    return code


def gh(*args):
    return subprocess.check_output(["gh", *args], text=True).strip()


def previous(version, releases):
    newest = None
    for release in releases:
        tag = release["tag_name"]
        if not tag.startswith(PREFIX):
            continue
        candidate = tag[len(PREFIX):]
        if release["draft"]:
            raise ValueError(f"Resolve the existing draft {tag} first")
        if build(candidate) >= build(version):
            raise ValueError(f"Already released {tag}. Increase shared/mobile-version.txt")
        if newest is None or build(candidate) > build(newest):
            newest = candidate
    return newest


def guard(version, sha):
    repo = "repos/{owner}/{repo}"
    if gh("api", repo + "/commits/master", "--jq", ".sha") != sha:
        raise ValueError("master moved. Run from its current commit")
    checks = gh("api", repo + "/actions/workflows/ci.yml/runs?branch=master&event=push&head_sha=" + sha,
                "--jq", ".workflow_runs[0].conclusion")
    if checks != "success":
        raise ValueError("Wait for successful CI on this master commit")
    data = gh("api", repo + "/releases?per_page=100", "--paginate", "--jq", ".[] | {tag_name,draft} | @json")
    old = previous(version, [json.loads(line) for line in data.splitlines()])
    tags = gh("api", repo + "/git/matching-refs/tags/" + PREFIX + version, "--jq", ".[].ref")
    if "refs/tags/" + PREFIX + version in tags.splitlines():
        raise ValueError("This tag already exists")
    return old


def check_previous(version, directory):
    name = f"Evercoin-{version}-android.apk"
    apk = directory / name
    item = json.loads((directory / "update.json").read_bytes())
    if (item.get("version") != version or item.get("code") != build(version) or item.get("file") != name
            or item.get("package") != "org.evercoin.mobile" or item.get("platform") != "android"
            or item.get("size") != apk.stat().st_size
            or item.get("sha256") != hashlib.sha256(apk.read_bytes()).hexdigest()):
        raise ValueError("Previous APK does not match its manifest")


def publication(version, sha, mode, directory):
    if mode not in ("draft", "publish"):
        raise ValueError("Explicit draft or publish mode required")
    apk = f"Evercoin-{version}-android.apk"
    archive = f"Evercoin-{version}-mobile-sources.zip"
    names = [apk, archive, "update.json", "update.json.sig", "SHA256SUMS"]
    if {path.name for path in directory.iterdir()} != set(names):
        raise ValueError("Unexpected or missing release files")
    if any(not (directory / name).is_file() or (directory / name).is_symlink()
           or not (directory / name).stat().st_size for name in names):
        raise ValueError("Expected nonempty release files")
    expected = "".join(hashlib.sha256((directory / name).read_bytes()).hexdigest() + "  " + name + "\n"
                       for name in names[:-1])
    if (directory / "SHA256SUMS").read_text() != expected:
        raise ValueError("Digest mismatch")
    manifest = json.loads((directory / "update.json").read_bytes())
    beta = "-beta." in version
    if (manifest.get("version") != version or manifest.get("code") != build(version)
            or manifest.get("platform") != "android" or manifest.get("package") != "org.evercoin.mobile"
            or manifest.get("channel") != ("beta" if beta else "stable")
            or manifest.get("revision") != 1 or manifest.get("rollout") != 100
            or manifest.get("file") != apk or manifest.get("size") != (directory / apk).stat().st_size
            or manifest.get("sha256") != expected.split()[0]):
        raise ValueError("Manifest does not match the release")
    notes = (f"Android 8.0+ · сборка {build(version)}. "
             "[Скачать APK после входа в Evercoin](https://apps.evercoin.duckdns.org/). "
             "Для обновления сохраните установленную версию и данные. "
             "Отладочная сборка и версия Google Play имеют другие идентификаторы.\n\n"
             "В ZIP находятся исходники Android и iOS. Установка iOS доступна только через "
             "отдельный выпуск в TestFlight или App Store. Файлы update.json и update.json.sig нужны для обновлений Android.")
    return ["release", "create", PREFIX + version, "--target", sha, "--title", "Evercoin " + version,
            "--notes", notes, *(["--draft"] if mode == "draft" else []),
            *(["--prerelease"] if beta else (["--latest"] if mode == "publish" else [])),
            *(str(directory / name) for name in names if name != apk)]


def transfer(method, version, folder):
    """Direct HTTPS only, never forward the credential on redirects."""
    build(version)
    token = os.environ["EVERCOIN_PUBLISH_TOKEN"]
    if not re.fullmatch("[a-f0-9]{64}", token):
        raise ValueError("Invalid publisher credential")
    apk = folder / f"Evercoin-{version}-android.apk"
    headers = {"Authorization": "Bearer " + token}
    connection = http.client.HTTPSConnection("apps.evercoin.duckdns.org", timeout=150)
    try:
        path = "/publish/android/" + version
        if method == "PUT":
            headers["Content-Length"] = str(apk.stat().st_size)
            for name, header in [("update.json", "X-Manifest"), ("update.json.sig", "X-Signature")]:
                headers[header] = base64.b64encode((folder / name).read_bytes()).decode("ascii")
            with apk.open("rb") as stream:
                connection.request(method, path, stream, headers)
        else:
            connection.request(method, path, headers=headers)
        response = connection.getresponse()
        if response.status not in (200, 201):
            raise RuntimeError(f"Distribution server returned {response.status}")
        if method == "GET":
            if not 0 < int(response.getheader("Content-Length", 0)) <= 268435456:
                raise ValueError("Invalid APK length")
            with apk.open("xb") as stream:
                while chunk := response.read(131072):
                    stream.write(chunk)
    finally:
        connection.close()


def main(action):
    version = (ROOT / "shared/mobile-version.txt").read_text().strip()
    sha = os.environ["GITHUB_SHA"]
    mode = os.environ["MODE"]
    if os.environ["GITHUB_REF"] != "refs/heads/master" or not re.fullmatch("[0-9a-f]{40}", sha):
        raise ValueError("Run from master")
    if os.environ["VERSION"] != version or mode not in ("check", "draft", "publish"):
        raise ValueError("Select the exact mobile version and mode")
    code = build(version)
    if action == "plan":
        old = guard(version, sha) if mode != "check" else None
        with open(os.environ["GITHUB_OUTPUT"], "a") as outputs:
            outputs.write(f"version={version}\nprevious={old or ''}\n")
        print(f"Evercoin {version} ({code}), {mode}")
    elif action == "previous":
        folder = Path(os.environ["RUNNER_TEMP"]) / "previous"
        transfer("GET", os.environ["PREVIOUS"], folder)
        check_previous(os.environ["PREVIOUS"], folder)
    elif action == "publish":
        directory = ROOT / ".mobile-local/github"
        command = publication(version, sha, mode, directory)
        subprocess.run(["openssl", "dgst", "-sha256", "-verify", os.environ["EVERCOIN_UPDATE_PUBLIC"],
                        "-signature", directory / "update.json.sig", directory / "update.json"], check=True)
        if (guard(version, sha) or "") != os.environ["PREVIOUS"]:
            raise ValueError("Release history changed during the build")
        transfer("PUT", version, directory)
        url = gh(*command)
        if mode == "publish":
            for attempt in range(6):
                try:
                    transfer("POST", version, directory)
                    break
                except (RuntimeError, OSError):
                    if attempt == 5:
                        print("GitHub release exists. Check distribution before retrying.")
                        raise
                    time.sleep(10)
        print(url)
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
            summary.write(f"[Evercoin {version}]({url}) · {mode}\n")
    else:
        raise ValueError("Unknown action")


if __name__ == "__main__":
    main(sys.argv[1])

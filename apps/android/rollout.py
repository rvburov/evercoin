"""Change rollout for an existing signed release. The APK bytes stay unchanged."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def verify(folder, public):
    subprocess.run(["openssl", "dgst", "-sha256", "-verify", public,
                    "-signature", folder / "update.json.sig", folder / "update.json"], check=True)


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as src:
        for chunk in iter(lambda: src.read(1024 * 1024), b""):
            sha.update(chunk)
    return sha.hexdigest()


def change(folder, share, root):
    if not 0 <= share <= 100:
        raise ValueError("Expected a rollout percentage from 0 to 100")
    public = Path(os.environ["EVERCOIN_UPDATE_PUBLIC"])
    private = Path(os.environ["EVERCOIN_UPDATE_KEY"])
    if not public.is_absolute() or not private.is_absolute() or root in private.resolve().parents:
        raise ValueError("Use absolute paths and keep private keys outside this repository")
    verify(folder, public)
    data = json.loads((folder / "update.json").read_bytes())
    version = (root / "shared/mobile-version.txt").read_text().strip()
    name = f"Evercoin-{version}-android.apk"
    source = folder / name
    if (data["package"] != "org.evercoin.mobile" or data["platform"] != "android"
            or data["version"] != version or data["file"] != name
            or data["channel"] != ("beta" if "-beta." in version else "stable")
            or data["size"] != source.stat().st_size or digest(source) != data["sha256"]
            or not 1 <= data["revision"] < 999999999 or data["rollout"] == share):
        raise ValueError("Release mismatch, invalid revision or unchanged rollout")
    subprocess.run(["bash", root / "apps/android/verify-apk.sh", "release", source], check=True)
    data["revision"] += 1
    data["rollout"] = share
    releases = root / ".mobile-local/releases"
    releases.mkdir(parents=True, exist_ok=True)
    target = releases / f"{version}-r{data['revision']}"
    if target.exists():
        raise FileExistsError(target)
    with tempfile.TemporaryDirectory(dir=releases) as stage:
        out = Path(stage) / "release"
        out.mkdir()
        shutil.copyfile(source, out / name)
        if digest(out / name) != data["sha256"]:
            raise ValueError("APK changed during copy")
        (out / "SHA256SUMS").write_text(f"{data['sha256']}  {name}\n")
        (out / "update.json").write_text(json.dumps(data, separators=(",", ":")) + "\n")
        subprocess.run(["openssl", "dgst", "-sha256", "-sign", private, "-out",
                        out / "update.json.sig", out / "update.json"], check=True)
        verify(out, public)
        out.rename(target)
    return target


if __name__ == "__main__":
    os.umask(0o077)
    if len(sys.argv) != 3:
        raise SystemExit("Usage: rollout.py PREVIOUS_RELEASE_DIRECTORY PERCENT")
    print(change(Path(sys.argv[1]).resolve(), int(sys.argv[2]), Path(__file__).resolve().parents[2]))

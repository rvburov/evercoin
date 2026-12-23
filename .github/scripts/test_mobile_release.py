"""These tests never contact GitHub or read a developer's credentials."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import mobile_release as release


class MobileReleaseTests(unittest.TestCase):
    def test_first_and_upgrade(self):
        other = {"tag_name": "server-v1", "draft": False}
        self.assertIsNone(release.previous("0.3.0", [other]))
        releases = [{"tag_name": "mobile-v" + name, "draft": False}
                    for name in ("0.3.0-beta.10", "0.3.0-beta.2", "0.2.12")]
        self.assertEqual(release.previous("0.3.0", releases), "0.3.0-beta.10")
        for version in ("0.2.0", "0.3.0-beta.10"):
            with self.assertRaises(ValueError):
                release.previous(version, releases)
        with self.assertRaises(ValueError):
            release.previous("0.4.0", [dict(releases[0], draft=True)])
        for version in ("0.3.0-beta.99", "03.0.0", "0.3.0\n", "../file", "1.2.3; true"):
            with self.assertRaises(ValueError):
                release.build(version)

    def test_master_and_ci_are_required(self):
        sha = "a" * 40
        for answers in [["b" * 40], [sha, "failure"], [sha, "null"],
                        [sha, "success", "", "refs/tags/mobile-v0.3.0"]]:
            with patch.object(release, "gh", side_effect=answers), self.assertRaises(ValueError):
                release.guard("0.3.0", sha)
        with patch.object(release, "gh", side_effect=[sha, "success", '{"tag_name":"mobile-v0.2.0","draft":false}', ""]):
            self.assertEqual(release.guard("0.3.0", sha), "0.2.0")

    def test_check_has_no_github_side_effects(self):
        with TemporaryDirectory() as temp:
            version = (release.ROOT / "shared/mobile-version.txt").read_text().strip()
            env = {"VERSION": version, "GITHUB_SHA": "a" * 40, "GITHUB_OUTPUT": temp + "/output",
                   "GITHUB_REF": "refs/heads/master", "MODE": "check"}
            with patch.dict(release.os.environ, env), patch.object(release, "gh") as gh:
                release.main("plan")
                with self.assertRaises(ValueError):
                    release.main("publish")
                release.os.environ["GITHUB_REF"] = "refs/heads/test"
                with self.assertRaises(ValueError):
                    release.main("plan")
                gh.assert_not_called()

    def test_release_assets_and_channel(self):
        for version in ("0.3.0", "0.4.0-beta.1"):
            with TemporaryDirectory() as temp:
                folder = Path(temp)
                apk = f"Evercoin-{version}-android.apk"
                archive = f"Evercoin-{version}-mobile-sources.zip"
                payload = b"apk"
                manifest = dict(version=version, platform="android", package="org.evercoin.mobile",
                                code=release.build(version), channel="beta" if "beta" in version else "stable",
                                file=apk, revision=1, rollout=100, size=len(payload), sha256=hashlib.sha256(payload).hexdigest())
                files = {apk: payload, archive: b"zip", "update.json": json.dumps(manifest).encode(), "update.json.sig": b"sig"}
                for name, value in files.items():
                    (folder / name).write_bytes(value)
                (folder / "SHA256SUMS").write_text("".join(f"{hashlib.sha256(value).hexdigest()}  {name}\n"
                                                            for name, value in files.items()))
                release.check_previous(version, folder)
                for mode in ("draft", "publish"):
                    command = release.publication(version, "a" * 40, mode, folder)
                    self.assertEqual(command[:5], ["release", "create", "mobile-v" + version, "--target", "a" * 40])
                    self.assertFalse(any(arg.endswith(".apk") for arg in command))
                    self.assertIn(str(folder / "update.json"), command)
                    self.assertIn("https://apps.evercoin.duckdns.org/", command[command.index("--notes") + 1])
                    self.assertEqual("--draft" in command, mode == "draft")
                    self.assertEqual("--prerelease" in command, "beta" in version)
                    self.assertEqual("--latest" in command, mode == "publish" and "beta" not in version)
                extra = folder / "private.key"
                extra.write_text("fixture")
                with self.assertRaises(ValueError):
                    release.publication(version, "a" * 40, "publish", folder)
                extra.unlink()
                (folder / apk).write_bytes(b"bad")
                with self.assertRaises(ValueError):
                    release.check_previous(version, folder)
                with self.assertRaises(ValueError):
                    release.publication(version, "a" * 40, "publish", folder)


if __name__ == "__main__":
    unittest.main()

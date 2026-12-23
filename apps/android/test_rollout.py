"""Offline policy tests. All credentials and files are temporary fixtures."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from rollout import change


@unittest.skipUnless(shutil.which("openssl"), "OpenSSL required")
class RolloutTests(unittest.TestCase):
    def test_stop_resume_and_integrity(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            root = base / "project"
            android = root / "apps/android"
            android.mkdir(parents=True)
            (root / "shared").mkdir()
            (root / "shared/mobile-version.txt").write_text("0.3.0\n")
            # Only the APK parser is stubbed. Manifest signing and hashing are real.
            (android / "verify-apk.sh").write_text('[[ $1 == release && -f "$2" ]]\n')
            private = base / "fixture.key"
            public = base / "public.pem"
            subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt",
                            "rsa_keygen_bits:2048", "-out", private], check=True, stderr=subprocess.DEVNULL)
            subprocess.run(["openssl", "pkey", "-in", private, "-pubout", "-out", public], check=True)
            original = base / "original"
            original.mkdir()
            name = "Evercoin-0.3.0-android.apk"
            payload = b"offline-test"
            (original / name).write_bytes(payload)
            data = dict(platform="android", package="org.evercoin.mobile", version="0.3.0", code=30099,
                        channel="stable", revision=1, rollout=100, file=name, size=len(payload),
                        sha256=hashlib.sha256(payload).hexdigest())
            manifest = original / "update.json"
            manifest.write_text(json.dumps(data))
            subprocess.run(["openssl", "dgst", "-sha256", "-sign", private, "-out",
                            original / "update.json.sig", manifest], check=True)
            with patch.dict(os.environ, EVERCOIN_UPDATE_PUBLIC=str(public), EVERCOIN_UPDATE_KEY=str(private)):
                stopped = change(original, 0, root)
                resumed = change(stopped, 25, root)
                for folder, revision, share in [(original, 1, 100), (stopped, 2, 0), (resumed, 3, 25)]:
                    self.assertEqual((folder / name).read_bytes(), payload)
                    self.assertEqual(json.loads((folder / "update.json").read_text()),
                                     dict(data, revision=revision, rollout=share))
                with self.assertRaises(FileExistsError):
                    change(original, 10, root)
                with self.assertRaises(ValueError):
                    change(resumed, 101, root)
                (resumed / name).write_bytes(b"OFFLINE-TEST")
                with self.assertRaises(ValueError):
                    change(resumed, 100, root)


if __name__ == "__main__":
    unittest.main()

"""Offline regression tests for versioning and mobile API compatibility."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class MobileBuildTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.shared = self.root / 'shared'
        source = Path(__file__).resolve().parent
        for path in ['mobile.py', 'openapi.json', 'icons.json', 'design-tokens/tokens.json', 'strings/ru.json', 'strings/en.json']:
            (self.shared / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source / path, self.shared / path)
        # Иконки генератор сверяет со списком веба
        web = self.root / 'apps/web/src'
        web.mkdir(parents=True)
        shutil.copyfile(source.parent / 'apps/web/src/data.ts', web / 'data.ts')

    def generate(self, version):
        (self.shared / 'mobile-version.txt').write_text(version)
        return subprocess.run([sys.executable, 'shared/mobile.py'], cwd=self.root, capture_output=True, text=True)

    def test_upgrade_order(self):
        for version, code in [('0.2.0-beta.1', 20001), ('0.2.0-beta.98', 20098), ('0.2.0', 20099),
                              ('0.2.1-beta.1', 20101), ('0.2.1', 20199), ('1.2.3', 1020399)]:
            with self.subTest(version=version):
                run = self.generate(version)
                self.assertEqual(run.returncode, 0, run.stderr)
                android = (self.root / 'apps/android/version.properties').read_text()
                ios = (self.root / 'apps/ios/Version.xcconfig').read_text()
                self.assertIn(f'versionName={version}\n', android)
                self.assertIn(f'versionCode={code}\n', android)
                self.assertIn(f'MARKETING_VERSION = {version.split("-")[0]}\n', ios)
                self.assertIn(f'CURRENT_PROJECT_VERSION = {code}\n', ios)

    def test_invalid_versions(self):
        for version in ['0.2.0-beta.99', '1.100.0', '0.03.0', '9999.0.0']:
            with self.subTest(version=version):
                self.assertNotEqual(self.generate(version).returncode, 0)

    def test_missing_api(self):
        spec = self.shared / 'openapi.json'
        api = json.loads(spec.read_text())
        del api['paths']['/api/v1/auth/register']['post']
        spec.write_text(json.dumps(api))
        self.assertIn('Missing mobile API', self.generate('0.2.0').stderr)


if __name__ == '__main__':
    unittest.main()

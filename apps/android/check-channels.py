"""Inspect merger output so dependencies cannot silently add the site installer to Play."""
from pathlib import Path
from xml.etree import ElementTree

android = Path(__file__).resolve().parent
ns = "{http://schemas.android.com/apk/res/android}"
base = "org.evercoin.mobile"
version = dict(line.split("=", 1) for line in (android / "version.properties").read_text().splitlines())


def check(ok, message):
    if not ok:
        raise SystemExit(message)


for channel, suffix in [("debug", ".debug"), ("release", ""), ("play", ".play")]:
    folder = android / "app/build/intermediates/merged_manifest" / channel
    path = folder / f"process{channel.title()}MainManifest" / "AndroidManifest.xml"
    check(path.is_file(), f"Run :app:process{channel.title()}MainManifest first")
    root = ElementTree.parse(path).getroot()
    app = root.find("application")
    check(root.get("package") == base + suffix, f"{channel} package mismatch")
    check(root.get(ns + "versionCode") == version["versionCode"], f"{channel} build mismatch")
    name = version["versionName"] + ("-debug" if channel == "debug" else "")
    check(root.get(ns + "versionName") == name, f"{channel} version mismatch")
    check(app is not None and app.get(ns + "allowBackup") == "false" and
          app.get(ns + "usesCleartextTraffic") == "false", f"{channel} transport or backup settings changed")
    site = channel == "release"
    installer = [p for p in root if p.tag.startswith("uses-permission")
                 and p.get(ns + "name") == "android.permission.REQUEST_INSTALL_PACKAGES"]
    receivers = [p for p in app.findall("receiver") if p.get(ns + "name") == base + ".UpdateReceiver"]
    providers = [p for p in app.findall("provider") if p.get(ns + "authorities", "").endswith(".updates")]
    check(all(len(group) == int(site) for group in [installer, receivers, providers]),
          f"Unexpected installer configuration for {channel}")
    if site:
        provider = providers[0]
        check(all(p.get(ns + "exported") == "false" for p in receivers + providers), "Exported update component")
        check(provider.get(ns + "authorities") == base + ".updates" and
              provider.get(ns + "grantUriPermissions") == "true" and
              provider.get(ns + "name") == "androidx.core.content.FileProvider", "Unsafe update provider")
        meta = provider.find("meta-data")
        check(meta is not None and meta.get(ns + "resource") == "@xml/update_paths", "Unexpected paths")
        paths = ElementTree.parse(android / "app/src/release/res/xml/update_paths.xml").getroot()
        check(len(paths) == 1 and paths[0].tag == "cache-path" and paths[0].get("path") == "install/",
              "Provider must expose only the installer cache")
    print(channel, root.get("package"), name, "verified")

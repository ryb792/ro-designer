"""Collect license notices for the frontend bundle and Windows release."""

import argparse
from importlib import metadata
import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "frontend"
NOTICE_PREFIXES = ("LICENSE", "LICENCE", "COPYING", "NOTICE", "AUTHORS")


def is_notice(path):
    return path.name.upper().startswith(NOTICE_PREFIXES) and path.suffix.lower() != ".py"


def add_notice(notices, label, path):
    try:
        content = path.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError:
        content = path.read_text(encoding="cp1252")
    notices.setdefault(content.strip(), []).append(label)


def collect_frontend(notices):
    lock = json.loads((FRONTEND / "package-lock.json").read_text(encoding="utf-8"))
    for location, package in sorted(lock["packages"].items()):
        if not location or package.get("dev"):
            continue
        folder = FRONTEND / location
        manifest = folder / "package.json"
        if not manifest.is_file():
            if package.get("optional"):
                continue
            raise SystemExit(f"Missing {location}. Run npm ci --prefix frontend first.")
        installed = json.loads(manifest.read_text(encoding="utf-8"))
        version = installed["version"]
        if version != package.get("version"):
            raise SystemExit(f"Wrong version for {location}. Run npm ci --prefix frontend again.")
        files = sorted(file for file in folder.iterdir() if file.is_file() and is_notice(file))
        if not files:
            raise SystemExit(f"No license notice found for {installed['name']} {version}.")
        for file in files:
            add_notice(notices, f"npm {installed['name']} {version} / {file.name}", file)


def collect_python(notices):
    python_directory = Path(sys.base_prefix)
    license_file = next((python_directory / name for name in ("LICENSE.txt", "LICENSE", "LICENSE_PYTHON.txt")
                         if (python_directory / name).is_file()), None)
    if license_file is None:
        raise SystemExit("Python's installation license was not found.")
    add_notice(notices, f"Python {sys.version.split()[0]} / {license_file.name}", license_file)
    for package in sorted(metadata.distributions(), key=lambda item: item.metadata["Name"].lower()):
        for file in sorted(package.files or ()):
            if is_notice(file):
                installed = package.locate_file(file)
                if installed.is_file():
                    add_notice(notices, f"Python package {package.metadata['Name']} {package.version} / {file}",
                               installed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-only", action="store_true", help="write the checked-in frontend notices")
    options = parser.parse_args()
    notices = {}
    collect_frontend(notices)
    if not options.frontend_only:
        collect_python(notices)

    destination = ROOT / ("docs/frontend-notices.txt" if options.frontend_only else "dist/THIRD-PARTY-NOTICES.txt")
    destination.parent.mkdir(exist_ok=True)
    title = "RO Designer third-party license notices"
    if not options.frontend_only:
        title += "\nIncludes notices from the Windows build environment."
    sections = ["\n".join(labels) + "\n\n" + content for content, labels in notices.items()]
    destination.write_text(title + "\n\n" + ("\n\n" + "=" * 72 + "\n\n").join(sections) + "\n",
                           encoding="utf-8", newline="\n")
    print(destination.relative_to(ROOT))


if __name__ == "__main__":
    main()

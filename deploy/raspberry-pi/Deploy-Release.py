"""Install a staged StationView release, preserving data and rolling back failed startup."""
from contextlib import closing
import argparse
import json
import os
import pathlib
import re
import shutil
import sqlite3
import ssl
import subprocess
import tarfile
import time
import urllib.request


def run(*arguments):
    """Run a service-management command without invoking a shell."""
    return subprocess.run(arguments, check=True, text=True, capture_output=True).stdout.strip()


def rewrite_launcher(text, previous, target):
    """Change only the existing release selection, retaining ports and environment."""
    pattern = re.compile(r"""(?m)^cd[ \t]+(["']?)(releases/[^"'\r\n]+)\1[ \t]*$""")
    matches = list(pattern.finditer(text))
    if len(matches) != 1 or matches[0].group(2) != previous:
        raise ValueError("The launcher does not select the expected active release")
    return pattern.sub(lambda _: 'cd "' + target + '"', text)


def extract_package(package, destination):
    """Extract regular files and directories only, with no paths outside the release."""
    destination.mkdir()
    with tarfile.open(package, "r:gz") as archive:
        for member in archive:
            target = (destination / member.name).resolve()
            if target != destination and destination not in target.parents:
                raise ValueError("Package contains an invalid path")
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif member.isfile():
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(member) as source, target.open("wb") as output:
                    shutil.copyfileobj(source, output)
                target.chmod(member.mode & 0o777)
            else:
                raise ValueError("Package contains an unsupported link or special file")


def replace_launcher(path, text):
    """Commit a complete launcher atomically, retaining its executable permissions."""
    temporary = path.with_name(path.name + ".pending")
    temporary.write_text(text, encoding="utf-8")
    temporary.chmod(path.stat().st_mode & 0o777)
    os.replace(temporary, path)


def check_health(root, release_id, secure):
    """Check the current-reading endpoint and the exact deployed release marker."""
    urls = ["http://127.0.0.1:9000"]
    context = None
    if secure:
        context = ssl.create_default_context(cafile=str(root / "stationview-local-ca.crt"))
        urls.append("https://localhost:9043")
    for _ in range(30):
        try:
            for base in urls:
                with urllib.request.urlopen(base + "/api/weather/current", timeout=3, context=context) as response:
                    data = json.load(response)
                    if "stationModel" not in data:
                        raise ValueError("Invalid dashboard response")
                with urllib.request.urlopen(base + "/deployment.json", timeout=3, context=context) as response:
                    if json.load(response)["releaseId"] != release_id:
                        raise ValueError("Unexpected release marker")
            return
        except (OSError, ValueError, KeyError):
            time.sleep(1)
    raise RuntimeError("The new release failed its HTTP/HTTPS health checks")


def activate(root, release_id, package, previous, service="stationview", manage=run, health=check_health):
    """Stage a complete release, back up the live database, then switch with rollback."""
    root, previous, package = root.resolve(), previous.resolve(), package.resolve()
    release = root / "releases" / release_id
    if previous.parent != root / "releases" or not previous.is_dir():
        raise ValueError("Active release is outside the expected release directory")
    if package.parent != root / "staging" or not package.is_file():
        raise ValueError("Package is outside the expected staging directory")
    launcher = root / "start.sh"
    original = launcher.read_text(encoding="utf-8")
    updated = rewrite_launcher(original, previous.relative_to(root).as_posix(), release.relative_to(root).as_posix())
    if release.exists():
        raise ValueError("The release ID already exists")
    secure = pathlib.Path("/etc/systemd/system/" + service + ".service.d/https.conf").exists()
    if secure and not (root / "stationview-local-ca.crt").is_file():
        raise ValueError("The HTTPS verification certificate is missing")
    extract_package(package, release)
    for name in ("MJCS.StationView.Web.dll", "MJCS.StationView.Web.runtimeconfig.json",
                 "MJCS.StationView.Web.deps.json", "wwwroot/index.html", "wwwroot/deployment.json"):
        if not (release / name).is_file():
            raise ValueError("The published package is incomplete")
    marker = json.loads((release / "wwwroot/deployment.json").read_text(encoding="utf-8-sig"))
    if marker["releaseId"] != release_id:
        raise ValueError("The package release ID does not match")
    backup = root / "rollback" / release_id
    backup.mkdir(parents=True)
    shutil.copy2(launcher, backup / "start.sh")
    database = root / "data/weather.sqlite"
    if not database.is_file():
        raise ValueError("The persistent weather database is missing")
    # Use SQLite's online backup API; copying a live database could lose WAL content.
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=30)) as source, source:
        with closing(sqlite3.connect(backup / "weather.sqlite")) as target, target:
            source.backup(target)
    try:
        manage("sudo", "-n", "systemctl", "stop", service)
        replace_launcher(launcher, updated)
        manage("sudo", "-n", "systemctl", "start", service)
        health(root, release_id, secure)
        manage("systemctl", "is-active", "--quiet", service)
    except Exception:
        replace_launcher(launcher, original)
        manage("sudo", "-n", "systemctl", "restart", service)
        # Preserve the failed release and database backup for inspection.
        raise RuntimeError("Deployment failed; restored and restarted the previous release") from None
    return {"status": "deployed", "release": str(release), "rollback": str(backup),
            "http": "http://localhost:9000", "https_verified": secure}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=pathlib.Path)
    parser.add_argument("--release", required=True)
    parser.add_argument("--service", default="stationview")
    args = parser.parse_args()
    if not re.fullmatch(r"stationview-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}", args.release):
        parser.error("Invalid release ID")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.@-]*", args.service):
        parser.error("Invalid service name")
    run("sudo", "-n", "true")
    pid = int(run("systemctl", "show", args.service, "-p", "MainPID", "--value"))
    previous = pathlib.Path("/proc/" + str(pid) + "/cwd").resolve()
    result = activate(args.root, args.release, args.root / "staging" / (args.release + ".tar.gz"),
                      previous, args.service)
    print(json.dumps(result))


if __name__ == "__main__":
    main()

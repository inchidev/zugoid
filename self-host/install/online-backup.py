"""Build a private, stable view for tar/restic on the managed workerd volume."""
import ctypes
import json
import os
import re
import shutil
import sqlite3
import stat
import struct
import sys
import tempfile
import time
from contextlib import ExitStack, closing
from pathlib import Path

LIVE = Path("/live")
VIEW = LIVE / ".zugoid-snapshot" / "workerd-data"


def regular(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(f"Unexpected file type at {path}")
    return info


def pin(src, dst):
    os.link(src, dst, follow_symlinks=False)
    regular(dst)


def read_transaction(stack, path):
    regular(path)
    db = stack.enter_context(closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)))
    db.execute("BEGIN")
    db.execute("SELECT count(*) FROM sqlite_schema").fetchone()
    return db


def save_database(db, path, destination=VIEW):
    # Pin one WAL read transaction so a busy writer cannot restart the backup
    # forever. Close it before checking the copy or reading any large files.
    deadline = time.monotonic() + 30

    def progress(status, remaining, total):
        nonlocal deadline
        if status == sqlite3.SQLITE_OK:
            deadline = time.monotonic() + 30
        elif status != sqlite3.SQLITE_DONE and time.monotonic() > deadline:
            raise TimeoutError(f"Busy database at {path}")

    target = destination / path.relative_to(LIVE)
    target.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(target)) as copy:
        db.backup(copy, pages=256, progress=progress)
        db.close()
        if copy.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
            raise ValueError(f"Invalid SQLite snapshot at {path}")
        if path.parent == LIVE / "kv/KVNamespace" and path.name != "metadata.sqlite":
            for (blob,) in copy.execute("SELECT DISTINCT blob FROM entries WHERE blob IS NOT NULL"):
                if not re.fullmatch(r"[0-9a-f]+/b/[0-9a-f]+", blob):
                    raise ValueError("Unknown workerd KV blob format")
                dst = VIEW / "kv/blobs" / blob
                dst.parent.mkdir(parents=True, exist_ok=True)
                pin(LIVE / "kv/blobs" / blob, dst)


def watch(paths):
    # Replay changes to the flat directories while the initial scan runs.
    # Never publish a partial view if the kernel loses an event.
    libc = ctypes.CDLL(None, use_errno=True)
    fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
    if fd < 0:
        raise OSError(ctypes.get_errno(), "inotify_init1")
    dirs = {}
    for path in paths:
        # CLOSE_WRITE, MOVED_FROM/TO, CREATE, DELETE, DELETE_SELF, MOVE_SELF
        wd = libc.inotify_add_watch(fd, os.fsencode(path), 0xFC8)
        if wd < 0:
            raise OSError(ctypes.get_errno(), f"Cannot monitor {path}")
        dirs[wd] = path

    def changes():
        while True:
            try:
                events = os.read(fd, 65536)
            except BlockingIOError:
                return
            offset = 0
            while offset < len(events):
                wd, mask, _, size = struct.unpack_from("iIII", events, offset)
                if wd not in dirs or mask & 0xFC00 or not size:
                    raise RuntimeError("R2 directory changed or event queue overflowed. Retry backup.")
                offset += 16
                name = os.fsdecode(events[offset:offset + size].rstrip(b"\0"))
                offset += size
                yield dirs[wd] / name

    return fd, changes


def mirror(path):
    dst = VIEW / path.relative_to(LIVE)
    dst.unlink(missing_ok=True)
    try:
        if path.parent.name == "uploads":
            regular(path)
            shutil.copy2(path, dst)
        else:
            # workerd publishes new object records and blob files by rename.
            pin(path, dst)
    except FileNotFoundError:
        pass  # Removed concurrently. A replacement also generates an event.


def capture_r2_and_d1():
    root = LIVE / "r2"
    folders = [root / name for name in ("objects", "uploads", "blobs")]
    # An unused binding may have no directories yet.
    paths = [path for path in folders if path.exists()]
    if root.is_symlink() or any(path.is_symlink() for path in folders):
        raise ValueError("Unexpected R2 directory link")
    fd, changes = watch(paths)
    dirty = set()
    for directory in paths:
        (VIEW / directory.relative_to(LIVE)).mkdir(parents=True, exist_ok=True)
        with os.scandir(directory) as entries:
            for i, entry in enumerate(entries):
                mirror(Path(entry.path))
                if i % 1024 == 0:
                    dirty.update(changes())

    # Anchor the D1 catalogue between two drains. If any R2 file changed
    # while we opened it, replay those names and take a new read transaction.
    for _ in range(100):
        dirty.update(changes())
        for path in dirty:
            mirror(path)
        with ExitStack() as stack:
            databases = [(read_transaction(stack, p), p) for p in d1_paths()]
            dirty = set(changes())
            if dirty:
                continue
            if any(p.exists() and p not in paths for p in folders):
                raise RuntimeError("R2 initialized during capture. Retry backup.")
            os.close(fd)
            for db, path in databases:
                save_database(db, path)
            return
    raise RuntimeError("R2 is changing too quickly to capture. Retry backup.")


def validate_r2():
    root = VIEW / "r2"
    for folder in ("objects", "uploads"):
        if not (root / folder).exists():
            continue
        for entry in os.scandir(root / folder):
            path = Path(entry.path)
            record = json.loads(path.read_bytes())
            if folder == "objects":
                refs = record["blobs"]
                if sum(size for _, size in refs) != record["size"]:
                    raise ValueError(f"Invalid object size at {path}")
            else:
                refs = [(blob, size) for _, size, blob in record["parts"].values()]
            for blob, size in refs:
                if not re.fullmatch(r"[0-9a-f]{32}", blob) or regular(root / "blobs" / blob).st_size != size:
                    raise ValueError(f"Invalid blob at {path}")


def d1_paths():
    paths = list((LIVE / "d1/D1Database").glob("*.sqlite"))
    if not any(p.name != "metadata.sqlite" for p in paths):
        raise ValueError("Missing workerd D1 database")
    return paths


def exchange(left, right):
    # Linux renameat2(RENAME_EXCHANGE) on the same Docker volume. Both paths
    # survive a failed exchange and the live D1 directory is never absent.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(-100, os.fsencode(left), -100, os.fsencode(right), 2) != 0:
        raise OSError(ctypes.get_errno(), f"Cannot exchange {left} and {right}")


def before_migration(version):
    # The archive may predate the last request. A WAL reader at cutover
    # preserves those commits while the candidate runs its migrations.
    for path in d1_paths():
        with ExitStack() as stack:
            db = read_transaction(stack, path)
            if db.execute("PRAGMA journal_mode").fetchone() != ("wal",):
                raise ValueError("Online migration rollback requires D1 in WAL mode")
    with tempfile.TemporaryDirectory(dir=LIVE, prefix=".probe-") as tmp:
        left, right = Path(tmp) / "left", Path(tmp) / "right"
        left.mkdir()
        right.mkdir()
        exchange(left, right)
    print("ready", flush=True)
    if sys.stdin.readline().strip() != "pin":
        return
    with ExitStack() as stack:
        if (LIVE / ".zugoid-version").read_text().strip() != version:
            raise ValueError("Volume version changed during backup")
        readers = [(read_transaction(stack, path), path) for path in d1_paths()]
        print("pinned", flush=True)
        action = sys.stdin.readline().strip()
        if action == "commit":
            print("released", flush=True)
            return
        if action != "rollback":
            return
        # The candidate is now stopped. Materialize only on failure. Never
        # overwrite live data with a potentially older online archive.
        target = Path(tempfile.mkdtemp(dir=LIVE, prefix=".rollback-"))
        for db, path in readers:
            save_database(db, path, target)
        exchange(LIVE / "d1", target / "d1")
        shutil.rmtree(target)
    print("restored", flush=True)


def capture(version, scope):
    if scope == "full":
        # Keep gateway secrets out of the workerd volume.
        for key in ("caddy-data", "caddy-config"):
            shutil.copytree("/" + key, "/gateway/" + key, symlinks=True)
    # Use workerd's uid even when SQLite needs to create a WAL index.
    os.setgroups([])
    os.setgid(10001)
    os.setuid(10001)
    os.umask(0o077)
    regular(LIVE / ".zugoid-version")
    if (LIVE / ".zugoid-version").read_text().strip() != version:
        raise ValueError("Unexpected workerd volume version")
    if scope == "guard":
        return before_migration(version)
    VIEW.mkdir(parents=True)
    if scope == "core":
        shutil.copy2(LIVE / ".zugoid-version", VIEW / ".zugoid-version")
        for path in d1_paths():
            with ExitStack() as stack:
                save_database(read_transaction(stack, path), path)
        return
    capture_r2_and_d1()
    for directory, children, files in LIVE.walk(on_error=lambda error: sys.exit(str(error))):
        base = directory.relative_to(LIVE)
        for child in children[:]:
            path = base / child
            if (LIVE / path).is_symlink():
                raise ValueError(f"Unexpected link at {path}")
            if str(path) in (".zugoid-snapshot", "r2", "kv/blobs", "d1"):
                children.remove(child)
        for name in files:
            path = directory / name
            if name.endswith((".sqlite-wal", ".sqlite-shm", ".sqlite-journal")):
                continue
            if name.endswith(".sqlite"):
                with ExitStack() as stack:
                    save_database(read_transaction(stack, path), path)
            else:
                regular(path)
                (VIEW / base).mkdir(exist_ok=True, parents=True)
                shutil.copy2(path, VIEW / base / name)
    validate_r2()


capture(sys.argv[1], sys.argv[2])

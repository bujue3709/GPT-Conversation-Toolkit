"""Read-only paging for local Conversation Toolkit ZIPs. Never extract or execute entries."""
import argparse
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path


def require(ok, why):
    if not ok:
        raise ValueError(why)


def read(z, name, limit):
    entry = z.getinfo(name)
    require(entry.file_size <= limit, f"Oversized entry {name}")
    return z.read(entry)


def index(z):
    names = z.namelist()
    require(len(names) == len(set(names)), "Duplicate archive entries")
    data = json.loads(read(z, "Manifest.json", 32 << 20))
    require(data["schema"] == 2, "Export again using the full review edition")
    sections = data["review"]["sections"]
    require(0 < len(sections) <= 60000, "Invalid section count")
    actual = [n for n in names if n.startswith("Review-")]
    require([s["file"] for s in sections] == actual, "Section order or inventory mismatch")
    return data, sections


def audit(z, data, sections):
    counts = data["counts"]
    cursor = 0
    for branch, name, count in (("active", "Conversation.md", counts["messages"]),
                                ("alternative", "Alternatives.md", counts["alternativeMessages"])):
        require(type(count) is int and count >= (branch == "active"), "Invalid message count")
        if not count:
            require(name not in z.namelist(), "Unindexed branch")
            continue
        last, more, parts = 0, False, 0
        with z.open(name) as whole:
            while cursor < len(sections):
                s = sections[cursor]
                if not s["file"].startswith("Review-" + branch + "-"):
                    break
                parts += 1
                require(s["file"] == f"Review-{branch}-{parts:04}.md", "Unexpected section name")
                require(s["continued"] is more and type(s["more"]) is bool and
                        s["first"] == last + (not more) and s["first"] <= s["last"] <= count,
                        "Message range gap or overlap")
                body = read(z, s["file"], 72000)
                require(body and body == whole.read(len(body)), f"Transcript mismatch at {cursor+1}")
                body.decode("utf8")
                cursor += 1
                last, more = s["last"], s["more"]
            require(last == count and not more and not whole.read(1), "Incomplete branch")
    require(cursor == len(sections), "Unexpected section")
    print(json.dumps(dict(sections=cursor, counts=counts, coverage=data.get("branchCoverage"),
                          integrity="Matched transcript bytes. Content review still required.")))


def show(z, sections, start, end):
    require(1 <= start <= end <= len(sections), "Outside section range")
    for i in range(start, end+1):
        s = sections[i-1]
        require(re.fullmatch(r"Review-(active|alternative)-[0-9]{4,5}\.md", s["file"]), "Bad entry")
        body = read(z, s["file"], 72000)
        digest = hashlib.sha256(body).hexdigest()[:12]
        print(f"[[BEGIN {i}/{len(sections)} {s['file']} messages {s['first']}-{s['last']}]]")
        print(body.decode("utf8"))
        print(f"[[END {i}/{len(sections)} {digest}]]")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip", type=Path)
    parser.add_argument("start", type=int, nargs="?")
    parser.add_argument("end", type=int, nargs="?")
    args = parser.parse_args()
    with zipfile.ZipFile(args.zip) as z:
        data, sections = index(z)
        if args.start is None:
            audit(z, data, sections)
        else:
            show(z, sections, args.start, args.start if args.end is None else args.end)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, zipfile.BadZipFile) as exc:
        sys.exit(f"Review stopped. {exc}")

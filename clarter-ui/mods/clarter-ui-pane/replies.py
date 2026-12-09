#!/usr/bin/env python3
# The replies of one Claude Code transcript, for the reply actions of the Clarter UI layout.
#   replies.py list <transcript>             JSON: [{index, prompt, text, uuid, at}] oldest first
#   replies.py find <transcript> <needle>    JSON: index of the last reply containing needle, or null
#   replies.py fork <transcript> <index>     copies the transcript up to that reply under a new
#                                            session id; JSON: {session, account, cwd}
# A reply is what the main agent wrote between one typed prompt and the next; its text is the
# last message (the answer), the progress notes before it only count for find. Python 3, stdlib.
import json, os, re, sys, uuid


def entries(path):
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f):
            try:
                yield n, json.loads(line)
            except ValueError:
                continue


def prompt_text(d):
    if d.get("type") != "user" or d.get("isSidechain") or d.get("isMeta"):
        return None
    content = (d.get("message") or {}).get("content")
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        if any(b.get("type") == "tool_result" for b in content if isinstance(b, dict)):
            return None
        text = "\n".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
    else:
        return None
    # Slash-command echoes and local command output are not something the person typed.
    if text.lstrip().startswith(("<command-", "<local-command", "<bash-", "<system-reminder>")):
        return None
    return text.strip() or None


def replies(path):
    out, cur = [], None
    for n, d in entries(path):
        p = prompt_text(d)
        if p is not None:
            cur = {"prompt": p, "parts": [], "uuid": None, "line": None, "at": d.get("timestamp")}
            out.append(cur)
            continue
        if cur is None or d.get("type") != "assistant" or d.get("isSidechain"):
            continue
        content = (d.get("message") or {}).get("content")
        if isinstance(content, list):
            texts = [b["text"] for b in content if isinstance(b, dict) and b.get("type") == "text" and b.get("text", "").strip()]
            if texts:
                mid = (d.get("message") or {}).get("id")
                if mid != cur.get("mid"):
                    cur["final"], cur["mid"] = [], mid
                cur["final"] += texts
                cur["parts"] += texts
        cur["uuid"], cur["line"], cur["at"] = d.get("uuid"), n, d.get("timestamp") or cur["at"]
    result = []
    for r in out:
        if not r["parts"]:
            continue
        result.append({"index": len(result), "prompt": r["prompt"][:300], "text": "\n\n".join(p.strip() for p in r["final"]),
                       "all": "\n\n".join(p.strip() for p in r["parts"]),
                       "uuid": r["uuid"], "line": r["line"], "at": r["at"]})
    return result


def squash(s):
    return re.sub(r"[\s│|>*`_#-]+", "", s).lower()


def find(path, needle):
    key = squash(needle)
    if not key:
        return None
    # Terminal wrapping and markdown rendering differ from the source: compare without whitespace
    # and markup, and fall back to the first 40 characters for long selections.
    for probe in (key, key[:40]):
        for r in reversed(replies(path)):
            if probe in squash(r["all"]):
                return r["index"]
    return None


def account(path):
    m = re.search(r"/\.claude-([^/]+)/projects/", path)
    return m.group(1) if m else None


def fork(path, index):
    target = next((r for r in replies(path) if r["index"] == index), None)
    if not target:
        raise SystemExit(f"no reply {index}")
    new, cwd = str(uuid.uuid4()), None
    dest = os.path.join(os.path.dirname(path), new + ".jsonl")
    with open(path, encoding="utf-8") as src, open(dest, "w", encoding="utf-8") as out:
        for n, line in enumerate(src):
            if n > target["line"]:
                break
            try:
                d = json.loads(line)
            except ValueError:
                continue
            cwd = cwd or d.get("cwd")
            if "sessionId" in d:
                d["sessionId"] = new
            out.write(json.dumps(d, ensure_ascii=False) + "\n")
    return {"session": new, "account": account(path), "cwd": cwd}


def main(argv):
    cmd, path = argv[1], argv[2]
    if cmd == "list":
        res = [{k: r[k] for k in ("index", "prompt", "text", "uuid", "at")} for r in replies(path)]
    elif cmd == "find":
        res = find(path, sys.stdin.read() if argv[3] == "-" else argv[3])
    elif cmd == "fork":
        res = fork(path, int(argv[3]))
    else:
        raise SystemExit(f"unknown command {cmd}")
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv)

#!/usr/bin/env python3
# GitHub facts for the Clarter UI layout, through `gh` (Python 3, standard library):
#   github.py prs <owner/repo#n> ...   each PR's state, review, CI, conflicts, comments
#   github.py repo <folder>            the folder's GitHub URL, commits behind upstream
#   github.py involved <folder> [filter]   open PRs in that repo: involved (default), mine, review, all
#   github.py pull <folder>            git pull --ff-only there, then forget its cached state
#   github.py branches <owner/repo> <branch> ...   the PRs whose head is each branch, newest first
# Prints JSON. gh is asked at most every TTL seconds per question (cache in
# ~/.cache/clarter-ui), so the mods can poll freely.
import concurrent.futures, hashlib, json, os, re, subprocess, sys, time

CACHE = os.path.join(os.path.expanduser("~"), ".cache", "clarter-ui")
OPEN_TTL, DONE_TTL, REPO_TTL = 60, 3600, 60
FIELDS = "number,url,title,author,state,isDraft,reviewDecision,statusCheckRollup,mergeable,mergeStateStatus,autoMergeRequest,latestReviews,reviewRequests,comments,updatedAt"


def sh(args, cwd=None, timeout=20):
    try:
        r = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=timeout)
        return r.stdout if r.returncode == 0 else None
    except Exception:
        return None


def cached(key, ttl, compute):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, hashlib.sha1(key.encode()).hexdigest()[:16] + ".json")
    try:
        hit = json.load(open(path))
        if time.time() - hit["at"] < hit.get("ttl", ttl):
            return hit["value"]
    except Exception:
        pass
    value = compute()
    if value is not None:
        tmp = path + ".tmp"
        with open(tmp, "w") as f:
            json.dump({"at": time.time(), "ttl": ttl(value) if callable(ttl) else ttl, "value": value}, f)
        os.replace(tmp, path)
    return value


def ci_of(rollup):
    states = []
    for c in rollup or []:
        if c.get("__typename") == "StatusContext":
            states.append({"SUCCESS": "pass", "PENDING": "pending", "EXPECTED": "pending"}.get(c.get("state"), "fail"))
        elif c.get("status") != "COMPLETED":
            states.append("pending")
        else:
            states.append("pass" if c.get("conclusion") in ("SUCCESS", "NEUTRAL", "SKIPPED") else "fail")
    if not states:
        return None
    return "fail" if "fail" in states else "pending" if "pending" in states else "pass"


def review_of(d):
    latest = [r for r in d.get("latestReviews") or [] if r.get("state") != "PENDING"]
    decision = d.get("reviewDecision")
    if decision == "APPROVED":
        return "approved"
    if decision == "CHANGES_REQUESTED" or any(r["state"] == "CHANGES_REQUESTED" for r in latest):
        return "changes-requested"
    if latest and latest[-1]["state"] == "DISMISSED":
        return "dismissed"
    if any(r["state"] == "COMMENTED" for r in latest):
        return "commented"
    if d.get("reviewRequests") or decision == "REVIEW_REQUIRED":
        return "review-pending"
    return None


# GitHub's own verdict: required reviews and checks pass, no conflict, branch not behind a strict base.
READY = ("CLEAN", "HAS_HOOKS")


def author_of(a):
    if not a or not a.get("login"):
        return None
    login = a["login"]
    return f"{a['name']} (@{login})" if a.get("name") and a["name"] != login else f"@{login}"


def shape(d):
    state = d["state"]
    lifecycle = "merged" if state == "MERGED" else "closed" if state == "CLOSED" else "draft" if d.get("isDraft") \
        else "queued" if d.get("autoMergeRequest") else "open"
    latest = [r for r in d.get("latestReviews") or [] if r.get("state") != "PENDING"]
    reviewers = {(r.get("author") or {}).get("login") for r in latest} | {
        (q.get("login") or q.get("name") or q.get("slug")) for q in d.get("reviewRequests") or []}
    reviewers.discard(None)
    submitted = [r.get("submittedAt") for r in latest if r.get("submittedAt")]
    ready = lifecycle == "open" and d.get("mergeStateStatus") in READY
    return {
        "number": d["number"], "url": d["url"], "title": d["title"], "lifecycle": lifecycle,
        "author": author_of(d.get("author")),
        "review": "ready" if ready else review_of(d), "ci": ci_of(d.get("statusCheckRollup")),
        "conflict": d.get("mergeable") == "CONFLICTING",
        "comments": len(d.get("comments") or []),
        "approvals": sum(1 for r in latest if r["state"] == "APPROVED"), "reviewers": len(reviewers),
        "updatedAt": d.get("updatedAt"), "lastReviewAt": max(submitted) if submitted else None,
    }


def pr(key):
    repo, number = key.split("#")
    def compute():
        out = sh(["gh", "pr", "view", number, "--repo", repo, "--json", FIELDS])
        return shape(json.loads(out)) if out else None
    return cached("pr.v3:" + key, lambda v: OPEN_TTL if v["lifecycle"] in ("open", "draft", "queued") else DONE_TTL, compute)


def slug_of(url):
    m = re.search(r"github\.com[:/]([\w.-]+/[\w.-]+?)(?:\.git)?/?$", url or "")
    return m.group(1) if m else None


def repo(folder):
    def compute():
        top = (sh(["git", "rev-parse", "--show-toplevel"], cwd=folder) or "").strip()
        if not top:
            return {}
        slug = slug_of((sh(["git", "remote", "get-url", "origin"], cwd=top) or "").strip())
        behind = (sh(["git", "rev-list", "--count", "HEAD..@{u}"], cwd=top) or "").strip()
        return {"root": top, "slug": slug, "url": f"https://github.com/{slug}" if slug else None,
                "behind": int(behind) if behind.isdigit() else 0}
    return cached("repo:" + folder, REPO_TTL, compute)


FILTERS = {
    "involved": (["--search", "involves:@me"], 30),
    "mine": (["--author", "@me"], 30),
    "review": (["--search", "review:required draft:false"], 50),
    "all": ([], 50),
}


def involved(folder, name="involved"):
    info = repo(folder)
    slug = info.get("slug")
    name = name if name in FILTERS else "involved"
    if not slug:
        return {"repo": None, "filter": name, "prs": []}
    args, limit = FILTERS[name]
    def compute():
        out = sh(["gh", "pr", "list", "--repo", slug, *args, "--state", "open", "--limit", str(limit), "--json", FIELDS])
        return [shape(d) for d in json.loads(out)] if out else None
    return {"repo": slug.split("/")[-1], "url": info.get("url"), "filter": name,
            "prs": cached(f"prs.v3:{name}:{slug}", OPEN_TTL, compute) or []}


BRANCH_PR = "number url title state isDraft updatedAt reviewDecision mergeable mergeStateStatus author { login } comments { totalCount } " \
    "autoMergeRequest { enabledAt } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }"
ROLLUP = {"SUCCESS": "pass", "FAILURE": "fail", "ERROR": "fail", "PENDING": "pending", "EXPECTED": "pending"}
DECISION = {"APPROVED": "approved", "CHANGES_REQUESTED": "changes-requested", "REVIEW_REQUIRED": "review-pending"}


def branch_pr(d):
    state = d["state"]
    ready = state == "OPEN" and not d.get("isDraft") and not d.get("autoMergeRequest") and d.get("mergeStateStatus") in READY
    commits = (d.get("commits") or {}).get("nodes") or []
    rollup = ((commits[0].get("commit") or {}).get("statusCheckRollup") or {}) if commits else {}
    return {
        "number": d["number"], "url": d["url"], "title": d["title"],
        "lifecycle": "merged" if state == "MERGED" else "closed" if state == "CLOSED" else "draft" if d.get("isDraft")
        else "queued" if d.get("autoMergeRequest") else "open",
        "author": author_of(d.get("author")), "review": "ready" if ready else DECISION.get(d.get("reviewDecision")),
        "ci": ROLLUP.get(rollup.get("state")), "conflict": d.get("mergeable") == "CONFLICTING",
        "comments": (d.get("comments") or {}).get("totalCount", 0), "approvals": 0, "reviewers": 0,
        "updatedAt": d.get("updatedAt"),
    }


# One GraphQL request per 40 branches, each branch an alias, instead of one `gh pr list` per branch.
def branches(slug, names):
    owner, name = slug.split("/", 1)
    def compute():
        result = {}
        for i in range(0, len(names), 40):
            chunk = names[i:i + 40]
            fields = " ".join(f"b{j}: pullRequests(headRefName: {json.dumps(n)}, first: 10, orderBy: {{field: CREATED_AT, direction: DESC}}) {{ nodes {{ {BRANCH_PR} }} }}"
                              for j, n in enumerate(chunk))
            query = f"query {{ repository(owner: {json.dumps(owner)}, name: {json.dumps(name)}) {{ {fields} }} }}"
            out = sh(["gh", "api", "graphql", "-f", f"query={query}"], timeout=30)
            if not out:
                return None
            repo_data = (json.loads(out).get("data") or {}).get("repository") or {}
            for j, n in enumerate(chunk):
                prs = [branch_pr(d) for d in (repo_data.get(f"b{j}") or {}).get("nodes") or []]
                if prs:
                    result[n] = prs
        return result
    return cached("branches.v2:" + slug + ":" + "\0".join(sorted(names)), OPEN_TTL, compute) or {}


def pull(folder):
    top = (sh(["git", "rev-parse", "--show-toplevel"], cwd=folder) or "").strip()
    try:
        r = subprocess.run(["git", "pull", "--ff-only"], cwd=top or folder, capture_output=True, text=True, timeout=120,
                           env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    except Exception as e:
        return {"ok": False, "output": str(e)}
    for name in os.listdir(CACHE) if os.path.isdir(CACHE) else []:
        path = os.path.join(CACHE, name)
        try:
            if (json.load(open(path)).get("value") or {}).get("root") == top:
                os.remove(path)
        except Exception:
            pass
    lines = [l for l in (r.stdout + r.stderr).strip().splitlines() if l.strip()]
    return {"ok": r.returncode == 0, "output": "\n".join(lines[-3:])}


def main():
    mode, args = sys.argv[1], sys.argv[2:]
    if mode == "prs":
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            result = dict(zip(args, pool.map(pr, args)))
    elif mode == "pull":
        result = pull(args[0])
    elif mode == "branches":
        result = branches(args[0], args[1:])
    elif mode == "repo":
        result = {f: repo(f) for f in args}
    else:
        result = involved(args[0], *args[1:2])
    json.dump(result, sys.stdout, separators=(",", ":"))


main()

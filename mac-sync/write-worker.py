#!/usr/bin/env python3
"""Mac mini worker for the Write paper editor (https://jobenilagan.com/write/).

1. Compiles papers: long-polls the papers-worker edge function, runs latexmk
   in a temp folder, sends back the PDF and the log.
2. Syncs Zotero: every 2 minutes asks papers-zotero which projects need refs.bib,
   exports those collections from the local Zotero app (local API, port 23119),
   and every 30 minutes uploads the list of libraries and collections.

Config: ~/.zotero-papers/write.key holds the bridge key (one line).
Runs under launchd (com.jilagan.write-worker), KeepAlive.
"""
import base64, json, os, shutil, subprocess, sys, tempfile, threading, time, urllib.request, urllib.error

BASE = "https://sdezvgwldlojltmbawil.supabase.co/functions/v1"
KEY = open(os.path.expanduser("~/.zotero-papers/write.key")).read().strip()
ZOTERO = "http://127.0.0.1:23119/api"
OWNER = "jbilagan@ateneo.edu"
os.environ["PATH"] = "/Library/TeX/texbin:/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")
CACHE = os.path.expanduser("~/.zotero-papers/cache")
os.makedirs(CACHE, exist_ok=True)


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


def call(fn, body=None, method="POST", timeout=40):
    req = urllib.request.Request(f"{BASE}/{fn}", method=method, headers={"x-bridge-key": KEY, "Content-Type": "application/json"},
                                 data=None if body is None else json.dumps(body).encode())
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"null")


def fetch(url, timeout=60):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return r.read()


def safe_join(root, rel):
    p = os.path.normpath(os.path.join(root, rel))
    if not p.startswith(root + os.sep):
        raise ValueError("bad path " + rel)
    return p


def compile_job(job):
    root = tempfile.mkdtemp(prefix="write-")
    try:
        for f in job["files"]:
            dest = safe_join(root, f["path"])
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            if "content" in f:
                open(dest, "w", encoding="utf-8").write(f["content"])
            else:
                cached = os.path.join(CACHE, f"{f['id']}-{f['updated_at'].replace(':', '')}")
                if not os.path.exists(cached):
                    open(cached, "wb").write(fetch(f["url"]))
                shutil.copyfile(cached, dest)
        main = job["main"]
        engine = {"xelatex": "-xelatex", "lualatex": "-lualatex"}.get(job["compiler"], "-pdf")
        cwd = os.path.dirname(safe_join(root, main)) or root
        try:
            p = subprocess.run(["latexmk", engine, "-interaction=nonstopmode", "-f", "-bibtex", os.path.basename(main)],
                               cwd=cwd, capture_output=True, timeout=150)
            out = p.stdout.decode("utf-8", "replace")[-20000:]
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "LaTeX ran longer than 150 seconds", "log": ""}
        logf = os.path.join(cwd, os.path.splitext(os.path.basename(main))[0] + ".log")
        texlog = open(logf, encoding="utf-8", errors="replace").read() if os.path.exists(logf) else out
        pdf = os.path.join(cwd, os.path.splitext(os.path.basename(main))[0] + ".pdf")
        if os.path.exists(pdf) and os.path.getsize(pdf) > 0:
            return {"ok": True, "pdf": base64.b64encode(open(pdf, "rb").read()).decode(), "log": texlog[-200000:]}
        return {"ok": False, "error": "LaTeX could not build the PDF", "log": (texlog + "\n" + out)[-200000:]}
    finally:
        shutil.rmtree(root, ignore_errors=True)


def compile_loop():
    info = {"tex": shutil.which("latexmk") is not None}
    while True:
        try:
            r = call("papers-worker", {"op": "next", "worker": "mac-mini", "info": info}, timeout=45)
            job = (r or {}).get("job")
            if not job:
                continue
            t = time.time()
            res = compile_job(job)
            res.update({"op": "result", "job_id": job["id"]})
            call("papers-worker", res, timeout=120)
            log("compiled", job["project_id"], "ok" if res["ok"] else "failed", f"{time.time() - t:.1f}s")
        except Exception as e:
            log("compile loop:", e)
            time.sleep(5)


def zotero_items(lib, coll, fmt):
    parts, start = [], 0
    while True:
        page = fetch(f"{ZOTERO}/{lib}/collections/{coll}/items/top?format={fmt}&limit=100&start={start}").decode("utf-8", "replace")
        if not page.strip():
            break
        parts.append(page.strip())
        if page.count("\n@") + (1 if page.lstrip().startswith("@") else 0) < 100:
            break
        start += 100
    return "% Generated from Zotero by the Mac mini sync. Do not edit by hand.\n\n" + "\n\n".join(parts) + "\n"


def zotero_libraries():
    libs = [{"id": "users/0", "name": "My Library", "collections": []}]
    for g in json.loads(fetch(f"{ZOTERO}/users/0/groups?limit=100")):
        libs.append({"id": f"groups/{g['id']}", "name": g.get("data", {}).get("name", str(g["id"])), "collections": []})
    for l in libs:
        start = 0
        while True:
            page = json.loads(fetch(f"{ZOTERO}/{l['id']}/collections?limit=100&start={start}"))
            for c in page:
                d = c.get("data", {})
                l["collections"].append({"key": c["key"], "name": d.get("name", c["key"]), "parent": d.get("parentCollection") or None})
            if len(page) < 100:
                break
            start += 100
    return libs


def ensure_zotero():
    try:
        fetch(f"{ZOTERO}/users/0/collections?limit=1", timeout=5)
        return True
    except Exception:
        subprocess.run(["open", "-g", "-j", "-a", "Zotero"])
        time.sleep(20)
        try:
            fetch(f"{ZOTERO}/users/0/collections?limit=1", timeout=5)
            return True
        except Exception:
            return False


def zotero_loop():
    last_libs = 0
    while True:
        try:
            due = call("papers-zotero", method="GET") or []
            if due or time.time() - last_libs > 1800:
                if ensure_zotero():
                    if time.time() - last_libs > 1800:
                        call("papers-zotero", {"kind": "libs", "owner_email": OWNER, "libraries": zotero_libraries()})
                        last_libs = time.time()
                    for p in due:
                        try:
                            bib = zotero_items(p["library"], p["collection"], p["format"])
                            call("papers-zotero", {"kind": "bib", "project_id": p["id"], "bib": bib})
                            log("zotero synced", p["id"])
                        except urllib.error.HTTPError as e:
                            call("papers-zotero", {"kind": "bib", "project_id": p["id"], "error": f"Zotero said {e.code} for that collection"})
                else:
                    for p in due:
                        call("papers-zotero", {"kind": "bib", "project_id": p["id"], "error": "Zotero is not running on the Mac mini"})
        except Exception as e:
            log("zotero loop:", e)
        time.sleep(120)


if __name__ == "__main__":
    log("write worker starting; latexmk:", shutil.which("latexmk"))
    threading.Thread(target=zotero_loop, daemon=True).start()
    compile_loop()

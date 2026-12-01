"""Local stand-in for the GitHub release list, for the rehearsal copy only. It serves the payloads in
FEED_JSON (re-read on every request) and logs every request. Usage: python3 -I feed.py PORT FEED_JSON LOG"""
import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
port, feed, logp = int(sys.argv[1]), sys.argv[2], sys.argv[3]
REPO = "/repos/khushal-jagota/headroom/"
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, code, body):
        b = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        with open(logp, "a") as f: f.write(f"{time.time():.3f} GET {self.path}\n")
        pubs = json.load(open(feed))
        path = self.path.split("?")[0]
        if path == REPO + "releases":
            return self.send(200, [{"draft": False, "prerelease": False, "tag_name": p["tag_name"], "target_commitish": p["payload"]["source_run"]["source_sha"],
                                    "published_at": p["published_at"], "assets": [{"id": p["proof_id"], "name": "publication.json"}, {"id": p["payload"]["artifact_id"], "name": "app.zip"}]} for p in pubs])
        for p in pubs:
            if path == REPO + f"releases/assets/{p['proof_id']}":
                return self.send(200, p["payload"])
        self.send(404, {"message": "Not Found"})
ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()

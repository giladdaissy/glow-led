#!/usr/bin/env python3
"""Tiny local server for the LED app.

- Serves the files in this folder at http://localhost:8000
- Accepts POST /log from the page and appends each line to page-log.txt,
  so the page's log can be read from the terminal.

Run:  python3 server.py
"""
import http.server
import os
import socketserver

PORT = 8000
ROOT = os.path.dirname(os.path.abspath(__file__))
LOG_FILE = os.path.join(ROOT, "page-log.txt")


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_POST(self):
        if self.path != "/log":
            self.send_error(404)
            return
        length = min(int(self.headers.get("Content-Length", 0)), 64 * 1024)
        text = self.rfile.read(length).decode("utf-8", "replace").rstrip("\n")
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(text + "\n")
        self.send_response(204)
        self.end_headers()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")  # always load the newest page
        super().end_headers()

    def log_message(self, fmt, *args):
        if self.command == "POST":
            return  # keep the terminal quiet for log posts
        super().log_message(fmt, *args)


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    import socket
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))  # no data is sent; just picks the Wi-Fi address
        lan_ip = s.getsockname()[0]
        s.close()
    except OSError:
        lan_ip = "?"
    # 0.0.0.0 = reachable from other devices on your home Wi-Fi (e.g. the iPhone in Bluefy)
    with Server(("0.0.0.0", PORT), Handler) as httpd:
        print(f"Serving on http://localhost:{PORT}  and  http://{lan_ip}:{PORT}  (page log -> {LOG_FILE})", flush=True)
        httpd.serve_forever()

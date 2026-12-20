"""Exercise both production proxy templates on loopback, using disposable certs."""
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import http.client
import json
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "deploy/site-gateway"))
import gateway as gw

caddy, openssl, portfolio = sys.argv[1:4]
addr = "127.0.0.1"


def free():
    with socket.socket() as s:
        s.bind((addr, 0))
        return s.getsockname()[1]


class Echo(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        if any(self.headers.get(h) for h in ("CF-Connecting-IP", "X-Real-IP", "X-Site-Client", "Forwarded")):
            self.send_header("X-Test-Untrusted-Header", "present")
        self.end_headers()
        self.wfile.write(json.dumps([self.path, self.headers.get("X-Forwarded-For"),
                                     self.headers.get("X-Forwarded-Proto")]).encode())


def request(name, path, port, cf="203.0.113.10"):
    ctx = ssl.create_default_context(cafile=str(tmp / "local.pem"))
    raw = socket.create_connection((addr, port), timeout=5)
    conn = http.client.HTTPSConnection(name, port, context=ctx, timeout=5)
    conn.sock = ctx.wrap_socket(raw, server_hostname=name)
    conn.request("GET", path, headers={"CF-Connecting-IP": cf, "X-Site-Client": "fake",
                                       "X-Forwarded-For": "192.0.2.252", "X-Real-IP": "fake",
                                       "Forwarded": "for=192.0.2.252"})
    response = conn.getresponse()
    if name != "new.example.test":
        assert not response.getheader("X-Test-Untrusted-Header")
    data = response.read()
    conn.close()
    return response, data


def run(tmp, backend):
    admin, edge, wx, photo = [free() for _ in range(4)]
    env = dict(os.environ, APPDATA=str(tmp), XDG_DATA_HOME=str(tmp),
               XDG_CONFIG_HOME=str(tmp), DEPLOYMENT_ID="a"*32)
    subprocess.run([openssl,"req","-newkey","rsa:2048","-nodes","-x509","-days","1",
                    "-subj","/CN=wx.example.test","-addext",
                    "subjectAltName=DNS:wx.example.test,DNS:photos.example.test,DNS:new.example.test",
                    "-out","local.pem","-keyout","local.key"], cwd=tmp, check=True, stderr=subprocess.DEVNULL)
    policy = (gw.SOURCE/"cloudflare.caddy").read_text()
    (tmp/"cloudflare.caddy").write_text(policy)
    config = tmp/"Caddyfile"
    sites = dict(weather=dict(domain="wx.example.test", port=8080),
                 portfolio=dict(domain="photos.example.test", port=8080))
    # Keep ingress rules, substitute local certificate and ports, disable ACME.
    def render(trust):
        cf = policy.replace("  servers {", f"  admin {addr}:{admin}\n  auto_https off\n  default_bind {addr}\n  servers {{")
        if trust:
            cf = cf.replace("static 173.", "static 127.0.0.1/32 173.").replace("not remote_ip 173.", "not remote_ip 127.0.0.1/32 173.")
        s = gw.render(sites).decode().replace("import cloudflare.caddy", cf)
        s = s.replace("tls /etc/caddy/"+"a"*64+".pem /etc/caddy/"+"a"*64+".key", "tls local.pem local.key")
        for name in ["wx", "photos", "new"]:
            host = name+".example.test"
            manual = any(site["domain"] == host and site.get("cert") for site in sites.values())
            s = s.replace(host+" {",f"https://{host}:{edge} {{" + ("" if manual else "\n  tls local.pem local.key"))
        s = s.replace("gw-weather:8080", f"{addr}:{wx}").replace("gw-portfolio:8080",f"{addr}:{photo}").replace("gw-blog:8080", f"{addr}:{backend}")
        for base, port in [(root, wx), (Path(portfolio), photo)]:
            h = (base / "deploy/Caddyfile.shared").read_text().replace(":8080 {",f"http://:{port} {{")
            for up in ["api:4000","web:3000","portfolio:4173"]:
                h = h.replace(up,f"{addr}:{backend}")
            s += "\n"+h+"\n"
        config.write_text(s)
    def call(action, expect=True):
        cmd = [caddy,action,"--config","Caddyfile"]
        if action == "reload":
            cmd += ["--address", f"{addr}:{admin}"]
        result = subprocess.run(cmd,cwd=tmp,env=env,capture_output=True,timeout=20)
        if expect != (result.returncode == 0):
            raise AssertionError(result.stderr.decode()[-850:])
    def check_photo(client=addr):
        r, data = request("photos.example.test","/api/site",edge)
        assert r.status==200 and r.getheader("X-Kosmo-Instance")=="a"*32, (r.status, data)
        assert json.loads(data)==["/api/site",client,"https"], data
    def check_weather(client="203.0.113.10"):
        r, data = request("wx.example.test","/api/service/health",edge)
        assert r.status==200 and json.loads(data)==["/health",client,"https"],(r.status,data)
        assert "no-store" in r.getheader("Cache-Control","")
        assert request("wx.example.test","/billing",edge)[0].status == 410
    for candidate in [gw.render({}), gw.render(sites),
                      (root/"deploy/Caddyfile.direct.template").read_bytes().replace(b"DOMAIN_PLACEHOLDER", b"wx.example.test"),
                      (Path(portfolio)/"deploy/Caddyfile").read_bytes().replace(b"{$DOMAIN}", b"photos.example.test"),
                      (Path(portfolio)/"deploy/Caddyfile.cloudflare").read_bytes()
                       .replace(b"{$DOMAIN}", b"photos.example.test").replace(b"/etc/caddy/cloudflare.caddy", b"cloudflare.caddy")
                       .replace(b"/etc/caddy/origin/origin.", b"local.")]:
        config.write_bytes(candidate)
        call("validate")
    render(False)
    call("validate")
    with (tmp/"server.log").open("wb") as log:
        proc = subprocess.Popen([caddy,"run","--config","Caddyfile"],cwd=tmp,env=env,stdout=log,stderr=log)
        try:
            for attempt in range(60):
                if proc.poll() is not None:
                    raise RuntimeError((tmp/"server.log").read_text()[-500:])
                try:
                    with socket.create_connection((addr,admin),timeout=.3):
                        break
                except OSError:
                    time.sleep(.1)
            check_photo()
            check_weather(addr)
            print("Both direct sites ignore spoofed proxy addresses")
            sites["portfolio"]["cert"] = "a"*64
            render(False)
            call("reload")
            assert request("photos.example.test","/api/site",edge)[0].status == 403
            render(True)
            call("reload")
            check_photo("203.0.113.10")
            check_weather(addr)
            del sites["portfolio"]["cert"]
            sites["weather"]["cert"] = "a"*64
            render(False)
            call("reload")
            check_photo()
            assert request("wx.example.test","/api/service/health",edge)[0].status==403
            print("Direct origin rejection and portfolio identity passed")
            render(True)
            call("reload")
            check_weather()
            check_photo()
            sites["blog"]=dict(domain="new.example.test", port=8080)
            render(True)
            call("reload")
            assert request("new.example.test","/blog",edge)[0].status==200
            print("Weather API, cache, forwarded IP and third site passed")
            config.write_text("bad { INVALID\n")
            call("reload", False)
            check_photo()
            check_weather()
            print("Invalid reload kept both live")
            del sites["weather"]
            render(True)
            call("reload")
            check_photo()
            assert request("new.example.test","/blog",edge)[0].status==200
            print("Removed weather while portfolio and third site stayed live")
            sites["weather"]=dict(domain="wx.example.test",port=8080,cert="a"*64)
            del sites["portfolio"]
            render(True)
            call("reload")
            check_weather()
            print("Restored weather and removed portfolio")
        finally:
            proc.terminate()
            proc.wait(timeout=10)


with tempfile.TemporaryDirectory() as d, ThreadingHTTPServer((addr,0),Echo) as server:
    tmp=Path(d)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        run(tmp, server.server_port)
    finally:
        server.shutdown()
        thread.join()

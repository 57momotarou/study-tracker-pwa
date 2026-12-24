"""Private, read-only HTTPS material sync on an explicitly selected home LAN."""
import base64
import hashlib
import hmac
import http.server
import ipaddress
import json
import os
import plistlib
import re
import secrets
import socket
import ssl
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

from create_material import MAX_PACKAGE, ENCRYPTED, FORMAT, build_bundle, encrypt_bundle, private_dir

PORT = 8766
PROTOCOL = "study-material-sync-v1"
HEX = re.compile(r"^[0-9a-f]{64}$")
SECRET = re.compile(r"^[A-Za-z0-9_-]{43}$")
REV = re.compile(r"^[0-9a-f]+-[0-9a-f]+$")
PRIVATE = tuple(ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))

def lan_ip(value):
    ip = ipaddress.IPv4Address(value)
    if not any(ip in network for network in PRIVATE):
        raise ValueError("自宅LANのプライベートIPv4アドレスを指定してください。")
    return str(ip)

def app_origin(value):
    u = urlsplit(value.strip())
    if u.scheme != "https" or not u.hostname or u.username or u.password or u.query or u.fragment or u.port not in (None, 443):
        raise ValueError("学習アプリのHTTPSのURLを入力してください。")
    # No wildcard, userinfo, IP literal, or arbitrary path in the CORS origin.
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", u.hostname) or "." not in u.hostname:
        raise ValueError("学習アプリのドメインを指定してください。")
    return "https://" + u.hostname

def derive(secret, purpose):
    if not isinstance(secret, str) or not SECRET.fullmatch(secret):
        raise ValueError("接続キーが正しくありません。")
    return hashlib.sha256(("study-material-sync-v1:" + purpose + ":" + secret).encode("ascii")).hexdigest()

def sync_dir():
    base = private_dir()
    root = base / "lan-sync"
    if root.is_symlink():
        raise ValueError("同期フォルダをリンク先に設定できません。")
    root.mkdir(mode=0o700, exist_ok=True)
    if root.resolve().parent != base:
        raise ValueError("同期フォルダが非公開保存先の外にあります。")
    return root

def packages_dir(root):
    folder = root / "packages"
    if folder.is_symlink():
        raise ValueError("資料フォルダをリンク先に設定できません。")
    folder.mkdir(exist_ok=True)
    if folder.resolve().parent != root.resolve():
        raise ValueError("資料フォルダが非公開保存先の外にあります。")
    return folder

def load_config(root=None):
    root = sync_dir() if root is None else root
    config = root / "connection.json"
    if not config.exists():
        return None
    cfg = json.loads(config.read_text(encoding="utf-8"))
    if (cfg.get("format") != PROTOCOL or not SECRET.fullmatch(cfg.get("secret", "")) or
            lan_ip(cfg["host"]) != cfg["host"] or app_origin(cfg["origin"]) != cfg["origin"]):
        raise ValueError("接続設定を確認してください。")
    return cfg

def atomic_write(path, data):
    temp = path.with_name("." + path.name + "-" + secrets.token_hex(8))
    try:
        with temp.open("xb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        if os.name != "nt":
            temp.chmod(0o600)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)

def generate_tls(root, host):
    """Local one-time CA. Its signing private key is never written to disk."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID
    now = datetime.now(timezone.utc)
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    server_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Study Tracker Local Sync " + secrets.token_hex(4))])
    server_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, host)])
    ip = ipaddress.IPv4Address(host)
    ca_cert = (x509.CertificateBuilder().subject_name(ca_name).issuer_name(ca_name)
        .public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(days=366))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(x509.KeyUsage(digital_signature=False, content_commitment=False, key_encipherment=False,
                    data_encipherment=False, key_agreement=False, key_cert_sign=True, crl_sign=True,
                    encipher_only=False, decipher_only=False), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
        .add_extension(x509.NameConstraints(permitted_subtrees=[x509.IPAddress(ipaddress.ip_network(host + "/32"))], excluded_subtrees=None), critical=True)
        .sign(ca_key, hashes.SHA256()))
    leaf = (x509.CertificateBuilder().subject_name(server_name).issuer_name(ca_name)
        .public_key(server_key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(days=365))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ip)]), critical=False)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=False, key_encipherment=True,
                    data_encipherment=False, key_agreement=False, key_cert_sign=False, crl_sign=False,
                    encipher_only=False, decipher_only=False), critical=True)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256()))
    der = ca_cert.public_bytes(serialization.Encoding.DER)
    atomic_write(root / "sync-trust.cer", der)
    profile_id = str(uuid.uuid4())
    profile = {"PayloadType": "Configuration", "PayloadVersion": 1,
               "PayloadIdentifier": "local.studytracker.sync." + profile_id,
               "PayloadUUID": profile_id, "PayloadDisplayName": "Study Tracker - PC Sync",
               "PayloadDescription": "Trust this locally generated certificate only for your own PC.",
               "PayloadRemovalDisallowed": False,
               "PayloadContent": [{"PayloadType": "com.apple.security.root", "PayloadVersion": 1,
                   "PayloadIdentifier": "local.studytracker.sync." + profile_id + ".ca",
                   "PayloadUUID": str(uuid.uuid4()), "PayloadDisplayName": ca_name.rfc4514_string(),
                   "PayloadCertificateFileName": "sync-trust.cer", "PayloadContent": der}]}
    atomic_write(root / "sync-trust.mobileconfig", plistlib.dumps(profile))
    atomic_write(root / "server.pem", leaf.public_bytes(serialization.Encoding.PEM))
    atomic_write(root / "server-key.pem", server_key.private_bytes(serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    return ca_cert.fingerprint(hashes.SHA256()).hex()

def setup(root, host, origin, previous=None):
    root.mkdir(parents=True, exist_ok=True)
    host = lan_ip(host)
    origin = app_origin(origin)
    # Address/certificate renewal does not rotate the pairing secret or orphan packages.
    cfg = {"format": PROTOCOL, "host": host, "origin": origin,
           "secret": previous["secret"] if previous else secrets.token_urlsafe(32)}
    fingerprint = generate_tls(root, host)
    atomic_write(root / "connection.json", json.dumps(cfg).encode("utf-8"))
    packages_dir(root)
    return cfg, fingerprint

def register_material(path, subject, title, cfg, progress=lambda _: None, root=None, kind="slide", generator=None):
    root = sync_dir() if root is None else root
    folder = packages_dir(root)
    kwargs = {"kind":kind}
    if generator is not None:
        kwargs["generator"] = generator
    bundle = build_bundle(path, subject, title, progress, **kwargs)
    # Replacing a v77 slide of the same subject retains its original ID.
    legacy_id = hashlib.sha256(base64.b64decode(bundle["pdf"])).hexdigest()
    legacy = folder / (legacy_id + ".mstudy")
    if kind == "slide" and legacy.exists():
        old = read_package(legacy, cfg)
        if old["subject"] == bundle["subject"] and old.get("kind","slide") == "slide":
            bundle["id"] = legacy_id
    progress("同期用に暗号化して保存しています…")
    data = encrypt_bundle(bundle, derive(cfg["secret"], "material"))
    output = folder / (bundle["id"] + ".mstudy")
    atomic_write(output, data)
    return output, len(bundle["questions"]), sum(not p["summary"] for p in bundle["pages"])

def read_package(path, cfg):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_PACKAGE:
        raise ValueError("資料ファイルを確認してください。")
    envelope = json.loads(path.read_bytes())
    if envelope.get("format") != ENCRYPTED or envelope.get("version") != 1:
        raise ValueError("暗号化資料ではありません。")
    salt = base64.b64decode(envelope["salt"], validate=True)
    nonce = base64.b64decode(envelope["nonce"], validate=True)
    if len(salt) != 16 or len(nonce) != 12:
        raise ValueError("暗号化形式が正しくありません。")
    key = hashlib.pbkdf2_hmac("sha256", derive(cfg["secret"], "material").encode(), salt, 600000, 32)
    bundle = json.loads(AESGCM(key).decrypt(nonce, base64.b64decode(envelope["ciphertext"], validate=True), (ENCRYPTED+"/1").encode()))
    if bundle.get("format") != FORMAT or bundle.get("version") != 1 or bundle.get("id") != path.stem:
        raise ValueError("資料の識別情報が一致しません。")
    if bundle.get("kind","slide") not in ("slide","summary"):
        raise ValueError("資料の種類を確認してください。")
    return bundle

def trash_dir(root):
    path = root / "trash"
    if path.is_symlink():
        raise ValueError("削除済み資料のフォルダを確認してください。")
    path.mkdir(exist_ok=True)
    return path

def remove_material(root, material_id):
    if not HEX.fullmatch(material_id):
        raise ValueError("資料の識別情報を確認してください。")
    path = packages_dir(root) / (material_id + ".mstudy")
    if path.is_symlink() or not path.is_file():
        raise ValueError("資料が見つかりません。")
    # Explicit deletion only. Retain encrypted contents outside the active catalog.
    os.replace(path, trash_dir(root) / path.name)

def deleted_ids(folder, active):
    trash = folder.parent / "trash"
    if trash.is_symlink():
        raise ValueError("削除済み資料のフォルダを確認してください。")
    if not trash.exists():
        return []
    ids = sorted(p.stem for p in trash.glob("*.mstudy")
                 if HEX.fullmatch(p.stem) and not p.is_symlink() and p.is_file()
                 and p.stem not in active and not (folder / p.name).exists())
    if len(ids) > 3000:
        raise ValueError("削除済み資料が多すぎます。")
    return ids

def revision(st):
    return f"{st.st_mtime_ns:x}-{st.st_size:x}"

def package_info(folder):
    result = []
    for p in sorted(folder.glob("*.mstudy")):
        if not HEX.fullmatch(p.stem) or p.is_symlink() or not p.is_file():
            continue
        st = p.stat()
        if 0 < st.st_size <= MAX_PACKAGE:
            result.append({"id": p.stem, "revision": revision(st), "size": st.st_size})
    if len(result) > 1000:
        raise ValueError("同期資料が1000件を超えています。PCの資料フォルダを整理してください。")
    return result

def make_handler(cfg, folder, allow_loopback=False):
    origin, auth = cfg["origin"], derive(cfg["secret"], "auth")
    host = cfg["host"]
    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.0"
        def log_message(self, *args):
            pass
        def setup(self):
            super().setup()
            self.connection.settimeout(25)
        def _ok_peer(self):
            if self.headers.get("Host") != f"{host}:{self.server.server_address[1]}":
                return False
            try:
                ip = ipaddress.IPv4Address(self.client_address[0])
                return (allow_loopback and ip.is_loopback) or any(ip in network for network in PRIVATE)
            except ValueError:
                return False
        def _ok_origin(self):
            return self._ok_peer() and self.headers.get("Origin") == origin
        def _diagnostic(self, message):
            # Fixed messages only, never raw headers, paths or credentials.
            print("接続確認:", message, flush=True)
        def _send(self, status, length=0, typ="application/json", cors=False):
            self.send_response(status)
            self.send_header("Content-Type", typ)
            self.send_header("Content-Length", str(length))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if cors:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Private-Network", "true")
            self.end_headers()
        def do_OPTIONS(self):
            if not self._ok_origin() or self.headers.get("Access-Control-Request-Method") != "GET":
                self._diagnostic("接続元または許可するアプリのURLが一致しません。"); self._send(403); return
            requested = {v.strip().lower() for v in self.headers.get("Access-Control-Request-Headers", "").split(",") if v.strip()}
            if requested - {"authorization"}:
                self._diagnostic("許可されていないリクエストです。"); self._send(403); return
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET")
            self.send_header("Access-Control-Allow-Headers", "Authorization")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Vary", "Origin, Access-Control-Request-Method, Access-Control-Request-Headers")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self._diagnostic("アプリからの接続要求を受信しました。")
        def do_GET(self):
            # A direct Safari navigation is the one unauthenticated endpoint.
            # It is constant plaintext and never reveals catalog, keys, IP or origin.
            if self.path == "/" and self._ok_peer() and self.headers.get("Origin") is None:
                data = "PC同期に到達しました。安全な通信が確立しました。学習アプリに戻り、接続キーを入力してください。".encode("utf-8")
                self._send(200, len(data), "text/plain; charset=utf-8")
                self.wfile.write(data)
                self._diagnostic("Safariなどからの直接接続を確認しました。")
                return
            if not self._ok_origin():
                self._diagnostic("接続元または許可するアプリのURLが一致しません。"); self._send(403); return
            if not hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + auth):
                self._diagnostic("接続キーが一致しません。"); self._send(401, cors=True); return
            if self.path == "/v1/catalog":
                try:
                    items = package_info(folder)
                    data = json.dumps({"format": PROTOCOL, "items": items, "deleted": deleted_ids(folder, {i["id"] for i in items})}, separators=(",", ":")).encode("ascii")
                    self._send(200, len(data), cors=True); self.wfile.write(data)
                    self._diagnostic("認証に成功しました。同期できます。")
                except (OSError, ValueError):
                    self._send(503, cors=True)
                return
            match = re.fullmatch(r"/v1/materials/([0-9a-f]{64})/([0-9a-f]+-[0-9a-f]+)", self.path)
            if not match:
                self._send(404, cors=True); return
            p = folder / (match[1] + ".mstudy")
            try:
                if p.is_symlink() or not p.is_file():
                    self._send(404, cors=True); return
                with p.open("rb") as f:
                    st = os.fstat(f.fileno())
                    if revision(st) != match[2] or not 0 < st.st_size <= MAX_PACKAGE:
                        self._send(409, cors=True); return
                    prefix = b'{"format":"my-study-tracker-materials-encrypted","version":1,"salt":'
                    if f.read(len(prefix)) != prefix:
                        self._send(409, cors=True); return
                    f.seek(0)
                    self._send(200, st.st_size, "application/octet-stream", cors=True)
                    while True:
                        chunk = f.read(128 * 1024)
                        if not chunk: break
                        self.wfile.write(chunk)
            except (OSError, ConnectionError):
                return
    return Handler

def make_server(cfg, root, port=PORT, testing=False):
    folder = packages_dir(root)
    host = "127.0.0.1" if testing else lan_ip(cfg["host"])
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(root / "server.pem", root / "server-key.pem")
    class LocalTLSServer(http.server.ThreadingHTTPServer):
        daemon_threads = True
        def handle_error(self, request, client_address):
            print("接続確認: 通信が中断されました。証明書の設定・Wi-Fiを確認してください。", flush=True)
        def get_request(self):
            conn, addr = super().get_request()
            try:
                conn.settimeout(25)
                return context.wrap_socket(conn, server_side=True, do_handshake_on_connect=False), addr
            except Exception:
                conn.close()
                raise
    return LocalTLSServer((host, port), make_handler(cfg, folder, testing))

def detect_host():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        try:
            sock.connect(("192.168.1.1", 9))
            return lan_ip(sock.getsockname()[0])
        except (OSError, ValueError):
            return ""

def main():
    root = sync_dir()
    cfg = load_config(root)
    if not cfg or "--setup" in sys.argv:
        print("自宅のWi-Fi専用です。公共Wi-Fi、ポート開放は使わないでください。")
        default = detect_host()
        host = input(f"PCのLAN IPv4 [{default}]: ").strip() or default
        origin = input("学習アプリのURL（HTTPS）: ").strip()
        cfg, fp = setup(root, host, origin, cfg)
        print("初回だけ iPhone にこのPCの公開証明書を安全な方法で転送してください。")
        print("公開証明書のみ:", root / "sync-trust.cer")
        print("証明書のSHA-256指紋:", fp)
        print("server-key.pem や connection.json は転送・公開しないでください。")
    print("\nアプリの「資料」→「PC同期」に入力（第三者には教えない）:")
    print("PCのIPv4:", cfg["host"])
    print("接続キー:", cfg["secret"])
    print("許可した学習アプリ:", cfg["origin"])
    print("iPhoneに移す公開証明書プロファイル:", root / "sync-trust.mobileconfig")
    print("iPhoneのSafariで接続確認:", f"https://{cfg['host']}:{PORT}/")
    print("証明書の警告が出たら進まず、公開証明書の設定を確認してください。")
    print("iPhoneの設定 → 一般 → 情報 → 証明書信頼設定で自分のPCの証明書を信頼してください。")
    print("このウィンドウを開いている間だけ同期します。終了は Ctrl+C。")
    with make_server(cfg, root) as server:
        print("待機中。Windowsファイアウォールは自宅のプライベートネットワークのみ許可してください。", flush=True)
        server.serve_forever()

if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except Exception as exc:
        print("同期を開始できません:", str(exc), file=sys.stderr)
        sys.exit(1)

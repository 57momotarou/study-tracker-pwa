import http.client
import json
import socket
import ssl
import sys
import tempfile
import threading
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1] / "tools"))
import sync_materials as sync
import create_material as m

with tempfile.TemporaryDirectory() as d:
    root = Path(d)
    cfg, fp = sync.setup(root, "192.168.1.20", "https://example.github.io/app/")
    assert sync.load_config(root)==cfg and len(fp)==64
    assert not (root/"root-key.pem").exists()
    secret=cfg["secret"]
    assert sync.derive(secret,"material")!=sync.derive(secret,"auth")
    bundle={"format":m.FORMAT,"version":1,"id":"a"*64,"title":"Synthetic test","subject":"Synthetic subject"}
    raw=m.encrypt_bundle(bundle,sync.derive(secret,"material"))
    assert b"Synthetic" not in raw
    p=root/"packages"/(bundle["id"]+".mstudy")
    sync.atomic_write(p,raw)
    assert sync.read_package(p,cfg)["subject"]=="Synthetic subject"
    # Unrecognized and plain files never appear as readable packages.
    (root/"packages"/"ignore.pdf").write_bytes(b"synthetic")
    plain=root/"packages"/("b"*64+".mstudy");plain.write_bytes(b"not encrypted")
    context=ssl.create_default_context(cadata=ssl.DER_cert_to_PEM_cert((root/"sync-trust.cer").read_bytes()))
    with sync.make_server(cfg,root,port=0,testing=True) as server:
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        port=server.server_address[1]
        origin=cfg["origin"]
        auth="Bearer "+sync.derive(secret,"auth")
        class TestConnection(http.client.HTTPSConnection):
            def connect(self):
                raw=socket.create_connection(("127.0.0.1",port),timeout=3)
                self.sock=context.wrap_socket(raw,server_hostname=cfg["host"])
        def request(method,path,headers):
            conn=TestConnection(cfg["host"],port,timeout=3)
            try:
                conn.request(method,path,headers=headers)
                res=conn.getresponse();return res.status,dict(res.getheaders()),res.read()
            finally:conn.close()
        h={"Origin":origin,"Authorization":auth}
        status,headers,body=request("GET","/",{})
        assert status==200 and "PC同期に到達しました" in body.decode()
        assert "Access-Control-Allow-Origin" not in headers and secret.encode() not in body and b"Synthetic" not in body
        assert request("GET","/",{"Origin":"https://wrong.example"})[0]==403
        assert request("GET","/",{"Host":"example.invalid"})[0]==403
        assert request("GET","/v1/catalog",{})[0]==403
        assert request("GET","/connection.json",{})[0]==403
        status, headers, body=request("GET","/v1/catalog",h)
        assert status==200 and headers["Access-Control-Allow-Origin"]==origin and headers["Cache-Control"]=="no-store"
        items=json.loads(body)["items"]
        item=next(x for x in items if x["id"]==bundle["id"])
        assert item["size"]==len(raw)
        path="/v1/materials/"+item["id"]+"/"+item["revision"]
        assert request("GET",path,h)[0]==200 and request("GET",path,h)[2]==raw
        assert request("GET",path,{"Origin":origin})[0]==401
        assert request("GET",path,{"Origin":"https://wrong.example","Authorization":auth})[0]==403
        assert request("GET","/v1/materials/../../../connection.json",h)[0]==404
        assert request("GET",path.replace(item["revision"],"0-0"),h)[0]==409
        invalid=next(x for x in items if x["id"]=="b"*64)
        assert request("GET","/v1/materials/"+invalid["id"]+"/"+invalid["revision"],h)[0]==409
        status, headers, _=request("OPTIONS","/v1/catalog",{"Origin":origin,"Access-Control-Request-Method":"GET","Access-Control-Request-Headers":"authorization"})
        assert status==204 and headers["Access-Control-Allow-Private-Network"]=="true"
        assert request("OPTIONS","/v1/catalog",{"Origin":"https://wrong.example","Access-Control-Request-Method":"GET"})[0]==403
        sync.remove_material(root,bundle["id"])
        assert (root/"trash"/p.name).read_bytes()==raw and not p.exists()
        data=json.loads(request("GET","/v1/catalog",h)[2])
        assert bundle["id"] in data["deleted"] and not any(i["id"]==bundle["id"] for i in data["items"])
        sync.atomic_write(p,raw)
        assert bundle["id"] not in json.loads(request("GET","/v1/catalog",h)[2])["deleted"]
        server.shutdown();thread.join()
    try: sync.lan_ip("8.8.8.8");raise AssertionError("public IP accepted")
    except ValueError: pass
    import fitz
    pdf=root/"synthetic.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((50,50),"Synthetic summary text")
        doc.save(pdf)
    def unexpected(*args):raise AssertionError("Summary must not invoke AI")
    summary, count, _=sync.register_material(pdf,"Synthetic subject","Summary",cfg,root=root,kind="summary",generator=unexpected)
    assert count==0 and sync.read_package(summary,cfg)["kind"]=="summary"
    sync.remove_material(root,summary.stem)
    assert summary.stem in sync.deleted_ids(root/"packages",set())
    print("PASS verified TLS, origin/host/auth gating, ciphertext-only transfer, revision checks, CORS")

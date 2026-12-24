"""Offline material archive. Only encrypted packages and authenticated IDs are exported."""
import hashlib
import hmac
import json
import os
import secrets
import struct
import time
from pathlib import Path

from sync_materials import (SECRET, atomic_write, deleted_ids, derive, load_config,
                            package_info, packages_dir, revision, sync_dir, trash_dir)
from create_material import MAX_PACKAGE

MAGIC = b"MSTUDY-BATCH-1\n"
FORMAT = "study-material-transfer-v1"
MAX_HEADER = 1024 * 1024
MAX_BATCH = 2 * 1024**3
PREFIX = b'{"format":"my-study-tracker-materials-encrypted","version":1,"salt":'

def load_library_config(root=None):
    """Use the previous pairing key if present, without creating certificates or a server."""
    root = sync_dir() if root is None else root
    path = root / "offline-key.json"
    if path.is_symlink():
        raise ValueError("取り込みキーの保存先を確認してください。")
    if path.exists():
        cfg = json.loads(path.read_text(encoding="utf-8"))
        if cfg.get("format") != FORMAT or not SECRET.fullmatch(cfg.get("secret","")):
            raise ValueError("取り込みキーの設定を確認してください。")
        return cfg
    previous = load_config(root)
    if not previous and (list(packages_dir(root).glob("*.mstudy")) or list(trash_dir(root).glob("*.mstudy"))):
        raise ValueError("以前の取り込みキーが見つかりません。元の接続設定を復元してください。")
    cfg = {"format":FORMAT,"secret":previous["secret"] if previous else secrets.token_urlsafe(32)}
    atomic_write(path,json.dumps(cfg).encode("utf-8"))
    return cfg

def package_digest(path, expected, target=None):
    if path.is_symlink() or not path.is_file():
        raise ValueError("資料が変更されています。再度書き出してください。")
    digest=hashlib.sha256()
    count=0
    with path.open("rb") as f:
        if revision(os.fstat(f.fileno())) != expected["revision"]:
            raise ValueError("資料が変更されています。再度書き出してください。")
        if f.read(len(PREFIX)) != PREFIX:
            raise ValueError("暗号化形式の違う資料があるため、書き出しを中止しました。")
        f.seek(0)
        while True:
            chunk=f.read(256*1024)
            if not chunk:break
            digest.update(chunk);count+=len(chunk)
            if count>expected["size"] or count>MAX_PACKAGE:
                raise ValueError("資料サイズが変わりました。")
            if target is not None:target.write(chunk)
        if count!=expected["size"] or revision(os.fstat(f.fileno()))!=expected["revision"]:
            raise ValueError("資料サイズが変わりました。")
    return digest.hexdigest()

def export_batch(root, cfg, destination, progress=lambda _:None):
    destination=Path(destination).expanduser()
    if destination.suffix.lower()!=".mstudybatch" or destination.is_symlink():
        raise ValueError("専用ファイル（.mstudybatch）の保存先を選んでください。")
    destination=destination.resolve()
    app=Path(__file__).resolve().parents[1]
    if app in destination.parents or any((p/".git").exists() for p in destination.parents):
        raise ValueError("Gitまたはプログラムのフォルダには保存できません。USBやPCの非公開フォルダを選んでください。")
    if any(p.lower() in ("onedrive","dropbox","icloud drive","iclouddrive","google drive") or p.lower().startswith("onedrive - ") for p in destination.parts):
        raise ValueError("クラウド同期フォルダではなくUSBなどに保存してください。")
    folder=packages_dir(root)
    items=package_info(folder)
    if len(items)!=len(list(folder.glob("*.mstudy"))):
        raise ValueError("読み込めない資料があるため、書き出しを中止しました。")
    deleted=deleted_ids(folder,{i["id"] for i in items})
    if sum(i["size"] for i in items)>MAX_BATCH-MAX_HEADER-128:
        raise ValueError("一括ファイルが2GBを超えます。資料を整理してください。")
    for n,item in enumerate(items,1):
        progress(f"暗号化済み資料を確認しています（{n}/{len(items)}）")
        item["sha256"]=package_digest(folder/(item["id"]+".mstudy"),item)
    manifest=json.dumps({"format":FORMAT,"version":1,"createdAt":int(time.time()*1000),
                         "items":items,"deleted":deleted},separators=(",",":")).encode("ascii")
    if len(manifest)>MAX_HEADER:
        raise ValueError("資料一覧が大きすぎます。")
    # Signing key differs from the existing material decryption password and source ID.
    mac=hmac.digest(bytes.fromhex(derive(cfg["secret"],"archive")),manifest,"sha256")
    temp=destination.with_name("."+destination.name+"-"+secrets.token_hex(8))
    try:
        with temp.open("xb") as f:
            f.write(MAGIC+struct.pack(">I",len(manifest))+manifest+mac)
            for n,item in enumerate(items,1):
                progress(f"書き出しています（{n}/{len(items)}）")
                if package_digest(folder/(item["id"]+".mstudy"),item,f)!=item["sha256"]:
                    raise ValueError("書き出し中に資料が変更されました。")
            f.flush();os.fsync(f.fileno())
        if os.name!="nt":temp.chmod(0o600)
        os.replace(temp,destination)
    finally:
        temp.unlink(missing_ok=True)
    return len(items),len(deleted)

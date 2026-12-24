"""Synthetic-only offline exporter fixture; does not access the real private directory."""
import json
import sys
import time
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1] / "tools"))
import fitz
import material_transfer as mt
import sync_materials as sync

out=Path(sys.argv[1])
secret=sys.argv[2]
root=out/"pc"
root.mkdir()
legacy={"format":sync.PROTOCOL,"host":"192.168.1.20","origin":"https://example.test","secret":secret}
(root/"connection.json").write_text(json.dumps(legacy))
cfg=mt.load_library_config(root)
assert cfg["secret"]==secret
assert mt.load_library_config(root)==cfg
pdf=out/"sample.pdf"
with fitz.open() as doc:
    page=doc.new_page()
    page.insert_text((50,50),"Synthetic sample only")
    doc.save(pdf)
def no_ai(*args):
    raise AssertionError("Summary must not call AI")
first,*_=sync.register_material(pdf,"Synthetic subject","First summary",cfg,root=root,kind="summary",generator=no_ai)
assert mt.export_batch(root,cfg,out/"first.mstudybatch")== (1,0)
assert b"Synthetic sample" not in (out/"first.mstudybatch").read_bytes()
assert secret.encode() not in (out/"first.mstudybatch").read_bytes()
sync.remove_material(root,first.stem)
time.sleep(0.02)
sync.register_material(pdf,"Other synthetic subject","Second summary",cfg,root=root,kind="summary",generator=no_ai)
assert mt.export_batch(root,cfg,out/"second.mstudybatch")== (1,1)
print("PASS local PC key migration, encrypted export, explicit deletion")

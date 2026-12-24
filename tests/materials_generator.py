"""Synthetic PDF only; this test never calls a model or touches private lecture files."""
import sys
import json
import tempfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1] / "tools"))
import create_material as m
import fitz

def mock_generator(page,source):
    return {"summary":"Test summary", "questions":[
        {"prompt":"What is the sample code?", "answer":"Alpha", "choices":["Alpha","Beta","Gamma","Delta"],
         "aliases":["ALPHA","Beta"],"explanation":"The sample says Alpha.", "quote":"Sample code: Alpha"},
        {"prompt":"Invalid source?", "answer":"A", "choices":["A","B"],
         "aliases":[],"explanation":"Invalid", "quote":"Not in source"}
    ]}

with tempfile.TemporaryDirectory() as d:
    pdf=Path(d)/"example.pdf"
    with fitz.open() as doc:
        page=doc.new_page()
        page.insert_text((50,50),"Sample code: Alpha")
        doc.new_page()
        doc.save(pdf)
    bundle=m.build_bundle(pdf,"Synthetic subject","Synthetic lecture",generator=mock_generator)
    assert len(bundle["pages"])==2 and len(bundle["questions"])==1
    q=bundle["questions"][0]
    assert q["sources"][0]["page"]==1 and q["aliases"]==["ALPHA"]
    assert not bundle["pages"][1]["summary"]
    def must_not_generate(*args):
        raise AssertionError("summary called AI")
    summary=m.build_bundle(pdf,"Synthetic subject","Summary",generator=must_not_generate,kind="summary")
    slide=m.build_bundle(pdf,"Synthetic subject","Slide",generator=mock_generator,kind="slide")
    other=m.build_bundle(pdf,"Other synthetic subject","Slide",generator=mock_generator,kind="slide")
    assert summary["kind"]=="summary" and not summary["questions"] and not any(p["summary"] for p in summary["pages"])
    assert slide["kind"]=="slide" and len(slide["questions"])==1 and not any(p["summary"] for p in slide["pages"])
    assert len({summary["id"],slide["id"],other["id"],bundle["id"]})==4
    encrypted=m.encrypt_bundle(bundle,sys.argv[2] if len(sys.argv)>2 else "test-password-123")
    envelope=json.loads(encrypted)
    assert envelope["format"]==m.ENCRYPTED and b"Sample code" not in encrypted
    if len(sys.argv)>1:Path(sys.argv[1]).write_bytes(encrypted)
    print("PASS synthetic PDF rendering, source verification, alias validation, encryption")

"""Local Windows material manager. No course names or document data leave the PC."""
from pathlib import Path
import tkinter as tk
from tkinter import ttk, filedialog, messagebox, simpledialog
from sync_materials import sync_dir, packages_dir, read_package, register_material, remove_material, package_info
from material_transfer import load_library_config, export_batch

def main():
    folder = sync_dir()
    cfg = load_library_config(folder)
    root = tk.Tk()
    root.title("Study Tracker | 資料管理")
    root.geometry("840x570")
    root.minsize(540,380)
    frame = ttk.Frame(root,padding=16)
    frame.pack(fill="both",expand=True)
    ttk.Label(frame,text="科目別の資料管理",font=("Yu Gothic UI",17,"bold")).pack(anchor="w")
    ttk.Label(frame,text="スライド・まとめ資料（PDF）を登録。元のPDFは変更しません。").pack(anchor="w",pady=(4,12))
    tree = ttk.Treeview(frame,columns=("kind","questions"),show="tree headings",selectmode="browse")
    tree.heading("#0",text="科目 / 資料名");tree.heading("kind",text="種類");tree.heading("questions",text="問題数")
    tree.column("#0",width=330);tree.column("kind",width=100);tree.column("questions",width=70,anchor="center")
    tree.pack(fill="both",expand=True)
    toolbar=ttk.Frame(frame);toolbar.pack(fill="x",pady=12)
    status=tk.StringVar(value="資料を読み込んでいます…")
    ttk.Label(frame,textvariable=status,wraplength=650).pack(anchor="w")
    index={}; busy=False
    def load():
        nonlocal busy
        busy=True
        try:
            if tree.get_children():tree.delete(*tree.get_children())
            index.clear()
            subjects={}; errors=0
            for item in package_info(packages_dir(folder)):
                try:
                    b=read_package(packages_dir(folder)/(item["id"]+".mstudy"),cfg)
                    subject=b["subject"]; title=b["title"]; kind=b.get("kind","slide")
                    if subject not in subjects:
                        node=tree.insert("","end",text=subject,open=True)
                        subjects[subject]=node;index[node]=(subject,None)
                    node=tree.insert(subjects[subject],"end",text=title,values=("スライド" if kind=="slide" else "まとめ資料",len(b["questions"]) if kind=="slide" else "—"))
                    index[node]=(subject,b["id"])
                except Exception:
                    errors+=1
            status.set(f"{len(subjects)}科目を表示中。"+(f" 読めない資料が{errors}件あります（削除せず保持）。" if errors else " 「iPhone用に書き出す」から一括ファイルを作れます。"))
        except Exception as exc:
            status.set("資料一覧を読み込めませんでした。")
            messagebox.showerror("資料一覧",str(exc),parent=root)
        finally: busy=False
    def selected():
        sel=tree.selection()
        return index.get(sel[0]) if sel else None
    def add(kind):
        nonlocal busy
        if busy:return
        saved=selected()
        subject=saved[0] if saved else simpledialog.askstring("科目","科目名を入力",parent=root)
        if not subject or not subject.strip():return
        file=filedialog.askopenfilename(title="スライドPDFを選ぶ" if kind=="slide" else "作成済みのまとめPDFを選ぶ",filetypes=[("PDF","*.pdf")],parent=root)
        if not file:return
        path=Path(file)
        title=simpledialog.askstring("資料名","表示する資料名",initialvalue=path.stem,parent=root)
        if not title:return
        busy=True
        def progress(msg):
            status.set(msg);root.update()
        try:
            _,n,_=register_material(path,subject,title,cfg,progress,folder,kind=kind)
            messagebox.showinfo("登録完了",f"登録しました。"+(f" 一問一答：{n}問" if kind=="slide" else ""),parent=root)
        except Exception as exc:
            messagebox.showerror("登録できませんでした",str(exc),parent=root)
        finally:
            busy=False;load()
    def remove():
        if busy:return
        chosen=selected()
        if not chosen:
            messagebox.showinfo("削除","科目または資料を選択してください。",parent=root);return
        subject, doc=chosen
        ids=[doc] if doc else [i for s,i in index.values() if s==subject and i]
        if not ids:return
        what="選択した資料" if doc else f"「{subject}」の資料 {len(ids)}件"
        if not messagebox.askyesno("削除の確認",what+"を削除しますか？\n次の一括取り込みでiPhoneの同じPCから取り込んだ資料にも反映されます。\n元PDFと削除済みの暗号化ファイルはPCに残ります。",parent=root):return
        try:
            for i in ids:remove_material(folder,i)
        except Exception as exc:messagebox.showerror("削除",str(exc),parent=root)
        finally:load()
    def new_subject():
        if busy:return
        if tree.selection():tree.selection_remove(*tree.selection())
        add("slide" if messagebox.askyesno("新しい科目","スライドを登録しますか？\n「いいえ」でまとめ資料を登録します。",parent=root) else "summary")
    def export():
        nonlocal busy
        if busy:return
        output=folder/"exports"
        if output.is_symlink():
            messagebox.showerror("保存先","書き出し先のフォルダを確認してください。",parent=root);return
        output.mkdir(exist_ok=True)
        name=filedialog.asksaveasfilename(title="USBまたはPCの非公開フォルダに保存（クラウド・Gitは不可）",initialdir=output,
            initialfile="study-materials.mstudybatch",defaultextension=".mstudybatch",filetypes=[("一括資料","*.mstudybatch")],parent=root)
        if not name:return
        busy=True
        try:
            def progress(msg):
                status.set(msg);root.update()
            n,d=export_batch(folder,cfg,Path(name),progress)
            status.set(f"書き出し完了：{n}件。iPhoneの「資料」から読み込んでください。")
            messagebox.showinfo("書き出し完了",f"登録資料：{n}件／削除情報：{d}件。\nUSBメモリなどでiPhoneに移し、学習アプリの「PCから一括取り込み」を選びます。\n初回だけ取り込みキーを入力します。キーは同じファイルに含まれていません。",parent=root)
        except Exception as exc:
            messagebox.showerror("書き出しできませんでした",str(exc),parent=root)
        finally:busy=False
    def show_key():
        if busy:return
        modal=tk.Toplevel(root);modal.title("iPhone用の取り込みキー");modal.transient(root)
        ttk.Label(modal,text="初回だけ自分のiPhoneに入力します。第三者に共有しないでください。",padding=12).pack()
        value=tk.StringVar(value=cfg["secret"]);entry=ttk.Entry(modal,textvariable=value,width=48,state="readonly");entry.pack(padx=12,pady=6)
        def copy():
            modal.clipboard_clear();modal.clipboard_append(cfg["secret"]);label.configure(text="コピーしました。入力後はクリップボードを消してください。")
        label=ttk.Label(modal,text="以前の接続キーがあれば、そのまま使用します。",padding=12)
        ttk.Button(modal,text="コピー",command=copy).pack(pady=4);label.pack()
        ttk.Button(modal,text="閉じる",command=modal.destroy).pack(pady=(0,12))
    transfer=ttk.Frame(frame);transfer.pack(fill="x",pady=(5,0))
    ttk.Button(transfer,text="iPhone用に書き出す",command=export).pack(side="left",padx=(0,8))
    ttk.Button(transfer,text="取り込みキーを表示",command=show_key).pack(side="left")
    ttk.Button(toolbar,text="新しい科目",command=new_subject).pack(side="left",padx=(0,6))
    ttk.Button(toolbar,text="＋ スライド",command=lambda:add("slide")).pack(side="left",padx=6)
    ttk.Button(toolbar,text="＋ まとめ資料",command=lambda:add("summary")).pack(side="left",padx=6)
    ttk.Button(toolbar,text="削除",command=remove).pack(side="right")
    ttk.Button(toolbar,text="再読み込み",command=lambda:None if busy else load()).pack(side="right",padx=6)
    root.protocol("WM_DELETE_WINDOW",lambda:None if busy else root.destroy())
    root.after(100,load)
    root.mainloop()

if __name__ == "__main__":
    try:main()
    except Exception as exc:
        root=tk.Tk();root.withdraw();messagebox.showerror("Study Tracker",str(exc),parent=root);root.destroy()

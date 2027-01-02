"""Exercise this manual run's QA package only. No install or global input."""
from pathlib import Path
import ctypes as c
from ctypes import wintypes as w
import hashlib
import json
import os
import subprocess as sp
import tempfile
import time
import guard

need=guard.need
stage="start"
def emit(event,**fields):
    global stage
    stage=event
    print('HOUSE-QA',json.dumps(dict(event=event,**fields),separators=(',',':'),ensure_ascii=True),flush=True)


def verify(root):
    import desktop as d
    path=Path(__file__).resolve().parents[2]
    need(path==Path(os.environ['GITHUB_WORKSPACE']).resolve(),'not-workspace')
    meta=json.loads(sp.check_output(['node','scripts/qa-house/check.mjs',str(root)],cwd=path,text=True))
    ident="com.yui100901.ai-fairy.qa-"+os.environ['GITHUB_SHA'][:12]
    need(meta['id']==ident and meta['sha']==os.environ['GITHUB_SHA'],'not-qa')
    exe=(root/'ai-fairy.exe').resolve(strict=True)
    need(exe.parent==root and hashlib.sha256(exe.read_bytes()).hexdigest()==meta['hash'],'not-payload')
    for i in (26,28):
        folder=d.local_data(i)/ident
        need(not folder.exists() and not folder.is_symlink(),'existing-profile')
    emit('isolated',size=meta['bytes'],sha=meta['hash'])
    return exe,d.local_data()/ident/'v7'/'house-close.json'


def run():
    guard.check_runner()
    import desktop as d
    from automation import Automation
    desktop=guard.Session()
    win=d.U
    post=d.bind(win,'PostMessageW',w.BOOL,w.HWND,w.UINT,w.WPARAM,w.LPARAM)
    iconic=d.bind(win,'IsIconic',w.BOOL,w.HWND)
    rect=d.bind(win,'GetClientRect',w.BOOL,w.HWND,c.POINTER(w.RECT))
    dpi=d.bind(win,'GetDpiForWindow',w.UINT,w.HWND)
    exit_code=d.bind(d.K,'GetExitCodeProcess',w.BOOL,w.HANDLE,w.LPDWORD)
    base=Path(os.environ['RUNNER_TEMP']).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="house-qa-",dir=base,ignore_cleanup_errors=True) as t:
        folder=Path(t)
        root=folder/'小屋 QA'
        root.mkdir()
        exe,pref=verify(root)
        work=folder/'tmp'
        work.mkdir()
        env=d.isolated_env(work)
        env['APPDATA']=str(d.local_data(26))
        # Same inherited desktop context as the isolated single-pet runner.
        with Automation() as uia:
            for visit in range(2):
                emit('launch',number=visit+1)
                started=time.perf_counter()
                with d.Product(exe,env) as app:
                    def own(hwnd):
                        return d.owner(hwnd)==app.initial and app.owns(app.initial)
                    def main():
                        choices=[]
                        for hwnd,pid in app.windows():
                            r=w.RECT()
                            if pid==app.initial and rect(hwnd,c.byref(r)) and r.right>=530 and r.bottom>=450:
                                choices.append(hwnd)
                        return choices[0] if len(choices)==1 else None
                    hwnd=d.wait_for(main,'qa-house',28)
                    title=d.bind(win,'GetWindowTextW',c.c_int,w.HWND,w.LPWSTR,c.c_int)
                    def inspect(number):
                        flags=[]
                        for h,pid in app.windows():
                            if not own(h):continue
                            r=w.RECT()
                            name=c.create_unicode_buffer(160)
                            title(h,name,160)
                            if rect(h,c.byref(r)):
                                flags.append([r.right,r.bottom, bool(iconic(h)),h==hwnd, 'AI Fairy' in name.value])
                        emit('settle',index=number,windows=flags[:6],jobMembers=len(app.pids()),same=own(hwnd),
                             pref=pref.parent.is_dir(),nameKnown=app.initial in app.pids())
                    for step,delay in enumerate([.1,.5,1.5,1.5]):
                        time.sleep(delay)
                        inspect(step)
                        if not app.pids():raise RuntimeError('ended-while-loading')
                    hwnd=d.wait_for(main,'steady-qa-house',12)
                    process=d.checked(d.open_process(0x1000,False,app.initial))
                    try:
                        def elapsed():
                            return round((time.perf_counter()-started)*1000)
                        def valid():
                            return own(hwnd) and d.visible(hwnd) and not iconic(hwnd)
                        def ask(label,action='find'):
                            desktop.active()
                            return uia.query(hwnd,app.initial,label,action,valid)
                        def ui(label,name,action='invoke'):
                            emit('wait',name=name)
                            try:
                                d.wait_for(lambda: ask(label,'contains')=='yes','own-control',23)
                            finally:
                                inspect(name)
                                emit('tree',name=name,elapsed=elapsed(),own=own(hwnd),valid=valid(),**uia.diagnostic)
                            if action:
                                need(ask(label,action)=='yes','unavailable-action')
                                time.sleep(.5)
                        def dismiss():
                            desktop.active()
                            need(valid() and main()==hwnd,'house-changed')
                            need(post(hwnd,0x0010,0,0),'wm-close')
                        def visible_count():
                            return sum(1 for h,pid in app.windows() if own(h) and not iconic(h))
                        def reopen(attempt):
                            dismiss()
                            emit('close-request',index=attempt)
                            try:
                                d.wait_for(lambda: own(hwnd) and not valid(),'same-hidden-house',10)
                            finally:
                                emit('close-state',own=own(hwnd),visible=bool(d.visible(hwnd)) if own(hwnd) else None,
                                     iconic=bool(iconic(hwnd)) if own(hwnd) else None,processes=len(app.pids()),windows=visible_count())
                            hidden=not d.visible(hwnd)
                            time.sleep(1)
                            need(not valid() and own(hwnd) and visible_count()==0,'unexpected-visible-window')
                            with d.Product(exe,env) as launch:
                                d.wait_for(lambda: valid() and not launch.pids(),'reopen-one-house',18)
                            time.sleep(.8)
                            need(main()==hwnd and visible_count()==1,'ambiguous-instance')
                            emit('restore',index=attempt,hidden=hidden,one=True,sameWindow=True,children=len(app.pids())-1)
                        emit('window',elapsed=elapsed(),dpi=dpi(hwnd),width=desktop.metric(0),height=desktop.metric(1))
                        if not visit:
                            ui('跳过','skip')
                            ui('召唤到桌面','roster-before',None)
                            for i in range(3):
                                time.sleep(2 if i==0 else .6)
                                reopen(i+1)
                        ui('召唤到桌面','roster',None)
                        if not visit:
                            ui('召唤到桌面','summon','press')
                            d.wait_for(lambda:visible_count()==2,'single-pet',12)
                            ui('从桌面收起','recall','press')
                            d.wait_for(lambda:visible_count()==1,'pet-recalled',12)
                            emit('one-pet',returned=True)
                            ui('通用设置','settings','tab')
                            ui('完全退出程序','quit-mode','radio')
                        d.wait_for(lambda:pref.is_file() and json.loads(pref.read_bytes())['mode']=='quit',
                                   'persisted-local-quit',9)
                        dismiss()
                        app.wait_exit()
                        result=w.DWORD()
                        need(exit_code(process,c.byref(result)) and result.value==0,'app-did-not-exit-cleanly')
                        emit('exit',number=visit+1,code=0,processes=0)
                    finally:
                        d.close(process)
        emit('pass',restored=3,exited=2)


if __name__=='__main__':
    try:
        run()
    except Exception as exc:
        tb=exc.__traceback__
        while tb.tb_next:
            tb=tb.tb_next
        emit('blocked',step=stage,reason=str(exc) if type(exc) in (guard.Blocked,RuntimeError) else type(exc).__name__,
             module=Path(tb.tb_frame.f_code.co_filename).name,line=tb.tb_lineno,winerror=getattr(exc,'winerror',None))
        raise SystemExit(2)

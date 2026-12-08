"""Glen observation only: no purchases, visits, code reset or refresh actions."""
from __future__ import annotations

import re
import time

import cv2
import numpy as np
from maa.custom_action import CustomAction

from aggregator_publisher import Publisher, PublishError
from client_config import parse_custom_param
from daily.runtime import Runtime, RESOURCE
from glen_shop_clipboard import WindowsClipboard, copy_star_code
from glen_shop_privacy import private_panel, sensitive_active, redact
from glen_shop_vision import identity, permission_state
from navigation.beacon_nav import BeaconNavigator, start_map_tracking, cancel_map_tracking
from registration import agent_action
from task_control import active_session, TaskStopped

PROMPT_ROI=(800,280,460,310)


def entry_allowed(hits):
    return (any(h.text.strip()=='进入格连商店' and h.score>=.80 for h in hits)
            and not any('购买' in h.text or '查看家具详情' in h.text for h in hits))


def ensure_permission(read_state, click_switch, auto_enable):
    state=read_state()
    if state=='on': return True
    if state!='off' or not auto_enable: return False
    if not click_switch(): return False
    return read_state()=='on'  # Never retry a toggle, even on a timeout.


class CollectorRuntime(Runtime):
    indoor=False
    private_ocr=None
    root_task_id=0

    def validate_inputs(self):
        binding=self.game_keys.get('interact')
        # The shared beacon navigator also submits raw map/movement/jump keys.
        # A conflicting interaction rebind must stop before its first input.
        if binding.kind!='key' or binding.code in {16,18,27,32,160,164,*map(ord,'MWASD')}:
            raise PublishError('Interaction binding conflicts with safe navigation')

    def native_privacy(self,sensitive):
        result=self.context.run_task('MaaPetit_GlenPrivacy',{'MaaPetit_GlenPrivacy':{
            'custom_action_param':{'task_id':self.root_task_id,'sensitive':sensitive}}})
        if result is None or not getattr(getattr(result,'status',None),'succeeded',False):
            raise PublishError('Native privacy boundary could not be confirmed')

    def log(self,text,**kwargs):
        super().log(redact(text),**kwargs)

    def ocr(self,*,roi=(0,0,1280,720),expected=None,frame=None):
        if sensitive_active():
            return self.private_ocr.hits(self.capture() if frame is None else frame,roi)
        return super().ocr(roi=roi,expected=expected,frame=frame)

    def press_key(self,target,**kwargs):
        if target in ('interact','skip',ord('F'),'F'):
            raise PublishError('Interaction is restricted to a freshly verified shop entrance')
        if isinstance(target,str):
            from game_keys import DEFAULTS, parse_key
            binding=self.game_keys.get(target) if target in DEFAULTS else parse_key(target)
            if binding==self.game_keys.get('interact'):
                raise PublishError('Interaction binding conflicts with collector input')
        elif isinstance(target,int):
            binding=self.game_keys.get('interact')
            if binding.kind=='key' and binding.code==target:
                raise PublishError('Interaction binding conflicts with collector input')
        return super().press_key(target,**kwargs)

    def hold_key(self,target,seconds):
        binding=self.game_keys.get(target)
        if binding==self.game_keys.get('interact') or (binding.kind=='key' and binding.code==ord('F')):
            raise PublishError('Movement binding conflicts with interaction')
        return super().hold_key(target,seconds)

    def enter_shop(self):
        if self.indoor or self.stopped: return False
        self._foreground_guard(require_foreground=True)
        session=active_session(); generation=session.generation if session else None
        frame=self.capture()
        captured_at=time.monotonic()
        if not entry_allowed(self.ocr(roi=PROMPT_ROI,frame=frame)): return False
        self._foreground_guard(require_foreground=True)
        if self.stopped or time.monotonic()-captured_at>1.0 or (session and generation!=session.generation): return False
        binding=self.game_keys.get('interact')
        if binding.kind!='key': return False  # Mouse-bound interaction is never clicked speculatively.
        # Mark before submitting input: exceptions cannot cause another entry attempt.
        self.indoor=True
        ok=bool(self.controller.post_click_key(binding.code).wait().succeeded)
        if ok: self.sleep(1.0)
        return ok


def _template(frame,path,roi,threshold=.80):
    raw=cv2.imdecode(np.fromfile(str(path),np.uint8),cv2.IMREAD_COLOR)
    if raw is None: return None
    x,y,w,h=roi;image=frame[y:y+h,x:x+w]
    best=None
    for scale in (.65,.8,1.,1.2,1.5):
        template=cv2.resize(raw,None,fx=scale,fy=scale)
        th,tw=template.shape[:2]
        if image.shape[0]<th or image.shape[1]<tw: continue
        response=cv2.matchTemplate(image,template,cv2.TM_CCOEFF_NORMED)
        _,score,_,point=cv2.minMaxLoc(response)
        if np.isfinite(score) and threshold<=score<=1.001 and (best is None or score>best[-1]):
            best=(x+point[0],y+point[1],tw,th,float(score))
    return best


def _code_cells(frame):
    """Require eight aligned cells, independent of code glyphs and UI scaling."""
    gray=cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY)
    contours,_=cv2.findContours(cv2.Canny(gray,70,160),cv2.RETR_LIST,cv2.CHAIN_APPROX_SIMPLE)
    candidates=[]
    for contour in contours:
        x,y,w,h=cv2.boundingRect(contour)
        filled=cv2.contourArea(contour)/max(1,w*h)
        if 20<=w<=85 and 25<=h<=100 and .55<=w/h<=1.3 and 180<y<480 and filled>=.75:
            if not any(abs(x-a)<5 and abs(y-b)<5 for a,b,_,_ in candidates): candidates.append((x,y,w,h))
    for seed in candidates:
        row=sorted([b for b in candidates if abs(b[1]-seed[1])<6 and abs(b[3]-seed[3])<8])
        if len(row)==8 and all(seed[2]*.7<row[i+1][0]-row[i][0]<seed[2]*2.3 for i in range(7)):
            return row
    return []


def _copy_box(frame,cells):
    if len(cells)!=8: return None
    x,y,w,h=cells[-1]
    left=x+w+4;right=min(frame.shape[1],left+100)
    image=frame[max(0,y-5):y+h+5,left:right]
    contours,_=cv2.findContours(cv2.Canny(cv2.cvtColor(image,cv2.COLOR_BGR2GRAY),80,180),cv2.RETR_LIST,cv2.CHAIN_APPROX_SIMPLE)
    rectangles=[]
    for contour in contours:
        a,b,c,d=cv2.boundingRect(contour)
        if 7<=c<=32 and 7<=d<=34 and .5<c/d<1.5: rectangles.append((a,b,c,d))
    # The copy glyph contains overlapping rectangles. No coordinate-only fallback.
    for a in rectangles:
        if any(3<abs(a[0]-b[0])<18 and 2<abs(a[1]-b[1])<18 for b in rectangles):
            return (left+a[0],max(0,y-5)+a[1],a[2],a[3])
    return None


def _permission_slider(frame,hits):
    label=next((h for h in hits if '权限' in h.text and h.score>=.8),None)
    if label is None: return None,'unknown'
    x,y,w,h=label.box;left=x+w;right=min(1200,left+300);top=max(0,y-15)
    image=frame[top:y+h+15,left:right]
    if not image.size: return None,'unknown'
    contours,_=cv2.findContours(cv2.Canny(cv2.cvtColor(image,cv2.COLOR_BGR2GRAY),60,140),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
    boxes=[cv2.boundingRect(c) for c in contours]
    boxes=[b for b in boxes if 25<=b[2]<=95 and 12<=b[3]<=45 and 1.5<=b[2]/b[3]<=3.5]
    if len(boxes)!=1: return None,'unknown'
    a,b,c,d=boxes[0];patch=image[b:b+d,a:a+c];hsv=cv2.cvtColor(patch,cv2.COLOR_BGR2HSV)
    warm=(hsv[:,:,0]>=10)&(hsv[:,:,0]<=42)&(hsv[:,:,1]>=75)&(hsv[:,:,2]>=150)
    light=(hsv[:,:,1]<65)&(hsv[:,:,2]>190)
    ys,xs=np.nonzero(light)
    position=float(xs.mean()/c) if xs.size>=d else .5
    state='on' if warm.mean()>.25 and position>.6 else 'off' if warm.mean()<.08 and position<.4 else 'unknown'
    return (left+a,top+b,c,d),state


def collect_identity(runtime,params,clipboard=None):
    from glen_shop_ocr import PrivateOCR
    runtime.private_ocr=PrivateOCR()  # Load models before opening any private panel.
    runtime.native_privacy(True)
    opened=False
    with private_panel(runtime):
        try:
            frame=runtime.capture()
            if not runtime.find_text('我的星空码',frame=frame,exact=True):
                hit=_template(frame,RESOURCE/'image/ui/multiplayer_entry.png',(0,0,300,155))
                if hit is None: raise PublishError('Multiplayer entry not recognized')
                runtime.click_box(hit[:4]);opened=True
                if runtime.wait_for_text('星空码',timeout=4,exact=True) is None:
                    raise PublishError('Star-code entry not recognized')
                if runtime.click_text('星空码',exact=True) is None:
                    raise PublishError('Star-code entry not recognized')
            opened=True
            if runtime.click_text('我的星空码',exact=True) is None:
                raise PublishError('My star-code tab not recognized')
            if runtime.stopped: raise TaskStopped('Collector stopped')
            def state():
                frame=runtime.capture();hits=runtime.ocr(roi=(200,300,880,300),frame=frame)
                _,slider=_permission_slider(frame,hits)
                return permission_state([h.text for h in hits if h.score>=.80],slider)
            def toggle():
                frame=runtime.capture();hits=runtime.ocr(frame=frame)
                box,slider=_permission_slider(frame,hits)
                if box is None or slider!='off' or permission_state([h.text for h in hits if h.score>=.8],slider)!='off':
                    return False
                return runtime.click_box(box)
            auto_enable=params.get('auto_enable_star_code',True) is True
            allowed=ensure_permission(state,toggle,auto_enable)
            if auto_enable and not allowed:
                raise PublishError('Star-code access is not confirmed open; nothing published')
            frame=runtime.capture();cells=_code_cells(frame)
            if len(cells)!=8: raise PublishError('Eight star-code cells not recognized')
            def ocr_code():
                image=runtime.capture();chars=[]
                for x,y,w,h in cells:
                    text,score=runtime.private_ocr.recognize(image[y+5:y+h-5,x+4:x+w-4])
                    if score<.8 or not re.fullmatch('[A-Za-z0-9]',text.strip()): return ''
                    chars.append(text.strip())
                return ''.join(chars)
            box=_copy_box(frame,cells)
            clipboard=clipboard or WindowsClipboard()
            code=copy_star_code(clipboard,lambda:bool(box and runtime.click_box(box)),ocr_code,
                                wait=lambda:runtime.sleep(.1),stopped=lambda:runtime.stopped)
            return identity(code,params.get('author_name',''),params.get('author_uid',''))
        finally:
            if not runtime.stopped:
                closed_confirmed=False
                for _ in range(4):
                    frame=runtime.capture();hits=runtime.ocr(frame=frame)
                    texts={h.text for h in hits if h.score>=.8}
                    private=any('星空码' in t for t in texts) or bool(_code_cells(frame))
                    hud=len(texts & {'手机','背包','地图','星湾','活动中心','络米足迹','星球建设'})>=3
                    if hud and not private:
                        runtime.native_privacy(False)
                        closed_confirmed=True
                        break
                    if not opened: break
                    runtime.press_key('menu',post_delay=.25)
                # Unknown/uncancelled private panels leave native screenshots
                # suppressed until a later verified HUD observation or restart.
                if not closed_confirmed:
                    raise PublishError('Private panel closure not confirmed; collection stopped')


def observe_prices(runtime):
    rows=[];seen=set()
    # These three icon appearances are the only supplied board samples. Other
    # crops fail closed until calibrated assets exist; all 14 ranges are valid.
    templates={'小麦':'wheat','水稻':'rice','辣椒':'chili'}
    for _ in range(5):
        if runtime.stopped: raise TaskStopped('Collector stopped')
        frame=runtime.capture()
        for crop,suffix in templates.items():
            hit=_template(frame,RESOURCE/f'image/nav/glen_crop_{suffix}.png',(320,180,800,450))
            if hit is None: continue
            x,y,w,h,score=hit
            digits=runtime.ocr(roi=(x+w+25,max(0,y-6),min(160,1280-x-w-25),h+12),frame=frame)
            digits=[d for d in digits if re.fullmatch(r'[0-9]+(?:\.[0-9]+)?',d.text.strip())]
            if len(digits)!=1: continue
            value=float(digits[0].text)
            if (crop,value) in seen: continue
            seen.add((crop,value));rows.append(dict(crop_name=crop,price=value,icon_confidence=score,ocr_confidence=digits[0].score,trend='unknown'))
        if len(rows)>=3: break
        runtime.hold_key('right' if _<2 else 'left',.25)
    for _ in range(max(0,3-len(rows))):
        rows.append(dict(crop_name='',price=None,icon_confidence=0,ocr_confidence=0))
    return rows


def inspect_shop(runtime):
    rows=[]
    # Bounded visual survey. Movement is released between observations. No
    # interaction keys, clicks, shop menu helpers or purchase fallback exist.
    for direction in ('forward','left','backward','right'):
        for _ in range(7):
            if runtime.stopped: raise TaskStopped('Collector stopped')
            frame=runtime.capture();hits=runtime.ocr(roi=(760,170,500,410),frame=frame)
            purchase=next((h for h in hits if '购买' in h.text),None)
            if purchase:
                candidates=[h for h in hits if 0<purchase.box[1]-h.box[1]<110
                            and abs(h.center[0]-purchase.center[0])<180
                            and not any(s in h.text for s in ('购买','查看','碎钱'))]
                for hit in candidates: rows.append(dict(raw_text=hit.text,confidence=hit.score))
            runtime.hold_key(direction,.3)
    if not rows: rows.append(dict(raw_text='',confidence=0))
    return rows


def run_collection(runtime,params,publisher=None):
    scope=params.get('scope','all');mode=params.get('mode','auto_publish')
    if scope not in {'all','vegetable_only','shop_only'} or mode not in {'auto_publish','draft_only'}:
        raise PublishError('Invalid collector options')
    # Only the native host can install its capture lease. Standalone executors
    # without this handshake stop before opening the private panel.
    if params.get('native_privacy_guard') is not True:
        raise PublishError('Native capture privacy guard unavailable')
    runtime.validate_inputs()
    tracked=False
    try:
        ident=collect_identity(runtime,params)
        if runtime.stopped: raise TaskStopped('Collector stopped')
        if not start_map_tracking(runtime,'格连',category='友邻'):
            raise PublishError('Glen could not be selected on the map')
        tracked=True
        if not BeaconNavigator(runtime).navigate_to('格连',timeout_s=70):
            raise PublishError('Glen navigation did not reach a recognized entrance')
        cancel_map_tracking(runtime,target_name='格连',category='友邻');tracked=False
        crops=observe_prices(runtime) if scope!='shop_only' else None
        shop=None
        if scope!='vegetable_only':
            for _ in range(8):
                if runtime.enter_shop(): break
                if runtime.stopped: raise TaskStopped('Collector stopped')
                runtime.hold_key('left' if _<4 else 'right',.22)
            else: raise PublishError('No safe shop entrance was confirmed')
            shop=inspect_shop(runtime)
        if runtime.stopped: raise TaskStopped('Collector stopped')
        report=(publisher or Publisher()).publish(ident,crops=crops,shop=shop,scope=scope,mode=mode,stopped=lambda:runtime.stopped)
        runtime.log('格连采集报告已保存；未确认条目请在聚合站核对。')
        return report
    finally:
        try:
            if tracked and not runtime.stopped:
                cancel_map_tracking(runtime,target_name='格连',category='友邻')
        finally:
            session=active_session()
            adapters=list(session.inputs) if session else []
            adapter=getattr(runtime,'_input',None)
            if adapter is not None and adapter not in adapters: adapters.append(adapter)
            release_failed=False
            for inputs in adapters:
                try: inputs.release()
                except Exception: release_failed=True
            if release_failed: raise PublishError('Collector input release did not complete') from None


@agent_action('maapetit.glen_shop_publish')
class GlenShopPublish(CustomAction):
    def run(self,context,argv):
        runtime=CollectorRuntime(context,allow_background=False)
        runtime.root_task_id=getattr(getattr(argv,'task_detail',None),'task_id',0)
        try:
            params=parse_custom_param(argv.custom_action_param)
            run_collection(runtime,params)
            return True
        except TaskStopped:
            return False
        except Exception:
            # Never propagate native OCR/clipboard exceptions or their locals to
            # registration traceback, UI summaries, diagnostics or telemetry.
            runtime.log('格连采集未完成；已停止输入，未确认内容不会自动重发。')
            return False

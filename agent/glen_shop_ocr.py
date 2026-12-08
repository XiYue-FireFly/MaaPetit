"""Private OCR using the already bundled models, without Maa result/log caches.

Only this local recognizer sees the star-code cells. No image or recognized
string is sent through the MaaAgent recognition RPC or a diagnostic sink.
"""
from pathlib import Path
import math

import cv2
import numpy as np

from daily.runtime import OCRHit
from ort_ctypes import create_ort_session


def decode_ctc(scores, keys):
    matrix=np.asarray(scores)[0]
    if matrix.ndim != 2 or matrix.shape[-1] != len(keys)+2:
        raise ValueError('Private OCR model dictionary mismatch')
    chars=['']+list(keys)+[' ']
    best=matrix.argmax(axis=1); text=[]; confidence=[]; previous=0
    for t,index in enumerate(best):
        if index and index != previous:
            text.append(chars[index]);confidence.append(float(matrix[t,index]))
        previous=int(index)
    return ''.join(text), min(confidence) if confidence else 0.0


class PrivateOCR:
    def __init__(self, resource=None):
        resource=Path(resource) if resource else Path(__file__).resolve().parents[1]/'resource'
        self.keys=(resource/'model/ocr/keys.txt').read_text(encoding='utf-8').splitlines()
        self.det=self._load(resource/'model/ocr/det.onnx')
        self.rec=self._load(resource/'model/ocr/rec.onnx')

    @staticmethod
    def _load(path):
        session=create_ort_session(path.read_bytes(),intra_op_threads=2)
        if session is None:
            raise RuntimeError('Bundled ONNX Runtime is required for private OCR')
        return session

    @staticmethod
    def _run(model,blob):
        if callable(getattr(model,'run',None)): return model.run(blob)
        model.setInput(blob);return model.forward()

    def recognize(self,image):
        if image is None or image.size == 0: return '',0
        height=48;width=max(1,min(640,math.ceil(image.shape[1]*height/image.shape[0])))
        resized=cv2.resize(image,(width,height)).astype(np.float32)/127.5-1
        # PaddleOCR recognition uses RGB, normalized CHW with right padding.
        tensor=np.zeros((1,3,height,max(320,width)),dtype=np.float32)
        tensor[0,:,:,:width]=resized[:,:,::-1].transpose(2,0,1)
        return decode_ctc(self._run(self.rec,tensor),self.keys)

    def hits(self,frame,roi=(0,0,1280,720)):
        x,y,w,h=roi;image=frame[y:y+h,x:x+w]
        if not image.size: return []
        scale=min(1,960/max(image.shape[:2]))
        tw=max(32,round(w*scale/32)*32);th=max(32,round(h*scale/32)*32)
        resized=cv2.resize(image,(tw,th)).astype(np.float32)/255
        resized=(resized[:,:,::-1]-np.array([.485,.456,.406]))/np.array([.229,.224,.225])
        blob=np.ascontiguousarray(resized.transpose(2,0,1)[None],dtype=np.float32)
        prob=np.asarray(self._run(self.det,blob)).squeeze()
        contours,_=cv2.findContours((prob>.3).astype(np.uint8)*255,cv2.RETR_LIST,cv2.CHAIN_APPROX_SIMPLE)
        result=[]
        for contour in contours:
            bx,by,bw,bh=cv2.boundingRect(contour)
            if bw<4 or bh<3: continue
            if float(prob[by:by+bh,bx:bx+bw].mean())<.5: continue
            # Expand the DB segmentation box without including neighboring lines.
            pad=max(2,int(bh*.2));left=max(0,int((bx-pad)*w/prob.shape[1]));top=max(0,int((by-pad)*h/prob.shape[0]))
            right=min(w,int((bx+bw+pad)*w/prob.shape[1]));bottom=min(h,int((by+bh+pad)*h/prob.shape[0]))
            text,score=self.recognize(image[top:bottom,left:right])
            if text: result.append(OCRHit(text,(x+left,y+top,right-left,bottom-top),score))
        return sorted(result,key=lambda hit:(hit.box[1],hit.box[0]))

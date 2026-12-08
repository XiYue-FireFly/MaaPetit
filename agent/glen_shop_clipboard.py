"""Unicode clipboard ownership, never used on non-text clipboard contents."""
from contextlib import contextmanager
import ctypes
from ctypes import wintypes


class WindowsClipboard:
    def __init__(self):
        self.user = ctypes.WinDLL('user32', use_last_error=True)
        self.kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        self.user.OpenClipboard.argtypes = [wintypes.HWND]; self.user.OpenClipboard.restype = wintypes.BOOL
        self.user.CloseClipboard.restype = wintypes.BOOL
        self.user.GetClipboardSequenceNumber.restype = wintypes.DWORD
        self.user.EnumClipboardFormats.argtypes=[wintypes.UINT]; self.user.EnumClipboardFormats.restype=wintypes.UINT
        self.user.GetClipboardData.argtypes=[wintypes.UINT]; self.user.GetClipboardData.restype=wintypes.HANDLE
        self.user.SetClipboardData.argtypes=[wintypes.UINT,wintypes.HANDLE];self.user.SetClipboardData.restype=wintypes.HANDLE
        self.user.CreateWindowExW.argtypes=[wintypes.DWORD,wintypes.LPCWSTR,wintypes.LPCWSTR,wintypes.DWORD,
            ctypes.c_int,ctypes.c_int,ctypes.c_int,ctypes.c_int,wintypes.HWND,wintypes.HMENU,wintypes.HINSTANCE,ctypes.c_void_p]
        self.user.CreateWindowExW.restype=wintypes.HWND
        self.user.DestroyWindow.argtypes=[wintypes.HWND];self.user.DestroyWindow.restype=wintypes.BOOL
        # EmptyClipboard with OpenClipboard(NULL) would set a NULL owner and
        # make SetClipboardData fail. Own a hidden message-only window instead.
        self.owner=self.user.CreateWindowExW(0,'STATIC','',0,0,0,0,0,wintypes.HWND(-3),None,None,None)
        if not self.owner: raise OSError('Clipboard owner window unavailable')
        self.kernel.GlobalLock.argtypes=[wintypes.HGLOBAL];self.kernel.GlobalLock.restype=ctypes.c_void_p
        self.kernel.GlobalUnlock.argtypes=[wintypes.HGLOBAL]
        self.kernel.GlobalAlloc.argtypes=[wintypes.UINT,ctypes.c_size_t];self.kernel.GlobalAlloc.restype=wintypes.HGLOBAL
        self.kernel.GlobalFree.argtypes=[wintypes.HGLOBAL];self.kernel.GlobalFree.restype=wintypes.HGLOBAL
        self.kernel.GlobalSize.argtypes=[wintypes.HGLOBAL];self.kernel.GlobalSize.restype=ctypes.c_size_t

    def close(self):
        if self.owner:
            self.user.DestroyWindow(self.owner);self.owner=None

    def __del__(self):
        if getattr(self,'owner',None): self.close()

    @contextmanager
    def opened(self):
        if not self.user.OpenClipboard(self.owner): raise OSError('Clipboard busy')
        try: yield
        finally: self.user.CloseClipboard()

    def sequence(self):
        return int(self.user.GetClipboardSequenceNumber())

    def read(self):
        handle = self.user.GetClipboardData(13)
        if not handle: raise OSError('Unicode clipboard unavailable')
        size=self.kernel.GlobalSize(handle)
        if not 2<=size<=1024*1024 or size%2: raise OSError('Clipboard text cannot be safely backed up')
        pointer = self.kernel.GlobalLock(handle)
        if not pointer: raise OSError('Cannot read clipboard')
        try: return ctypes.wstring_at(pointer,size//2).split('\0',1)[0]
        finally: self.kernel.GlobalUnlock(handle)

    def backup(self):
        with self.opened():
            formats, value = set(), 0
            while True:
                ctypes.set_last_error(0)
                value = self.user.EnumClipboardFormats(value)
                if not value:
                    if ctypes.get_last_error(): raise OSError('Cannot enumerate clipboard')
                    break
                formats.add(value)
            # CF_TEXT/OEMTEXT/LOCALE can be synthesized from Unicode text.
            if 13 not in formats or not formats <= {1,7,13,16}: return None
            return self.sequence(), self.read()

    def copied(self, previous_sequence):
        with self.opened():
            seq=self.sequence()
            return (seq,self.read()) if seq != previous_sequence else None

    def restore(self, owned, previous):
        # Check and replace under ONE OpenClipboard; no TOCTOU between getters.
        with self.opened():
            if self.sequence() != owned[0] or self.read() != owned[1]: return False
            data=(previous[1]+'\0').encode('utf-16-le')
            handle=self.kernel.GlobalAlloc(2,len(data))
            if not handle: raise OSError('Clipboard allocation failed')
            pointer=self.kernel.GlobalLock(handle)
            if not pointer:
                self.kernel.GlobalFree(handle);raise OSError('Clipboard allocation failed')
            ctypes.memmove(pointer,data,len(data));self.kernel.GlobalUnlock(handle)
            if not self.user.EmptyClipboard() or not self.user.SetClipboardData(13,handle):
                self.kernel.GlobalFree(handle);raise OSError('Clipboard restoration failed')
            return True


def copy_star_code(clipboard, click_copy, ocr_code, *, wait=lambda:None, stopped=lambda:False):
    from glen_shop_vision import normalize_star_code
    try: previous=clipboard.backup()
    except OSError: previous=None
    if previous is None:
        return normalize_star_code(ocr_code())
    owned=None
    try:
        if stopped() or not click_copy(): return ''
        for _ in range(8):
            if stopped(): return ''
            try: owned=clipboard.copied(previous[0])
            except OSError: owned=None
            if owned is not None:
                code=normalize_star_code(owned[1])
                if code: return code
                break
            wait()
        return normalize_star_code(ocr_code())
    finally:
        if owned is not None:
            try: clipboard.restore(owned,previous)
            except OSError:
                raise RuntimeError('Clipboard restoration could not be completed') from None

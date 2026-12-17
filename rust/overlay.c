#define COBJMACROS
// Static click-through windows on the GUI thread. No interaction or capture.
#include <windows.h>
static HWND frames[80];
static int count;
static void panel(int x,int y,int w,int h,int opacity) {
    if(count>=80) return;
    HWND f=CreateWindowExW(WS_EX_NOACTIVATE|WS_EX_TRANSPARENT|WS_EX_TOOLWINDOW|WS_EX_LAYERED|WS_EX_TOPMOST,
        L"STATIC",L"",WS_POPUP|SS_BLACKRECT,x,y,w,h,NULL,NULL,GetModuleHandleW(NULL),NULL);
    if(!f) return;
    if(!SetLayeredWindowAttributes(f,0,(BYTE)opacity,LWA_ALPHA)) {DestroyWindow(f);return;}
    frames[count++]=f;
    ShowWindow(f,SW_SHOWNOACTIVATE);
}
static BOOL CALLBACK monitor(HMONITOR m,HDC dc,LPRECT r,LPARAM data){
    (void)m;(void)dc;(void)data;
    int x=r->left,y=r->top,w=r->right-x,h=r->bottom-y;
    panel(x,y,w,h,14);
    panel(x,y,w,3,155);panel(x,r->bottom-3,w,3,155);
    panel(x,y,3,h,155);panel(r->right-3,y,3,h,155);
    return TRUE;
}
void zoop_overlay(int active,int refresh){
    if(active && !refresh && count) return;
    while(count) DestroyWindow(frames[--count]);
    if(active) EnumDisplayMonitors(NULL,NULL,monitor,0);
}

#include <shobjidl.h>
// Read only the literal target. Never resolve a shortcut, follow a network
// location, use a working directory from it or execute its arguments.
int zoop_link(const wchar_t *file, wchar_t *path, int capacity) {
    HRESULT hr=CoInitializeEx(NULL,COINIT_MULTITHREADED);
    if(FAILED(hr)) return 0;
    IShellLinkW *link=NULL;
    IPersistFile *store=NULL;
    wchar_t args[2048]={0};
    int ok=SUCCEEDED(CoCreateInstance(&CLSID_ShellLink,NULL,CLSCTX_INPROC_SERVER,&IID_IShellLinkW,(void**)&link))
        && SUCCEEDED(IShellLinkW_QueryInterface(link,&IID_IPersistFile,(void**)&store))
        && SUCCEEDED(IPersistFile_Load(store,file,STGM_READ))
        && SUCCEEDED(IShellLinkW_GetArguments(link,args,2048)) && !args[0]
        && IShellLinkW_GetPath(link,path,capacity,NULL,SLGP_RAWPATH)==S_OK;
    if(store) IPersistFile_Release(store);
    if(link) IShellLinkW_Release(link);
    CoUninitialize();
    return ok;
}

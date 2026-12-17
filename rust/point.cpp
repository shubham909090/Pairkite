#define _WIN32_WINNT 0x0A00
#define NTDDI_VERSION 0x0A000003
#include <wchar.h>
// Native x64 implementation of the PairkitePoint interface. Only report
// physical presence. Never inspect a key code or install an input hook.
#include <windows.h>
#include <uiautomation.h>
#include <stdio.h>
#include <errno.h>
#include <limits.h>

static LRESULT CALLBACK observe(HWND window, UINT message, WPARAM w, LPARAM l) {
    if (message == WM_INPUT) {
        RAWINPUTHEADER header{};
        UINT size = sizeof(header);
        auto handle = reinterpret_cast<HRAWINPUT>(l);
        if (GetRawInputData(handle, RID_HEADER, &header, &size, sizeof(header)) == sizeof(header)
                && header.hDevice) {
            if (header.dwType == RIM_TYPEKEYBOARD) puts("key");
            if (header.dwType == RIM_TYPEMOUSE) {
                RAWINPUT raw{};
                size = sizeof(raw);
                if (GetRawInputData(handle, RID_INPUT, &raw, &size, sizeof(header)) == sizeof(raw)
                        && (raw.data.mouse.usButtonFlags & 0x0d55)) puts("pointer");
            }
            fflush(stdout);
        }
    }
    return DefWindowProcW(window, message, w, l);
}
static DWORD WINAPI parent(void*) {
    char byte;
    DWORD count;
    ReadFile(GetStdHandle(STD_INPUT_HANDLE), &byte, 1, &count, nullptr);
    ExitProcess(0);
}
static int presence() {
    WNDCLASSW cls{};
    cls.lpfnWndProc = observe;
    cls.hInstance = GetModuleHandleW(nullptr);
    cls.lpszClassName = L"ZoopPresence";
    if (!RegisterClassW(&cls)) return 1;
    HWND window = CreateWindowW(cls.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE,
                                nullptr, cls.hInstance, nullptr);
    RAWINPUTDEVICE devices[] = {{1, 2, RIDEV_INPUTSINK, window},{1, 6, RIDEV_INPUTSINK, window}};
    if (!window || !RegisterRawInputDevices(devices, 2, sizeof(devices[0]))) return 1;
    HANDLE thread = CreateThread(nullptr, 0, parent, nullptr, 0, nullptr);
    if (!thread) return 1;
    CloseHandle(thread);
    puts("ready");
    fflush(stdout);
    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) DispatchMessageW(&msg);
    return 0;
}
static bool matches(HWND window, DWORD pid, POINT p) {
    DWORD owner = 0;
    wchar_t cls[256];
    return GetForegroundWindow() == window && GetWindowThreadProcessId(window, &owner)
        && owner == pid && GetAncestor(WindowFromPoint(p), GA_ROOT) == window
        && GetClassNameW(window, cls, 256) && wcscmp(cls, L"#32770") != 0;
}
static bool visibleField(DWORD pid) {
    if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return false;
    IUIAutomation* ui = nullptr;
    IUIAutomationElement* field = nullptr;
    BOOL password = TRUE;
    int owner = 0;
    bool ok = SUCCEEDED(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER,
                     IID_PPV_ARGS(&ui))) && ui && SUCCEEDED(ui->GetFocusedElement(&field)) && field
        && SUCCEEDED(field->get_CurrentIsPassword(&password)) && !password
        && SUCCEEDED(field->get_CurrentProcessId(&owner)) && DWORD(owner) == pid;
    if (field) field->Release();
    if (ui) ui->Release();
    CoUninitialize();
    return ok;
}
int wmain(int argc, wchar_t** argv) {
    if (argc == 2 && !wcscmp(argv[1], L"--presence")) return presence();
    if ((argc != 5 && argc != 6) || (argc == 6 && wcscmp(argv[5], L"1"))) return 1;
    long long args[4];
    for (int i=0; i<4; ++i) {
        wchar_t* end;
        errno=0;
        args[i]=wcstoll(argv[i+1], &end, 10);
        if (errno || end==argv[i+1] || *end || (i<2 && args[i]<=0)
            || (i && (args[i]<INT_MIN || args[i]>INT_MAX))) return 1;
    }
    HWND window = reinterpret_cast<HWND>(args[0]);
    DWORD pid = DWORD(args[1]);
    POINT p{LONG(args[2]), LONG(args[3])}, client=p, actual{};
    wchar_t text[256];
    int length=0;
    if (argc==6) {
        char input[1025];
        int bytes=int(fread(input,1,sizeof(input),stdin));
        if (bytes<=0 || bytes>1024 || ferror(stdin)) return 1;
        length=MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,input,bytes,text,256);
        if (!length) return 1;
        for(int i=0;i<length;++i) if(text[i]<32 || text[i]==127) return 1;
    }
    if (!SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) return 1;
    RECT bounds{};
    if (!GetClientRect(window,&bounds) || !matches(window,pid,p)
        || !ScreenToClient(window,&client) || !PtInRect(&bounds,client)) return 5;
    auto unchanged=[&]{ return GetCursorPos(&actual) && actual.x==p.x && actual.y==p.y && matches(window,pid,p); };
    if (!SetCursorPos(p.x,p.y) || !unchanged()) return 6;
    INPUT clicks[2]{};
    clicks[0].mi.dwFlags=MOUSEEVENTF_LEFTDOWN;
    clicks[1].mi.dwFlags=MOUSEEVENTF_LEFTUP;
    if (SendInput(2,clicks,sizeof(INPUT))!=2) return 7;
    if (!length) return 0;
    Sleep(100);
    if (!visibleField(pid) || !unchanged()) return 8;
    INPUT keys[512]{};
    for(int i=0;i<length*2;i++) {
        keys[i].type=INPUT_KEYBOARD;
        keys[i].ki.wScan=text[i/2];
        keys[i].ki.dwFlags=KEYEVENTF_UNICODE | (i%2 ? KEYEVENTF_KEYUP : 0);
    }
    return SendInput(length*2,keys,sizeof(INPUT))==UINT(length*2) ? 0 : 9;
}

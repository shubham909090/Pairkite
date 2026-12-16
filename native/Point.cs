// Only one click in the client area of the visible, foreground, host-shared
// window. No activation, fallback target, or elevation. Coordinates are pixels
// of the bounded photo, not desktop coordinates.
using System;
using System.Runtime.InteropServices;
class PointAction {
  [StructLayout(LayoutKind.Sequential)] struct Rect {public int l,t,r,b;}
  [StructLayout(LayoutKind.Sequential)] struct Point {public int x,y;}
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w,uint flag);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr w,ref Point point);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w,out Rect r);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr w,uint key,out Rect v,int size);
  [StructLayout(LayoutKind.Sequential)] struct Input {
    public uint type; public Mouse mouse;
  }
  [StructLayout(LayoutKind.Sequential)] struct Mouse {
    public int x,y; public uint data,flags,time; public IntPtr extra;
  }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, Input[] inputs,int size);
  static bool Matches(IntPtr w,int pid,Point p) {
    int owner;
    return GetForegroundWindow()==w && GetWindowThreadProcessId(w,out owner)!=0 && owner==pid &&
      GetAncestor(WindowFromPoint(p),2)==w;
  }
  static int Main(string[] args) {
    if(args.Length!=6 && args.Length!=7) return 1;
    string text="";
    if(args.Length==7){
      using(var reader=new System.IO.StreamReader(Console.OpenStandardInput(),System.Text.Encoding.UTF8)) text=reader.ReadToEnd();
      if(text.Length<1||text.Length>256)return 1;
    }
    long id=long.Parse(args[0]); int pid=int.Parse(args[1]), width=int.Parse(args[2]),height=int.Parse(args[3]);
    int x=int.Parse(args[4]), y=int.Parse(args[5]);
    if(id<=0||pid<=0||x<0||x>=width||y<0||y>=height)return 2;
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    var w=new IntPtr(id);
    Rect box,client;
    if(DwmGetWindowAttribute(w,9,out box,16)!=0 || !GetClientRect(w,out client))return 3;
    int dx=box.r-box.l, dy=box.b-box.t;
    if(dx<=0||dy<=0||Math.Abs((double)dx*height/width-dy)>3)return 4;
    var p=new Point{x=box.l+(int)((x+0.5)*dx/width),y=box.t+(int)((y+0.5)*dy/height)};
    Point c=p, actual;
    if(!Matches(w,pid,p)||!ScreenToClient(w,ref c)||c.x<0||c.y<0||c.x>=client.r||c.y>=client.b)return 5;
    if(!SetCursorPos(p.x,p.y)||!GetCursorPos(out actual)||actual.x!=p.x||actual.y!=p.y||!Matches(w,pid,p))return 6;
    var events=new Input[2]; events[0].mouse.flags=2; events[1].mouse.flags=4;
    int size=Marshal.SizeOf(typeof(Input));
    if(SendInput(2,events,size)!=2)return 7;
    if(text.Length==0)return 0;
    System.Threading.Thread.Sleep(100);
    if(!Matches(w,pid,p)||!GetCursorPos(out actual)||actual.x!=p.x||actual.y!=p.y)return 8;
    // KEYEVENTF_UNICODE delivers literal text only. INPUT's union begins
    // at mouse.x, with wVk=0 and wScan in the high half of that DWORD.
    var keys=new Input[2*text.Length];
    for(int i=0;i<keys.Length;i++){
      keys[i].type=1;
      keys[i].mouse.x=((int)text[i/2])<<16;
      keys[i].mouse.y=4|(i%2==0?0:2);
    }
    return SendInput((uint)keys.Length,keys,size)==keys.Length?0:9;
  }
}

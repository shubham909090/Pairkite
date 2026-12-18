// One verified foreground gesture. The host maps photo coordinates to native
// display pixels. No activation, fallback target, or elevation.
using System;
using System.Runtime.InteropServices;
class PointAction {
  [StructLayout(LayoutKind.Sequential)] struct Rect {public int l,t,r,b;}
  [StructLayout(LayoutKind.Sequential)] struct Point {public int x,y;}
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr w,System.Text.StringBuilder name,int capacity);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w,uint flag);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr w,ref Point point);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w,out Rect r);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
  [StructLayout(LayoutKind.Sequential)] struct Input {
    public uint type; public Mouse mouse;
  }
  [StructLayout(LayoutKind.Sequential)] struct Mouse {
    public int x,y; public uint data,flags,time; public IntPtr extra;
  }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, Input[] inputs,int size);
  static bool VisibleField(int pid) {
    try {
      var field=System.Windows.Automation.AutomationElement.FocusedElement;
      return field!=null && field.Current.ProcessId==pid && !field.Current.IsPassword;
    } catch { return false; }
  }
  static bool Matches(IntPtr w,int pid,Point p) {
    int owner;
    return GetForegroundWindow()==w && GetWindowThreadProcessId(w,out owner)!=0 && owner==pid &&
      GetAncestor(WindowFromPoint(p),2)==w;
  }
  // A passive session-only signal. Never register a hook, suppress input or inspect a key.
  [StructLayout(LayoutKind.Sequential)] struct Device {
    public ushort page, usage; public uint flags; public IntPtr target;
  }
  [StructLayout(LayoutKind.Sequential)] struct Header {
    public uint kind, size; public IntPtr device, param;
  }
  [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(Device[] list, uint n, uint bytes);
  [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr handle, uint command, IntPtr data, ref uint bytes, uint headerSize);
  sealed class Presence : System.Windows.Forms.NativeWindow {
    readonly int size=Marshal.SizeOf(typeof(Header));
    public bool Start() {
      CreateHandle(new System.Windows.Forms.CreateParams { Parent=new IntPtr(-3) });
      Device mouse=new Device {page=1,usage=2,flags=0x100,target=Handle};
      Device keys=new Device {page=1,usage=6,flags=0x100,target=Handle};
      return RegisterRawInputDevices(new Device[]{mouse,keys},2,(uint)Marshal.SizeOf(typeof(Device)));
    }
    protected override void WndProc(ref System.Windows.Forms.Message msg) {
      if(msg.Msg==0xff) {
        IntPtr ptr=Marshal.AllocHGlobal(size+24);
        try {
          uint bytes=(uint)size;
          // RID_HEADER only. Ignore synthetic input and mouse movement.
          if(GetRawInputData(msg.LParam,0x10000005,ptr,ref bytes,(uint)size)==size) {
            Header h=(Header)Marshal.PtrToStructure(ptr,typeof(Header));
            if(h.device!=IntPtr.Zero) {
              if(h.kind==1) Console.WriteLine("key");
              if(h.kind==0) {
                bytes=(uint)(size+24);
                if(GetRawInputData(msg.LParam,0x10000003,ptr,ref bytes,(uint)size)==size+24 &&
                   (Marshal.ReadInt16(ptr,size+4)&0x0d55)!=0) Console.WriteLine("pointer");
              }
            }
          }
        } finally { Marshal.FreeHGlobal(ptr); }
      }
      base.WndProc(ref msg);
    }
  }
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int metric);
  static int Main(string[] args) {
    if(args.Length==1 && args[0]=="--presence") {
      var observer=new Presence();
      if(!observer.Start()) return 1;
      var parent=new System.Threading.Thread(() => {Console.OpenStandardInput().ReadByte(); Environment.Exit(0);});
      parent.IsBackground=true;
      parent.Start();
      Console.WriteLine("ready");
      System.Windows.Forms.Application.Run();
      GC.KeepAlive(observer);
      return 0;
    }
    string mode=args.Length>4?args[4]:"click";
    if(args.Length!=(mode=="drop"?9:mode=="drag"?7:mode=="click"?4:5) ||
       Array.IndexOf(new[]{"drop","drag","hover","double","right","click","1"},mode)<0)return 1;
    string text="";
    if(mode=="1"){
      using(var reader=new System.IO.StreamReader(Console.OpenStandardInput(),System.Text.Encoding.UTF8)) text=reader.ReadToEnd();
      if(text.Length<1||text.Length>256)return 1;
    }
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    var w=new IntPtr(long.Parse(args[0]));
    int pid=int.Parse(args[1]);
    var p=new Point{x=int.Parse(args[2]),y=int.Parse(args[3])};
    Rect client;
    var cls=new System.Text.StringBuilder(256);
    if(GetClassName(w,cls,cls.Capacity)==0||cls.ToString()=="#32770")return 5;
    if(!GetClientRect(w,out client))return 3;
    Point c=p, actual;
    if(!Matches(w,pid,p)||!ScreenToClient(w,ref c)||c.x<0||c.y<0||c.x>=client.r||c.y>=client.b)return 5;
    if(!SetCursorPos(p.x,p.y)||!GetCursorPos(out actual)||actual.x!=p.x||actual.y!=p.y||!Matches(w,pid,p))return 6;
    if(mode=="hover")return 0;
    if(mode=="drag"||mode=="drop")System.Threading.Thread.Sleep(65);
    var events=new Input[mode=="drag"||mode=="drop"?18:mode=="double"?4:2];
    events[0].mouse.flags=mode=="right"?8u:2u;
    events[events.Length-1].mouse.flags=mode=="right"?16u:4u;
    if(mode=="double"){events[1].mouse.flags=4;events[2].mouse.flags=2;}
    if(mode=="drag"||mode=="drop"){
      int x=int.Parse(args[5]), y=int.Parse(args[6]);
      if(mode=="drop"){
        var dest=new IntPtr(long.Parse(args[7]));
        var end=new Point{x=x,y=y};
        int owner;
        Rect area;
        if(dest==w || GetAncestor(WindowFromPoint(end),2)!=dest ||
           GetWindowThreadProcessId(dest,out owner)==0 || owner!=int.Parse(args[8]) ||
           GetClassName(dest,cls,cls.Capacity)==0||cls.ToString()=="#32770"||
           !GetClientRect(dest,out area)||!ScreenToClient(dest,ref end)||end.x<0||end.y<0||end.x>=area.r||end.y>=area.b)return 5;
      }
      int left=GetSystemMetrics(76), top=GetSystemMetrics(77), width=GetSystemMetrics(78), height=GetSystemMetrics(79);
      if(width<=0||height<=0||(x==p.x&&y==p.y))return 5;
      for(int i=1;i<=16;i++){
        Point next=new Point{x=(int)(p.x+((long)x-p.x)*i/16),y=(int)(p.y+((long)y-p.y)*i/16)};
        Point local=next;
        if(mode=="drag"&&(!Matches(w,pid,next)||!ScreenToClient(w,ref local)||local.x<0||local.y<0||local.x>=client.r||local.y>=client.b))return 5;
        events[i].mouse.flags=0xE001;
        events[i].mouse.x=(int)((((long)next.x-left)*65536+32768)/width);
        events[i].mouse.y=(int)((((long)next.y-top)*65536+32768)/height);
      }
    }
    int size=Marshal.SizeOf(typeof(Input));
    if(!Matches(w,pid,p)||!GetCursorPos(out actual)||actual.x!=p.x||actual.y!=p.y)return 6;
    // Keep press/release together so cancellation cannot strand a held button.
    if(SendInput((uint)events.Length,events,size)!=events.Length)return 7;
    if(text.Length==0)return 0;
    System.Threading.Thread.Sleep(100);
    if(!VisibleField(pid)||!Matches(w,pid,p)||!GetCursorPos(out actual)||actual.x!=p.x||actual.y!=p.y)return 8;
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

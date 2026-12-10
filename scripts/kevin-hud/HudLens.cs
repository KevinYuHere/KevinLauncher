// The OS composites only these displaced, polygon-clipped regions. No screen
// pixels are returned to this process or to a theme. The neutral table of the
// crystal is a hole in the layer and stays fully transparent.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

internal static class HudLens
{
    [StructLayout(LayoutKind.Sequential)] internal struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] internal struct Rect { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct Msg {
        public IntPtr Window; public uint Id; public UIntPtr W; public IntPtr L; public uint Time; public Point P; public uint Private;
    }
    [DllImport("Magnification.dll")] static extern bool MagInitialize();
    [DllImport("Magnification.dll")] static extern bool MagUninitialize();
    [DllImport("Magnification.dll")] static extern bool MagSetWindowFilterList(IntPtr window, int mode, int count, IntPtr[] excluded);
    [DllImport("Magnification.dll")] static extern bool MagSetWindowSource(IntPtr window, Rect source);
    [DllImport("Magnification.dll")] static extern bool MagSetWindowTransform(IntPtr window, float[] matrix);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(uint ex, string cls, string text, uint style, int x,int y,int w,int h,IntPtr parent,IntPtr menu,IntPtr instance,IntPtr param);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x,int y,int width,int height,uint flags);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr window,uint color,byte alpha,uint flags);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window,int show);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window,out Rect rect);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window,uint command);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool PeekMessage(out Msg message,IntPtr window,uint first,uint last,uint remove);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref Msg message);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref Msg message);
    [DllImport("user32.dll")] static extern bool InvalidateRect(IntPtr window,IntPtr rect,bool erase);
    [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr window,IntPtr region,bool redraw);
    [DllImport("gdi32.dll")] static extern IntPtr CreatePolygonRgn(Point[] points,int count,int mode);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int left,int top,int right,int bottom);
    [DllImport("gdi32.dll")] static extern int CombineRgn(IntPtr dest,IntPtr a,IntPtr b,int mode);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr handle);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);

    sealed class Face { public double[] Values; public IntPtr Window; public Rect Source; }
    static volatile bool stopped;
    static readonly IntPtr Zero = IntPtr.Zero;

    // The UI thread can freely drain magnifier/DWM messages. EOF also takes
    // down the layer if the launcher crashes or quits without sending a stop.
    internal static int Run(string[] args) {
        long raw; uint pid; byte opacity;
        if (args.Length != 5 || !long.TryParse(args[1], out raw) || raw <= 0 ||
            !uint.TryParse(args[2],out pid) || !byte.TryParse(args[3],out opacity) || opacity == 0) return 2;
        IntPtr hud = new IntPtr(raw); uint actual;
        if (GetWindowThreadProcessId(hud,out actual) == 0 || actual != pid) return 2;
        string[] rows=args[4].Split(';');
        if (rows.Length > 12) return 2;
        List<Face> faces=new List<Face>();
        foreach(string row in rows) {
            string[] words=row.Split(','); double[] v=new double[words.Length];
            if (words.Length < 8 || words.Length > 14 || words.Length % 2 != 0) return 2;
            for (int i=0;i<v.Length;i++) {
                if (!double.TryParse(words[i],NumberStyles.Float,CultureInfo.InvariantCulture,out v[i]) ||
                    double.IsNaN(v[i]) || (i<2 ? Math.Abs(v[i])>8 : v[i]<0||v[i]>1)) return 2;
            }
            faces.Add(new Face {Values=v});
        }
        if (!MagInitialize()) return 3;
        IntPtr host=Zero;
        try {
            // NOACTIVATE | LAYERED | TOOLWINDOW | TRANSPARENT. The HUD is
            // separately excluded to avoid sampling its lettering recursively.
            host=CreateWindowEx(0x080800a0,"STATIC","",0x82000000,0,0,1,1,Zero,Zero,Zero,Zero);
            if (host==Zero || !SetLayeredWindowAttributes(host,0,opacity,2)) return 3;
            foreach(Face face in faces) {
                face.Window=CreateWindowEx(0,"Magnifier","",0x50000000,0,0,1,1,host,Zero,Zero,Zero);
                if (face.Window==Zero || !MagSetWindowTransform(face.Window,new float[]{1,0,0,0,1,0,0,0,1}) ||
                    !MagSetWindowFilterList(face.Window,0,2,new IntPtr[]{hud,host})) return 3;
            }
            // Track the existing non-activating HUD; never raise the game or
            // the launcher, and never give this backing window keyboard focus.
            Thread reader=new Thread(delegate() { try { Console.In.ReadLine(); } finally { stopped=true; } });
            reader.IsBackground=true; reader.Start();
            Rect previous=new Rect(); uint previousDpi=0;
            while (!stopped && GetWindowThreadProcessId(hud,out actual)!=0 && actual==pid) {
                Msg message;
                while(PeekMessage(out message,Zero,0,0,1)) { TranslateMessage(ref message); DispatchMessage(ref message); }
                Rect r;
                if (!IsWindowVisible(hud) || IsIconic(hud) || !GetWindowRect(hud,out r)) {
                    ShowWindow(host,0); previousDpi=0; Thread.Sleep(60); continue;
                }
                uint dpi=GetDpiForWindow(hud);
                if (r.R<=r.L || r.B<=r.T || r.R-r.L>8192 || r.B-r.T>2048) return 3;
                if (previousDpi!=dpi || !r.Equals(previous)) {
                    if (!Layout(host,faces,r,dpi / 96.0)) return 3;
                    previous=r; previousDpi=dpi;
                }
                if (!IsWindowVisible(host) || GetWindow(host,3)!=hud) {
                    if (!SetWindowPos(host,hud,r.L,r.T,r.R-r.L,r.B-r.T,0x0050)) return 3;
                }
                foreach(Face face in faces) {
                    if (!MagSetWindowSource(face.Window,face.Source)) return 3;
                    InvalidateRect(face.Window,Zero,false);
                }
                Thread.Sleep(66);
            }
            return 0;
        } finally {
            if(host!=Zero) DestroyWindow(host);
            MagUninitialize();
        }
    }
    static bool SetRegion(IntPtr window,IntPtr region) {
        if(region!=Zero && SetWindowRgn(window,region,false)!=0) return true;
        if(region!=Zero) DeleteObject(region);
        return false;
    }
    static bool Layout(IntPtr host,List<Face> faces,Rect r,double dpi) {
        int w=r.R-r.L,h=r.B-r.T;
        IntPtr union=CreateRectRgn(0,0,0,0);
        if(union==Zero) return false;
        try {
            foreach(Face face in faces) {
                double[] v=face.Values;
                Point[] p=new Point[(v.Length-2)/2]; int l=w,t=h,right=0,bottom=0;
                for(int i=0;i<p.Length;i++) {
                    int x=(int)Math.Round(w*v[2+2*i]), y=(int)Math.Round(h*v[3+2*i]);
                    p[i]=new Point{X=x,Y=y};
                    l=Math.Min(l,x); t=Math.Min(t,y); right=Math.Max(right,x); bottom=Math.Max(bottom,y);
                }
                IntPtr poly=CreatePolygonRgn(p,p.Length,1);
                if(poly==Zero) return false;
                int merged=CombineRgn(union,union,poly,2); DeleteObject(poly);
                if(merged==0) return false;
                for(int i=0;i<p.Length;i++) { p[i].X-=l; p[i].Y-=t; }
                if(!SetRegion(face.Window,CreatePolygonRgn(p,p.Length,1))) return false;
                if(!SetWindowPos(face.Window,Zero,l,t,Math.Max(1,right-l),Math.Max(1,bottom-t),0x14)) return false;
                int dx=(int)Math.Round(dpi*v[0]),dy=(int)Math.Round(dpi*v[1]);
                face.Source=new Rect {L=r.L+l+dx,T=r.T+t+dy,R=r.L+right+dx,B=r.T+bottom+dy};
            }
            IntPtr transfer=union; union=Zero;
            if(!SetRegion(host,transfer)) return false;
            return SetWindowPos(host,Zero,r.L,r.T,w,h,0x14);
        } finally { if(union!=Zero) DeleteObject(union); }
    }
}

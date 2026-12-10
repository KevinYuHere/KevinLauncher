// No SwitchDesktop, SetForegroundWindow, screen DC, or screen capture.
// Every window and every pixel probe belongs to a newly created non-input desktop.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class PrivateLensFixture
{
    // Hosted Windows can be slow enough that a healthy run needs more than the
    // old fixed waits, while a wedged PrintWindow/magnifier must still fail
    // with a useful stage instead of the runner's opaque ETIMEDOUT.
    const int DeadlineMs = 30000;
    static readonly Stopwatch Clock = Stopwatch.StartNew();
    static readonly ManualResetEvent Done = new ManualResetEvent(false);
    static volatile string Stage = "starting";
    static void Note(string stage) {
        Stage = stage;
        Console.WriteLine("[fixture +" + Clock.ElapsedMilliseconds + "ms] " + stage);
    }
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,int flags,uint access,IntPtr security);
    [DllImport("user32.dll", SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window,int command);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent,IntPtr after,string cls,string title);
    [DllImport("user32.dll")] static extern long GetWindowLongPtrW(IntPtr window,int index);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window,IntPtr dc,uint flags);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window,out HudLens.Rect bounds);
    [DllImport("user32.dll")] static extern int GetWindowRgn(IntPtr window,IntPtr region);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int a,int b,int c,int d);
    [DllImport("gdi32.dll")] static extern bool PtInRegion(IntPtr region,int x,int y);
    [DllImport("gdi32.dll")] static extern int GetRgnBox(IntPtr region,out HudLens.Rect box);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("Magnification.dll")] static extern bool MagGetWindowSource(IntPtr window,out HudLens.Rect source);
    [DllImport("Magnification.dll")] static extern int MagGetWindowFilterList(IntPtr window,out int mode,int count,[Out] IntPtr[] excluded);
    sealed class BlockingInput : TextReader {
        public readonly ManualResetEvent Closed=new ManualResetEvent(false);
        public override string ReadLine() { Closed.WaitOne(); return null; }
    }
    sealed class Plate : Form {
        internal bool Checker, Inverted;
        internal int Cell = 4;
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams {
            get {var p=base.CreateParams;p.ExStyle|=0x08000080;return p;}
        }
        protected override void OnPaint(PaintEventArgs e) {
            if(!Checker) {base.OnPaint(e);return;}
            for(int y=0;y<Height;y+=Cell) for(int x=0;x<Width;x+=Cell)
                e.Graphics.FillRectangle((((x/Cell+y/Cell)%2==0)^Inverted)?Brushes.Red:Brushes.Blue,x,y,Cell,Cell);
        }
    }
    // One declared generic facet, mapped to the same pixel grid HudLens.Layout
    // uses. The fixture matches every magnifier surface back to one of these
    // before it looks at a single pixel.
    sealed class ExpectedFace {
        internal int Dx, Dy, Left, Top, Width, Height;
        internal bool Used;
    }
    static List<ExpectedFace> ParseFaces(string geometry,double scale,int width,int height) {
        var faces=new List<ExpectedFace>();
        foreach(string row in geometry.Split(';')) {
            string[] words=row.Split(',');
            double[] values=new double[words.Length];
            for(int i=0;i<values.Length;i++)
                values[i]=double.Parse(words[i],CultureInfo.InvariantCulture);
            int dx=(int)Math.Round(scale*values[0]),dy=(int)Math.Round(scale*values[1]);
            int left=width,top=height,right=0,bottom=0;
            for(int i=2;i<values.Length;i+=2) {
                int x=(int)Math.Round(width*values[i]),y=(int)Math.Round(height*values[i+1]);
                left=Math.Min(left,x);top=Math.Min(top,y);
                right=Math.Max(right,x);bottom=Math.Max(bottom,y);
            }
            faces.Add(new ExpectedFace {Dx=dx,Dy=dy,Left=left,Top=top,
                Width=Math.Max(1,right-left),Height=Math.Max(1,bottom-top)});
        }
        return faces;
    }
    static void Pump(int ms) {
        var clock=Stopwatch.StartNew();
        while(clock.ElapsedMilliseconds<ms) {Application.DoEvents();Thread.Sleep(5);}
    }
    static void Check(bool yes,string what) {if(!yes) throw new Exception(what);}
    static int Main(string[] args) {
        // Bound the whole fixture independently of the host: PrintWindow and
        // the system magnifier are synchronous user32 calls that can stall on a
        // private desktop with no DWM present target.
        var watchdog=new Thread(delegate(){
            if(!Done.WaitOne(DeadlineMs)) {
                Console.Error.WriteLine("fixture deadline ("+DeadlineMs+"ms) at "+Stage);
                Console.Error.Flush();Console.Out.Flush();
                Environment.Exit(3);
            }
        });
        watchdog.IsBackground=true;
        watchdog.Start();
        try {return RunMain(args);}
        finally {Done.Set();}
    }
    static int RunMain(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Note("creating private desktop");
        IntPtr desktop=CreateDesktop("KevinLensTest-"+Guid.NewGuid().ToString("N"),IntPtr.Zero,IntPtr.Zero,0,0x1ff,IntPtr.Zero);
        if(desktop==IntPtr.Zero) return 70;
        Exception failure=null;
        var thread=new Thread(delegate(){
            try {
                Check(SetThreadDesktop(desktop),"fixture desktop "+Marshal.GetLastWin32Error());
                Note("private desktop ready");
                Run(desktop,args.Length==1?args[0]:null);
            } catch(Exception e) {failure=e;}
        });
        thread.Start();thread.Join();
        CloseDesktop(desktop);
        if(failure!=null) {Console.Error.WriteLine(failure);return 1;} return 0;
    }
    static void VerifyPlates(IntPtr host, Plate hud, Plate source, string geometry) {
        HudLens.Rect hudBounds;
        Check(GetWindowRect(hud.Handle,out hudBounds),"hud bounds");
        int hudWidth=hudBounds.R-hudBounds.L, hudHeight=hudBounds.B-hudBounds.T;
        double scale=GetDpiForWindow(hud.Handle)/96.0;
        List<ExpectedFace> faces=ParseFaces(geometry,scale,hudWidth,hudHeight);
        // Magnifier child windows are created asynchronously by the system
        // compositor. Under parallel suite load the first host paint can arrive
        // before every child has its final bounds and displaced source. Wait for
        // the complete 12-facet mapping instead of trusting one fixed sleep.
        var plateWindows=new List<IntPtr>();
        Note("matching 12 optical plates");
        var settle=Stopwatch.StartNew();
        while(true) {
            plateWindows.Clear();
            foreach(ExpectedFace face in faces) face.Used=false;
            bool matched=true;
            for(IntPtr mag=FindWindowEx(host,IntPtr.Zero,"Magnifier",null);mag!=IntPtr.Zero;mag=FindWindowEx(host,mag,"Magnifier",null)) {
                HudLens.Rect bounds,crop;
                if(!GetWindowRect(mag,out bounds) || !MagGetWindowSource(mag,out crop)) {matched=false;break;}
                // Every surface must map to one declared generic facet: same
                // polygon bounds, same magnified size, and the exact pixel offset
                // the shared contract asks for at this DPI.
                int index=faces.FindIndex(delegate(ExpectedFace face) {
                    return !face.Used &&
                        bounds.L==hudBounds.L+face.Left && bounds.T==hudBounds.T+face.Top &&
                        bounds.R-bounds.L==face.Width && bounds.B-bounds.T==face.Height &&
                        crop.L==bounds.L+face.Dx && crop.T==bounds.T+face.Dy &&
                        crop.R-crop.L==face.Width && crop.B-crop.T==face.Height;
                });
                if(index<0) {matched=false;break;}
                faces[index].Used=true;
                plateWindows.Add(mag);
            }
            Stage="matching optical plates "+plateWindows.Count+"/"+faces.Count;
            if(matched && plateWindows.Count==faces.Count) break;
            if(settle.ElapsedMilliseconds>=8000)
                throw new Exception("plate displacement and polygon bounds after "+plateWindows.Count+"/"+faces.Count+" plates");
            Pump(25);
        }
        Note("optical plates matched");
        // Matching bounds proves layout, not that every magnifier has finished
        // its first paint. Let the private desktop settle before PrintWindow,
        // which is synchronous and can otherwise wait on an uninitialized
        // compositor child.
        Pump(250);
        int shifted=0, unexpected=0, plateIndex=0;
        foreach(IntPtr mag in plateWindows) {
            plateIndex++;
            Note("printing plate "+plateIndex+"/"+plateWindows.Count);
            HudLens.Rect bounds,crop;
            Check(GetWindowRect(mag,out bounds),"plate bounds");
            Check(MagGetWindowSource(mag,out crop),"plate source");
            int width=bounds.R-bounds.L, height=bounds.B-bounds.T;
            IntPtr region=CreateRectRgn(0,0,0,0);
            HudLens.Rect regionBox;
            try {
                Check(GetWindowRgn(mag,region)>0,"plate polygon");
                Check(GetRgnBox(region,out regionBox)>0,"plate polygon bounds");
                // A polygon's rasterized bounds need not touch (0,0): a
                // triangle with its right angle at the far corner starts a
                // few pixels in. The region must still be non-empty and stay
                // inside the declared window rectangle.
                Check(regionBox.L>=0&&regionBox.T>=0&&regionBox.R<=width&&regionBox.B<=height&&
                    regionBox.R>regionBox.L&&regionBox.B>regionBox.T,
                    "plate polygon stays inside its declared bounds");
                int samples=0, faceShifted=0, faceUnexpected=0, red=0, blue=0;
                using(var bitmap=new Bitmap(width,height))
                using(var graphics=Graphics.FromImage(bitmap)) {
                    var dc=graphics.GetHdc();try {PrintWindow(mag,dc,3);} finally{graphics.ReleaseHdc(dc);}
                    Stage="sampling plate "+plateIndex+"/"+plateWindows.Count;
                    for(int y=1;y<height-1;y++) for(int x=1;x<width-1;x++) {
                        if(!PtInRegion(region,x,y)) continue;
                        bool original=(((bounds.L-source.Left+x)/source.Cell+(bounds.T-source.Top+y)/source.Cell)%2)==0;
                        bool refracted=(((crop.L-source.Left+x)/source.Cell+(crop.T-source.Top+y)/source.Cell)%2)==0;
                        if(original==refracted) continue;
                        var col=bitmap.GetPixel(x,y);
                        if(Math.Abs(col.R-col.B)<90) continue;
                        samples++;
                        if(col.R>col.B) red++; else blue++;
                        if((col.R>col.B)==refracted) faceShifted++; else faceUnexpected++;
                    }
                }
                // A covered/overlapping plate or a wrong source origin cannot
                // hide behind "no samples": every declared facet must expose
                // both checker colours and mostly displaced pixels.
                Check(samples>=32,"discriminating checker pixels for every declared plane");
                Check(red>0&&blue>0,"both checker colours sampled on every declared plane");
                Check(faceShifted>faceUnexpected*3,"profile pixels follow displaced checkerboard on every declared plane");
                shifted+=faceShifted;unexpected+=faceUnexpected;
            } finally {DeleteObject(region);}
        }
        Check(plateWindows.Count==faces.Count&&faces.TrueForAll(delegate(ExpectedFace face) {return face.Used;}),"all declared planes");
        Console.WriteLine("private HUD profile: "+plateWindows.Count+" actual optical planes; "+shifted+" shifted / "+unexpected+" unshifted discriminating pixels");
        Check(shifted>unexpected*3,"profile pixels follow displaced checkerboard");
        Note("profile verified");
    }
    static void Run(IntPtr desktop,string geometry) {
        using(var source=new Plate{Checker=true,ShowInTaskbar=false,FormBorderStyle=FormBorderStyle.None,
            StartPosition=FormStartPosition.Manual,Bounds=new Rectangle(30,40,320,180)})
        using(var hud=new Plate{TopMost=true,ShowInTaskbar=false,FormBorderStyle=FormBorderStyle.None,
            StartPosition=FormStartPosition.Manual,Bounds=new Rectangle(70,80,128,40),
            BackColor=Color.Lime,TransparencyKey=Color.Lime}) {
            // The profile branch uses a 5px checker so no declared 2-5px
            // offset collapses to a whole number of cells on both axes at the
            // common DPIs; the moving-source branch below sets its own cell.
            if(geometry!=null) source.Cell=5;
            source.Show();hud.Show();source.Refresh();Pump(100);
            Note("fixture windows shown");
            IntPtr target=hud.Handle;var input=new BlockingInput();Console.SetIn(input);
            int exit=-1;
            var worker=new Thread(delegate() {
                if(!SetThreadDesktop(desktop)) {exit=70;return;}
                exit=HudLens.Run(new[]{"--lens",target.ToInt64().ToString(),Process.GetCurrentProcess().Id.ToString(),
                    "255",geometry??"4,0,0,0,1,0,1,1,0,1"});
            });
            worker.Start();
            try {
                IntPtr host=IntPtr.Zero,mag=IntPtr.Zero;
                for(int i=0;i<120&&mag==IntPtr.Zero;i++){
                    Pump(20);host=GetWindow(target,2);
                    if(host!=IntPtr.Zero) mag=FindWindowEx(host,IntPtr.Zero,"Magnifier",null);
                }
                Check(mag!=IntPtr.Zero,"system magnifier creation (exit "+exit+")");
                Note("system magnifier created");
                long ex=GetWindowLongPtrW(host,-20);
                Check((ex&0x080800a0)==0x080800a0,"click-through and nonactivating styles");
                var excluded=new IntPtr[4];int mode;
                Check(MagGetWindowFilterList(mag,out mode,excluded.Length,excluded)>=2&&mode==0&&
                    Array.IndexOf(excluded,hud.Handle)>=0&&Array.IndexOf(excluded,host)>=0,"recursive capture exclusions");
                Note("recursive capture exclusions verified");
                HudLens.Rect crop;int offset=(int)Math.Round(GetDpiForWindow(target)*4/96.0);
                Pump(180);
                if(geometry!=null) {
                    VerifyPlates(host,hud,source,geometry);
                    return;
                }
                Check(MagGetWindowSource(mag,out crop)&&crop.L==hud.Left+offset&&crop.T==hud.Top&&crop.R-crop.L==hud.Width,
                    "actual source rectangle "+crop.L+","+crop.T+" "+(crop.R-crop.L)+" vs "+hud.Bounds+" +"+offset);
                hud.Left+=8;Pump(260);
                Check(MagGetWindowSource(mag,out crop)&&crop.L==hud.Left+offset,"moving source rectangle");
                // Some private desktops have no DWM present target. Print only
                // this fixture's magnifier client, never a monitor or screen.
                source.Cell=offset;
                for(int pass=0;pass<2;pass++) {
                    source.Inverted=pass!=0;
                    source.Refresh();
                    Pump(220);
                    int expected=0,opposite=0;
                    using(var bitmap=new Bitmap(128,40))
                    using(var graphics=Graphics.FromImage(bitmap)) {
                        Stage="printing checker frame "+pass;
                        var dc=graphics.GetHdc();try {PrintWindow(mag,dc,3);} finally{graphics.ReleaseHdc(dc);}
                        Stage="sampling checker frame "+pass;
                        for(int y=2;y<36;y+=4) for(int x=2;x<124;x+=4) {
                            var col=bitmap.GetPixel(x,y);
                            if(Math.Abs(col.R-col.B)<90) continue;
                            bool red=((((crop.L-source.Left+x)/offset+(crop.T-source.Top+y)/offset)%2)==0)^source.Inverted;
                            if((col.R>col.B)==red) expected++; else opposite++;
                        }
                    }
                    Console.WriteLine("private HWND optics: exclusions, z-order, pointer transparency and moving source verified; checker frame "+pass+" samples "+expected+" shifted / "+opposite+" unshifted");
                    Check(expected+opposite==0 || expected>opposite*3,"observed checker pixels follow the source offset on frame "+pass);
                }
                input.Closed.Set();for(int i=0;i<100&&worker.IsAlive;i++) Pump(10);
                Check(!worker.IsAlive&&exit==0&&!IsWindow(host),"shutdown destroyed native surface");
            } finally {
                input.Closed.Set();
                for(int i=0;i<200&&worker.IsAlive;i++) Pump(10);
            }
        }
    }
}

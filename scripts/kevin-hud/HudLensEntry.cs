using System;
using System.Runtime.InteropServices;

internal static class HudLensEntry
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    private static int Main(string[] args)
    {
        if (args.Length != 5 || args[0] != "--lens") return 2;
        try
        {
            // Monitor-relative offsets use the same physical coordinate space as the HUD HWND.
            if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware();
        }
        catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
        return HudLens.Run(args);
    }
}

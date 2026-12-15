using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Diagnostics;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using System.Web.Script.Serialization;

public static class StandardGame {
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint pid);

    // Called by the host before writing the protected request to the pipe.
    public static bool IsWorkerClient(NamedPipeServerStream server, string expectedImage) {
        uint pid;
        if (!GetNamedPipeClientProcessId(server.SafePipeHandle, out pid) || pid > Int32.MaxValue) return false;
        using (var client = Process.GetProcessById((int)pid))
        using (var host = Process.GetCurrentProcess()) {
            return client.SessionId == host.SessionId && String.Equals(client.MainModule.FileName, expectedImage, StringComparison.OrdinalIgnoreCase);
        }
    }
    public sealed class Request {
        public string executable { get; set; }
        public string arguments { get; set; }
        public string cwd { get; set; }
        public Dictionary<string,string> env { get; set; }
        public string receipt { get; set; }
    }

    [STAThread]
    private static void Main(string[] args) {
        Guid channel;
        if (args.Length != 1 || !Guid.TryParseExact(args[0], "D", out channel)) return;
        try {
            using (var pipe = new NamedPipeClientStream(".", "KevinLauncher.Game." + channel, PipeDirection.InOut)) {
                pipe.Connect(5000);
                using (var reader = new StreamReader(pipe))
                using (var writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true }) {
                    try {
                        using (var identity = WindowsIdentity.GetCurrent()) {
                            if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                                throw new InvalidOperationException();
                        }
                        var data = ProtectedData.Unprotect(Convert.FromBase64String(reader.ReadLine()), null, DataProtectionScope.CurrentUser);
                        var request = new JavaScriptSerializer().Deserialize<Request>(Encoding.UTF8.GetString(data));
                        Guid proof;
                        if (!Guid.TryParseExact(request.receipt, "D", out proof) || !Path.IsPathRooted(request.executable) ||
                            request.executable.StartsWith(@"\\") || !String.Equals(Path.GetExtension(request.executable), ".exe", StringComparison.OrdinalIgnoreCase))
                            throw new InvalidDataException();
                        var start = new ProcessStartInfo(request.executable, request.arguments) {
                            WorkingDirectory = request.cwd, UseShellExecute = false
                        };
                        foreach (var item in request.env) start.EnvironmentVariables[item.Key] = item.Value;
                        using (var child = Process.Start(start)) {
                            if (!child.HasExited) {
                                try {
                                    if (!String.Equals(child.MainModule.FileName, request.executable, StringComparison.OrdinalIgnoreCase))
                                        throw new InvalidDataException();
                                } catch (InvalidOperationException) { if (!child.HasExited) throw; }
                            }
                            writer.WriteLine(proof + "/" + child.Id);
                        }
                    } catch { writer.WriteLine("failed"); }
                }
            }
        } catch { /* The granting launcher disappeared, or the local session was unavailable. */ }
    }
}

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Xml;
using Microsoft.Win32;

namespace KevinLauncher.Beta311Bridge
{
    internal sealed class BridgeFailure : Exception
    {
        internal readonly int ExitCode;
        internal BridgeFailure(int exitCode, string message) : base(message) { ExitCode = exitCode; }
    }

    internal sealed class FileSpec
    {
        internal readonly string RelativePath;
        internal readonly long Size;
        internal readonly string Sha256;
        internal FileSpec(string relativePath, long size, string sha256)
        {
            RelativePath = relativePath;
            Size = size;
            Sha256 = sha256;
        }
    }

    internal sealed class TextSpec
    {
        internal readonly string RelativePath;
        internal readonly long LocalSize;
        internal readonly string LocalSha256;
        internal readonly long PublicSize;
        internal readonly string PublicSha256;
        internal TextSpec(string relativePath, long localSize, string localSha256, long publicSize, string publicSha256)
        {
            RelativePath = relativePath;
            LocalSize = localSize;
            LocalSha256 = localSha256;
            PublicSize = publicSize;
            PublicSha256 = publicSha256;
        }
    }

    internal sealed class SourceInput
    {
        internal readonly string RelativePath;
        internal readonly long Size;
        internal readonly string Sha256;
        internal readonly string Base64;
        internal SourceInput(string relativePath, long size, string sha256, string base64)
        {
            RelativePath = relativePath;
            Size = size;
            Sha256 = sha256;
            Base64 = base64;
        }
    }

    internal sealed class Options
    {
        internal bool Help;
        internal bool Quiet;
        internal string TestDirectory;

        internal static Options Parse(string[] args)
        {
            Options options = new Options();
            for (int index = 0; index < args.Length; index++)
            {
                string argument = args[index];
                if (argument == "--help" || argument == "-h" || argument == "/?" || argument == "/help")
                {
                    options.Help = true;
                    continue;
                }
                if (argument == "--quiet" || argument == "/quiet")
                {
                    options.Quiet = true;
                    continue;
                }
                if (argument.StartsWith("--test-dir=", StringComparison.OrdinalIgnoreCase))
                {
                    options.TestDirectory = argument.Substring("--test-dir=".Length);
                    continue;
                }
                if (argument.StartsWith("--test-dir:", StringComparison.OrdinalIgnoreCase))
                {
                    options.TestDirectory = argument.Substring("--test-dir:".Length);
                    continue;
                }
                if (argument == "--test-dir" || argument == "/test-dir")
                {
                    if (index + 1 >= args.Length) throw new BridgeFailure(ExitCodes.Usage, "缺少测试目录参数");
                    options.TestDirectory = args[++index];
                    continue;
                }
                throw new BridgeFailure(ExitCodes.Usage, "无法识别参数：" + argument);
            }
            if (options.TestDirectory != null && options.TestDirectory.Length == 0)
                throw new BridgeFailure(ExitCodes.Usage, "测试目录不能为空");
            return options;
        }
    }

    internal static class ExitCodes
    {
        internal const int Ok = 0;
        internal const int Usage = 2;
        internal const int Registry = 3;
        internal const int Safety = 4;
        internal const int Version = 5;
        internal const int Host = 6;
        internal const int Descriptor = 7;
        internal const int Write = 8;
        internal const int Unexpected = 9;
    }

    internal static class PathGuard
    {
        private const uint ShareAll = 0x00000007;
        private const uint OpenExisting = 3;
        private const uint BackupSemantics = 0x02000000;
        private static readonly IntPtr InvalidHandle = new IntPtr(-1);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateFileW(
            string fileName, uint desiredAccess, uint shareMode, IntPtr securityAttributes,
            uint creationDisposition, uint flagsAndAttributes, IntPtr templateFile);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetFinalPathNameByHandleW(
            IntPtr file, StringBuilder path, uint pathLength, uint flags);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr handle);

        internal static string CanonicalDirectory(string input, string label)
        {
            if (String.IsNullOrEmpty(input)) throw new BridgeFailure(ExitCodes.Usage, label + "为空");
            if (!String.Equals(input, input.Trim(), StringComparison.Ordinal))
                throw new BridgeFailure(ExitCodes.Usage, label + "包含首尾空白");
            if (input.IndexOf('/') >= 0)
                throw new BridgeFailure(ExitCodes.Usage, label + "不是规范 Windows 路径（含正斜杠）");
            if (input.StartsWith(@"\\", StringComparison.Ordinal))
                throw new BridgeFailure(ExitCodes.Usage, label + "不能是 UNC、设备或卷别名路径");
            if (input.Length < 4 || !IsAsciiLetter(input[0]) || input[1] != ':' || input[2] != '\\')
                throw new BridgeFailure(ExitCodes.Usage, label + "必须是盘符绝对路径");
            string trimmed = input.TrimEnd('\\');
            if (trimmed.Length < 4)
                throw new BridgeFailure(ExitCodes.Usage, label + "不能是磁盘根目录");
            if (trimmed.IndexOf(':') != 1)
                throw new BridgeFailure(ExitCodes.Usage, label + "包含无效冒号");
            if (trimmed.IndexOf('*') >= 0 || trimmed.IndexOf('?') >= 0 || trimmed.IndexOf('"') >= 0 ||
                trimmed.IndexOf('<') >= 0 || trimmed.IndexOf('>') >= 0 || trimmed.IndexOf('|') >= 0)
                throw new BridgeFailure(ExitCodes.Usage, label + "包含无效字符");

            string full;
            try
            {
                full = Path.GetFullPath(trimmed);
            }
            catch (Exception error)
            {
                throw new BridgeFailure(ExitCodes.Usage, label + "无法规范化：" + error.Message);
            }
            if (!String.Equals(full, trimmed, StringComparison.OrdinalIgnoreCase))
                throw new BridgeFailure(ExitCodes.Usage, label + "不是规范绝对路径（含 . 或 ..）");
            if (!Directory.Exists(full))
                throw new BridgeFailure(ExitCodes.Usage, label + "不存在：" + full);

            DriveInfo drive;
            try
            {
                drive = new DriveInfo(full.Substring(0, 3));
            }
            catch (Exception error)
            {
                throw new BridgeFailure(ExitCodes.Usage, label + "无法读取盘符信息：" + error.Message);
            }
            if (drive.DriveType != DriveType.Fixed)
                throw new BridgeFailure(ExitCodes.Usage, label + "必须位于本地固定磁盘");

            VerifyDirectory(full, label);
            return full;
        }

        internal static string CombineUnder(string root, string relativePath, string label)
        {
            if (String.IsNullOrEmpty(relativePath))
                throw new BridgeFailure(ExitCodes.Usage, label + "路径为空");
            if (relativePath.StartsWith(@"\", StringComparison.Ordinal) ||
                relativePath.StartsWith("/", StringComparison.Ordinal))
                throw new BridgeFailure(ExitCodes.Usage, label + "不能是绝对路径");
            if (relativePath.IndexOf(':') >= 0)
                throw new BridgeFailure(ExitCodes.Usage, label + "包含无效冒号");
            string combined;
            try
            {
                combined = Path.Combine(root, relativePath.Replace('/', '\\'));
            }
            catch (Exception error)
            {
                throw new BridgeFailure(ExitCodes.Usage, label + "路径无效：" + error.Message);
            }
            string full = Path.GetFullPath(combined);
            if (!PathEquals(full, combined))
                throw new BridgeFailure(ExitCodes.Usage, label + "路径包含 . 或 ..");
            if (!IsUnder(full, root))
                throw new BridgeFailure(ExitCodes.Usage, label + "越出安装目录");
            return full;
        }

        internal static void VerifyDirectory(string path, string label)
        {
            FileAttributes attributes;
            try
            {
                attributes = File.GetAttributes(path);
            }
            catch (Exception error)
            {
                throw new BridgeFailure(ExitCodes.Host, label + "无法读取属性：" + error.Message);
            }
            if ((attributes & FileAttributes.Directory) == 0 || (attributes & FileAttributes.ReparsePoint) != 0)
                throw new BridgeFailure(ExitCodes.Host, label + "不是普通目录或为路径别名");
            IntPtr handle = CreateFileW(path, 0, ShareAll, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero);
            if (handle == InvalidHandle)
                throw new BridgeFailure(ExitCodes.Host, label + "无法打开：" + Win32Message());
            try
            {
                string final = FinalPath(handle, label);
                if (!PathEquals(final, path))
                    throw new BridgeFailure(ExitCodes.Host, label + "解析到其他位置：" + final);
            }
            finally
            {
                CloseHandle(handle);
            }
        }

        internal static FileStream OpenFileChecked(string path, string label)
        {
            FileAttributes attributes;
            try
            {
                attributes = File.GetAttributes(path);
            }
            catch (Exception error)
            {
                throw new BridgeFailure(ExitCodes.Host, label + "无法读取属性：" + error.Message);
            }
            if ((attributes & FileAttributes.Directory) != 0 || (attributes & FileAttributes.ReparsePoint) != 0)
                throw new BridgeFailure(ExitCodes.Host, label + "不是普通文件或为路径别名");
            FileStream stream = null;
            try
            {
                stream = new FileStream(
                    path, FileMode.Open, FileAccess.Read,
                    FileShare.Read | FileShare.Write | FileShare.Delete,
                    64 * 1024, FileOptions.SequentialScan);
                string final = FinalPath(stream.SafeFileHandle.DangerousGetHandle(), label);
                if (!PathEquals(final, path))
                    throw new BridgeFailure(ExitCodes.Host, label + "解析到其他位置：" + final);
                return stream;
            }
            catch
            {
                if (stream != null) stream.Dispose();
                throw;
            }
        }

        internal static byte[] ReadSmallFile(string path, long maximum, string label)
        {
            using (FileStream stream = OpenFileChecked(path, label))
            {
                if (stream.Length > maximum)
                    throw new BridgeFailure(ExitCodes.Host, label + "异常过大（" + stream.Length + " 字节）");
                byte[] bytes = new byte[(int)stream.Length];
                int offset = 0;
                while (offset < bytes.Length)
                {
                    int read = stream.Read(bytes, offset, bytes.Length - offset);
                    if (read <= 0) throw new BridgeFailure(ExitCodes.Host, label + "读取不完整");
                    offset += read;
                }
                if (stream.ReadByte() != -1)
                    throw new BridgeFailure(ExitCodes.Host, label + "读取时文件发生变化");
                return bytes;
            }
        }

        internal static string HashFile(string path, long expectedSize, string label)
        {
            using (FileStream stream = OpenFileChecked(path, label))
            {
                if (stream.Length != expectedSize)
                    throw new BridgeFailure(ExitCodes.Host, label + "大小不符（" + stream.Length + "，应为 " + expectedSize + "）");
                using (SHA256 hash = SHA256.Create())
                {
                    byte[] buffer = new byte[1024 * 1024];
                    int read;
                    while ((read = stream.Read(buffer, 0, buffer.Length)) > 0)
                        hash.TransformBlock(buffer, 0, read, null, 0);
                    hash.TransformFinalBlock(buffer, 0, 0);
                    return Hex(hash.Hash);
                }
            }
        }

        internal static string HashBytes(byte[] bytes)
        {
            using (SHA256 hash = SHA256.Create())
            {
                hash.TransformFinalBlock(bytes, 0, bytes.Length);
                return Hex(hash.Hash);
            }
        }

        internal static bool PathEquals(string left, string right)
        {
            return String.Equals(
                left.TrimEnd('\\'), right.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
        }

        internal static bool IsUnder(string child, string root)
        {
            string prefix = root.TrimEnd('\\') + "\\";
            return child.Length > prefix.Length &&
                child.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
        }

        internal static string Hex(byte[] bytes)
        {
            StringBuilder text = new StringBuilder(bytes.Length * 2);
            for (int index = 0; index < bytes.Length; index++) text.Append(bytes[index].ToString("x2", CultureInfo.InvariantCulture));
            return text.ToString();
        }

        internal static string Win32Message()
        {
            int code = Marshal.GetLastWin32Error();
            return new Win32Exception(code).Message + "（" + code.ToString(CultureInfo.InvariantCulture) + "）";
        }

        private static bool IsAsciiLetter(char value)
        {
            return (value >= 'A' && value <= 'Z') || (value >= 'a' && value <= 'z');
        }

        private static string FinalPath(IntPtr handle, string label)
        {
            StringBuilder buffer = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, 0);
            if (length == 0 || length >= buffer.Capacity)
                throw new BridgeFailure(ExitCodes.Host, label + "无法读取规范路径：" + Win32Message());
            string path = buffer.ToString();
            if (path.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
                return @"\\" + path.Substring(8);
            if (path.StartsWith(@"\\?\", StringComparison.Ordinal))
                return path.Substring(4);
            return path;
        }
    }

    internal static class PeResources
    {
        private const uint LoadLibraryAsDatafile = 0x00000002;
        private const int ManifestResourceType = 24;
        private const int ManifestResourceId = 1;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibraryExW(string fileName, IntPtr file, uint flags);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool FreeLibrary(IntPtr module);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr FindResourceW(IntPtr module, IntPtr name, IntPtr type);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint SizeofResource(IntPtr module, IntPtr resource);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr LoadResource(IntPtr module, IntPtr resource);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr LockResource(IntPtr resource);

        internal static string ReadManifest(string fileName, string label)
        {
            IntPtr module = LoadLibraryExW(fileName, IntPtr.Zero, LoadLibraryAsDatafile);
            if (module == IntPtr.Zero)
                throw new BridgeFailure(ExitCodes.Host, label + "无法读取 PE 清单：" + PathGuard.Win32Message());
            try
            {
                IntPtr resource = FindResourceW(module, new IntPtr(ManifestResourceId), new IntPtr(ManifestResourceType));
                if (resource == IntPtr.Zero)
                    throw new BridgeFailure(ExitCodes.Host, label + "缺少内嵌执行清单");
                uint size = SizeofResource(module, resource);
                if (size == 0 || size > 1024 * 1024)
                    throw new BridgeFailure(ExitCodes.Host, label + "内嵌执行清单大小异常");
                IntPtr loaded = LoadResource(module, resource);
                if (loaded == IntPtr.Zero)
                    throw new BridgeFailure(ExitCodes.Host, label + "无法加载内嵌执行清单：" + PathGuard.Win32Message());
                IntPtr pointer = LockResource(loaded);
                if (pointer == IntPtr.Zero)
                    throw new BridgeFailure(ExitCodes.Host, label + "无法锁定内嵌执行清单：" + PathGuard.Win32Message());
                byte[] bytes = new byte[size];
                Marshal.Copy(pointer, bytes, 0, (int)size);
                return new UTF8Encoding(false, true).GetString(bytes);
            }
            catch (DecoderFallbackException)
            {
                throw new BridgeFailure(ExitCodes.Host, label + "内嵌执行清单不是有效 UTF-8");
            }
            finally
            {
                FreeLibrary(module);
            }
        }

        internal static string NormalizeManifest(string manifest)
        {
            string text = manifest;
            if (text.Length > 0 && text[0] == '\uFEFF') text = text.Substring(1);
            text = text.Replace("\r\n", "\n").Replace('\r', '\n');
            return text.Trim();
        }

        internal static void RequireExecutionLevel(string manifest, string expected, string label)
        {
            XmlDocument document = new XmlDocument();
            document.XmlResolver = null;
            try
            {
                document.LoadXml(manifest);
            }
            catch (XmlException error)
            {
                throw new BridgeFailure(ExitCodes.Host, label + "执行清单不是有效 XML：" + error.Message);
            }
            XmlNodeList nodes = document.SelectNodes("//*[local-name()='requestedExecutionLevel']");
            if (nodes == null || nodes.Count != 1)
                throw new BridgeFailure(ExitCodes.Host, label + "执行清单缺少唯一的 requestedExecutionLevel");
            XmlAttribute level = nodes[0].Attributes["level"];
            XmlAttribute uiAccess = nodes[0].Attributes["uiAccess"];
            if (level == null || !String.Equals(level.Value, expected, StringComparison.Ordinal))
                throw new BridgeFailure(ExitCodes.Host, label + "执行级别不是 " + expected);
            if (uiAccess == null || !String.Equals(uiAccess.Value, "false", StringComparison.OrdinalIgnoreCase))
                throw new BridgeFailure(ExitCodes.Host, label + "uiAccess 不是 false");
        }

        internal static void VerifyX64Gui(string fileName, ushort expectedSubsystem, string label)
        {
            using (FileStream stream = new FileStream(fileName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (BinaryReader reader = new BinaryReader(stream))
            {
                if (stream.Length < 512 || reader.ReadUInt16() != 0x5A4D)
                    throw new BridgeFailure(ExitCodes.Host, label + "不是有效 PE 文件");
                stream.Position = 0x3C;
                int pe = reader.ReadInt32();
                if (pe < 0 || pe > stream.Length - 256)
                    throw new BridgeFailure(ExitCodes.Host, label + "PE 头偏移无效");
                stream.Position = pe;
                if (reader.ReadUInt32() != 0x00004550)
                    throw new BridgeFailure(ExitCodes.Host, label + "PE 签名无效");
                ushort machine = reader.ReadUInt16();
                if (machine != 0x8664)
                    throw new BridgeFailure(ExitCodes.Host, label + "不是 x64 可执行文件");
                stream.Position = pe + 4 + 20;
                ushort magic = reader.ReadUInt16();
                if (magic != 0x020B)
                    throw new BridgeFailure(ExitCodes.Host, label + "不是 PE32+ 可执行文件");
                stream.Position = pe + 4 + 20 + 68;
                ushort subsystem = reader.ReadUInt16();
                if (subsystem != expectedSubsystem)
                    throw new BridgeFailure(ExitCodes.Host, label + "PE 子系统不符");
            }
        }
    }

    internal static class Program
    {
        private const string RegistryPath = @"Software\KevinLauncher";
        private const string InstallValueName = "InstallLocation";
        private static readonly TimeSpan RecentSwitchWindow = TimeSpan.FromSeconds(120);

        internal static int Main(string[] args)
        {
            try
            {
                Console.OutputEncoding = new UTF8Encoding(false);
                Options options = Options.Parse(args);
                if (options.Help)
                {
                    PrintUsage();
                    return ExitCodes.Ok;
                }

                bool testDirectory = options.TestDirectory != null;
                string installDirectory = testDirectory
                    ? PathGuard.CanonicalDirectory(options.TestDirectory, "测试目录")
                    : PathGuard.CanonicalDirectory(ReadInstallLocation(), "注册表 InstallLocation");
                if (testDirectory) VerifyTestDirectory(installDirectory);

                Console.WriteLine("KevinLauncher 3.1.1-beta.2 轻量更新助手");
                Console.WriteLine("安装目录：" + installDirectory);
                if (testDirectory) Console.WriteLine("模式：显式一次性测试目录（不会读取或改写注册表）");
                Console.WriteLine();

                string resources = PathGuard.CombineUnder(installDirectory, "resources", "resources 目录");
                PathGuard.VerifyDirectory(resources, "resources 目录");
                string pointerPath = PathGuard.CombineUnder(resources, "app-version.txt", "版本指针");
                string activationPath = PathGuard.CombineUnder(resources, "app-activation.json", "更新激活记录");

                Console.WriteLine("[1/6] 检查路径、运行状态和最近切换…");
                EnsureNoRunningProcesses(installDirectory);
                EnsureNotRecentlySwitched(pointerPath, activationPath);
                Console.WriteLine("      未发现安装目录内的运行进程，最近 120 秒内无更新切换。");

                Console.WriteLine("[2/6] 校验版本指针和完整 3.1.1-beta.2 应用包…");
                byte[] pointer = PathGuard.ReadSmallFile(pointerPath, 256, "版本指针");
                byte[] expectedPointer = Encoding.UTF8.GetBytes(VerifiedManifest.Version);
                if (!BytesEqual(pointer, expectedPointer))
                    throw new BridgeFailure(ExitCodes.Version, "版本指针不是精确的 " + VerifiedManifest.Version);
                VerifyAppPackage(resources);
                Console.WriteLine("      应用包 " + VerifiedManifest.AppFiles.Length + " 个文件、7 个目录全部匹配。");

                Console.WriteLine("[3/6] 校验 Windows 运行库、入口和固定宿主文件…");
                VerifyRuntime(installDirectory);
                VerifyEntry(installDirectory);
                Dictionary<string, string> modelHashes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                byte[] hpatch = VerifyHostBinary(resources, "hpatchz.exe", false, modelHashes);
                byte[] iconIco = VerifyHostBinary(resources, "icon.ico", false, modelHashes);
                byte[] iconPng = VerifyHostBinary(resources, "icon.png", false, modelHashes);
                VerifyWallpaperBinaries(resources, modelHashes);
                Console.WriteLine("      Runtime 44.7.0、入口 requireAdministrator、运行库 asInvoker 均匹配。");

                Console.WriteLine("[4/6] 校验外壳与许可证文本（LF 精确，CRLF 等价公开 3.1.1）…");
                Dictionary<string, byte[]> shellBytes = VerifyTextFiles(resources, VerifiedManifest.ShellTextFiles);
                Dictionary<string, byte[]> licenseBytes = VerifyTextFiles(resources, VerifiedManifest.LicenseTextFiles);
                Console.WriteLine("      3 个外壳文本、4 个许可证文本均匹配。");

                Console.WriteLine("[5/6] 重算完整宿主指纹并核对兼容描述…");
                string localDigest = ComputeHostDigest(false, shellBytes, licenseBytes, modelHashes, hpatch, iconIco, iconPng);
                string publicDigest = ComputeHostDigest(true, shellBytes, licenseBytes, modelHashes, hpatch, iconIco, iconPng);
                if (!String.Equals(localDigest, VerifiedManifest.SourceHostSha256, StringComparison.Ordinal))
                    throw new BridgeFailure(ExitCodes.Host, "实际宿主重算为 " + localDigest + "，不是冻结本地 " + VerifiedManifest.SourceHostSha256);
                if (!String.Equals(publicDigest, VerifiedManifest.PublicHostSha256, StringComparison.Ordinal))
                    throw new BridgeFailure(ExitCodes.Host, "CRLF 规范化后重算为 " + publicDigest + "，不是公开 3.1.1 " + VerifiedManifest.PublicHostSha256);

                byte[] sourceDescriptor = Encoding.UTF8.GetBytes(VerifiedManifest.SourceCompatibilityJson);
                byte[] publicDescriptor = Encoding.UTF8.GetBytes(VerifiedManifest.CanonicalCompatibilityJson);
                string descriptorPath = PathGuard.CombineUnder(resources, "release-compatibility.json", "兼容描述");
                byte[] descriptor = PathGuard.ReadSmallFile(descriptorPath, 4096, "兼容描述");
                bool already = BytesEqual(descriptor, publicDescriptor);
                if (!already && !BytesEqual(descriptor, sourceDescriptor))
                    throw new BridgeFailure(ExitCodes.Descriptor, "release-compatibility.json 既不是冻结本地 e2d0108e…，也不是公开 3.1.1 088525b4…");

                Console.WriteLine("      本地指纹：" + localDigest);
                Console.WriteLine("      CRLF 指纹：" + publicDigest + "（公开 3.1.1）");
                Console.WriteLine("      源兼容描述：" + (already ? "已是公开 3.1.1 描述" : "精确匹配 e2d0108e…"));

                Console.WriteLine("[6/6] 原子写入公开 3.1.1 兼容描述…");
                EnsureNoRunningProcesses(installDirectory);
                EnsureNotRecentlySwitched(pointerPath, activationPath);
                if (already)
                {
                    Console.WriteLine("      无需写入；文件保持不变。");
                    Console.WriteLine();
                    Console.WriteLine("完成。请重新打开 KevinLauncher；现有更新流程会按原规则继续。");
                    return ExitCodes.Ok;
                }

                AtomicReplaceDescriptor(descriptorPath, resources, sourceDescriptor, publicDescriptor);
                Console.WriteLine("      已写入：" + descriptorPath);
                Console.WriteLine();
                Console.WriteLine("完成。请重新打开 KevinLauncher；现有更新器会照常下载、备份并应用官方更新。");
                return ExitCodes.Ok;
            }
            catch (BridgeFailure failure)
            {
                Console.Error.WriteLine();
                Console.Error.WriteLine("[失败] " + failure.Message);
                Console.Error.WriteLine("未修改 release-compatibility.json；请保持启动器关闭并检查安装。");
                return failure.ExitCode;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine();
                Console.Error.WriteLine("[失败] 未预期错误：" + error.Message);
                Console.Error.WriteLine("未修改 release-compatibility.json。");
                return ExitCodes.Unexpected;
            }
            finally
            {
                PauseForInteractiveClose(args);
            }
        }

        private static void PauseForInteractiveClose(string[] args)
        {
            try
            {
                if (args.Length != 0) return;
                if (Environment.OSVersion.Platform != PlatformID.Win32NT) return;
                if (!Environment.UserInteractive) return;
                if (Console.IsInputRedirected || Console.IsOutputRedirected) return;
                Console.WriteLine();
                Console.WriteLine("按 Enter 关闭窗口");
                Console.ReadLine();
            }
            catch
            {
                // The convenience pause must never change the exit code.
            }
        }

        private static void PrintUsage()
        {
            Console.WriteLine("KevinLauncher 3.1.1-beta.2 轻量更新助手");
            Console.WriteLine();
            Console.WriteLine("用法：");
            Console.WriteLine("  KevinLauncher-3.1.1-beta.2轻量更新助手.exe");
            Console.WriteLine("      从 HKCU\\Software\\KevinLauncher 的 InstallLocation 解析安装目录。");
            Console.WriteLine("  KevinLauncher-3.1.1-beta.2轻量更新助手.exe --test-dir <目录>");
            Console.WriteLine("      仅用于一次性副本：目录名必须为 beta311-bridge-test-*，且根目录含固定标记文件。");
            Console.WriteLine("  --quiet  保留参数兼容；输出仍写入标准输出。");
            Console.WriteLine();
            Console.WriteLine("助手不会启动或结束任何进程，不会下载、不会改注册表，也不会改动应用目录和模型。");
        }

        private static string ReadInstallLocation()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RegistryPath, false))
                {
                    if (key == null)
                        throw new BridgeFailure(ExitCodes.Registry, @"注册表缺少 HKCU\Software\KevinLauncher");
                    object value = key.GetValue(InstallValueName, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                    if (value == null)
                        throw new BridgeFailure(ExitCodes.Registry, "注册表缺少 InstallLocation");
                    RegistryValueKind kind = key.GetValueKind(InstallValueName);
                    if (kind != RegistryValueKind.String)
                        throw new BridgeFailure(ExitCodes.Registry, "InstallLocation 不是 REG_SZ");
                    string text = value as string;
                    if (String.IsNullOrEmpty(text))
                        throw new BridgeFailure(ExitCodes.Registry, "InstallLocation 为空");
                    return text;
                }
            }
            catch (BridgeFailure) { throw; }
            catch (Exception error)
            {
                throw new BridgeFailure(ExitCodes.Registry, "无法读取 InstallLocation：" + error.Message);
            }
        }

        private static string TryReadInstallLocation()
        {
            try { return ReadInstallLocation(); }
            catch (BridgeFailure) { return null; }
        }

        private static void VerifyTestDirectory(string directory)
        {
            string name = Path.GetFileName(directory);
            if (!name.StartsWith(VerifiedManifest.TestDirectoryPrefix, StringComparison.OrdinalIgnoreCase))
                throw new BridgeFailure(ExitCodes.Usage, "测试目录名必须以 " + VerifiedManifest.TestDirectoryPrefix + " 开头");
            string markerPath = PathGuard.CombineUnder(directory, VerifiedManifest.TestMarkerFileName, "测试标记");
            byte[] marker = PathGuard.ReadSmallFile(markerPath, 512, "测试标记");
            byte[] expected = Encoding.UTF8.GetBytes(VerifiedManifest.TestMarkerJson);
            if (!BytesEqual(marker, expected))
                throw new BridgeFailure(ExitCodes.Usage, "测试标记内容不符；未经标记的目录不会被当作测试目录");
            string registered = TryReadInstallLocation();
            string registeredDirectory = null;
            if (registered != null)
            {
                try { registeredDirectory = PathGuard.CanonicalDirectory(registered, "注册表 InstallLocation"); }
                catch (BridgeFailure) { registeredDirectory = null; }
            }
            if (registeredDirectory != null && PathGuard.PathEquals(registeredDirectory, directory))
                throw new BridgeFailure(ExitCodes.Usage, "不能把真实安装目录作为测试目录");
        }

        private static void EnsureNoRunningProcesses(string installDirectory)
        {
            List<string> matches = new List<string>();
            Process[] processes;
            try
            {
                processes = Process.GetProcesses();
            }
            catch (Exception error)
            {
                throw new BridgeFailure(ExitCodes.Safety, "无法枚举进程：" + error.Message);
            }
            int current = Process.GetCurrentProcess().Id;
            try
            {
                for (int index = 0; index < processes.Length; index++)
                {
                    Process process = processes[index];
                    try
                    {
                        if (process.Id == current) continue;
                        string name = process.ProcessName;
                        IntPtr handle = NativeProcess.OpenProcess(0x1000, false, (uint)process.Id);
                        if (handle == IntPtr.Zero)
                        {
                            if (LooksLikeLauncher(name))
                                throw new BridgeFailure(ExitCodes.Safety, "无法确认进程 " + name + "（PID " + process.Id + "）是否来自安装目录");
                            continue;
                        }
                        try
                        {
                            StringBuilder image = new StringBuilder(32768);
                            int capacity = image.Capacity;
                            if (!NativeProcess.QueryFullProcessImageNameW(handle, 0, image, ref capacity))
                            {
                                if (LooksLikeLauncher(name))
                                    throw new BridgeFailure(ExitCodes.Safety, "无法读取进程 " + name + "（PID " + process.Id + "）的路径");
                                continue;
                            }
                            string path = image.ToString();
                            if (path.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
                                path = @"\\" + path.Substring(8);
                            else if (path.StartsWith(@"\\?\", StringComparison.Ordinal))
                                path = path.Substring(4);
                            if (PathGuard.IsUnder(path, installDirectory))
                                matches.Add(name + "（PID " + process.Id + "）");
                        }
                        finally
                        {
                            NativeProcess.CloseHandle(handle);
                        }
                    }
                    catch (BridgeFailure) { throw; }
                    catch (InvalidOperationException) { }
                    catch (Win32Exception) { }
                    finally
                    {
                        process.Dispose();
                    }
                }
            }
            finally
            {
                for (int index = 0; index < processes.Length; index++)
                {
                    try { processes[index].Dispose(); }
                    catch { }
                }
            }
            if (matches.Count != 0)
                throw new BridgeFailure(
                    ExitCodes.Safety,
                    "安装目录内仍有启动器进程：" + String.Join("、", matches.ToArray()) +
                    "。请先从托盘正常退出 KevinLauncher；本助手不会结束任何进程。");
        }

        private static bool LooksLikeLauncher(string name)
        {
            return name.StartsWith("KevinLauncher", StringComparison.OrdinalIgnoreCase) ||
                name.StartsWith("KevinHud", StringComparison.OrdinalIgnoreCase) ||
                name.StartsWith("KevinArchive", StringComparison.OrdinalIgnoreCase);
        }

        private static void EnsureNotRecentlySwitched(string pointerPath, string activationPath)
        {
            DateTime now = DateTime.UtcNow;
            CheckRecent(pointerPath, now, "版本指针");
            CheckRecent(activationPath, now, "更新激活记录");
        }

        private static void CheckRecent(string path, DateTime now, string label)
        {
            DateTime timestamp;
            try
            {
                timestamp = File.GetLastWriteTimeUtc(path);
            }
            catch (Exception error)
            {
                throw new BridgeFailure(ExitCodes.Safety, label + "无法读取时间：" + error.Message);
            }
            TimeSpan age = now - timestamp;
            if (age < TimeSpan.Zero && age > TimeSpan.FromMinutes(-1))
                throw new BridgeFailure(ExitCodes.Safety, label + "时间戳在未来，拒绝写入");
            if (age < RecentSwitchWindow)
                throw new BridgeFailure(
                    ExitCodes.Safety,
                    label + "在最近 120 秒内发生变化，可能有更新正在切换。请退出启动器并等待 2 分钟后重试。");
        }

        private static void VerifyAppPackage(string resources)
        {
            string appDirectory = PathGuard.CombineUnder(
                resources, "app-" + VerifiedManifest.Version, "3.1.1-beta.2 应用目录");
            PathGuard.VerifyDirectory(appDirectory, "3.1.1-beta.2 应用目录");
            List<string> directories = new List<string>();
            List<string> files = new List<string>();
            CollectTree(appDirectory, appDirectory, directories, files);
            directories.Sort(StringComparer.OrdinalIgnoreCase);
            files.Sort(StringComparer.OrdinalIgnoreCase);

            string[] expectedDirectories = new string[VerifiedManifest.AppDirectories.Length];
            Array.Copy(VerifiedManifest.AppDirectories, expectedDirectories, expectedDirectories.Length);
            Array.Sort(expectedDirectories, StringComparer.OrdinalIgnoreCase);
            string[] expectedFiles = new string[VerifiedManifest.AppFiles.Length];
            for (int index = 0; index < VerifiedManifest.AppFiles.Length; index++)
                expectedFiles[index] = VerifiedManifest.AppFiles[index].RelativePath;
            Array.Sort(expectedFiles, StringComparer.OrdinalIgnoreCase);

            if (!StringListsEqual(directories, expectedDirectories, "应用包目录"))
                throw new BridgeFailure(ExitCodes.Version, "应用包目录与冻结 3.1.1-beta.2 不一致");
            if (!StringListsEqual(files, expectedFiles, "应用包文件"))
                throw new BridgeFailure(ExitCodes.Version, "应用包文件清单与冻结 3.1.1-beta.2 不一致");

            for (int index = 0; index < VerifiedManifest.AppFiles.Length; index++)
            {
                FileSpec spec = VerifiedManifest.AppFiles[index];
                string path = PathGuard.CombineUnder(appDirectory, spec.RelativePath, "应用包文件 " + spec.RelativePath);
                string hash = PathGuard.HashFile(path, spec.Size, "应用包文件 " + spec.RelativePath);
                if (!String.Equals(hash, spec.Sha256, StringComparison.Ordinal))
                    throw new BridgeFailure(ExitCodes.Version, "应用包文件校验不符：" + spec.RelativePath);
            }
        }

        private static void CollectTree(string root, string directory, List<string> directories, List<string> files)
        {
            string[] childDirectories;
            string[] childFiles;
            try
            {
                childDirectories = Directory.GetDirectories(directory);
                childFiles = Directory.GetFiles(directory);
            }
            catch (Exception error)
            {
                throw new BridgeFailure(ExitCodes.Version, "无法枚举应用包目录：" + error.Message);
            }
            Array.Sort(childDirectories, StringComparer.OrdinalIgnoreCase);
            Array.Sort(childFiles, StringComparer.OrdinalIgnoreCase);
            for (int index = 0; index < childDirectories.Length; index++)
            {
                string child = childDirectories[index];
                PathGuard.VerifyDirectory(child, "应用包目录 " + Relative(root, child));
                directories.Add(Relative(root, child));
                CollectTree(root, child, directories, files);
            }
            for (int index = 0; index < childFiles.Length; index++)
            {
                string child = childFiles[index];
                FileAttributes attributes = File.GetAttributes(child);
                if ((attributes & FileAttributes.ReparsePoint) != 0)
                    throw new BridgeFailure(ExitCodes.Version, "应用包含路径别名：" + Relative(root, child));
                files.Add(Relative(root, child));
            }
        }

        private static string Relative(string root, string child)
        {
            return child.Substring(root.Length + 1).Replace('\\', '/');
        }

        private static bool StringListsEqual(List<string> actual, string[] expected, string label)
        {
            if (actual.Count != expected.Length)
                throw new BridgeFailure(ExitCodes.Version, label + "数量不符（" + actual.Count + "，应为 " + expected.Length + "）");
            for (int index = 0; index < expected.Length; index++)
            {
                if (!String.Equals(actual[index], expected[index], StringComparison.OrdinalIgnoreCase))
                    throw new BridgeFailure(ExitCodes.Version, label + "与冻结清单不一致：" + actual[index]);
            }
            return true;
        }

        private static void VerifyRuntime(string installDirectory)
        {
            string path = PathGuard.CombineUnder(installDirectory, VerifiedManifest.RuntimeRelativePath, "Windows 运行库");
            string hash = PathGuard.HashFile(path, VerifiedManifest.RuntimeSize, "Windows 运行库");
            if (!String.Equals(hash, VerifiedManifest.RuntimeSha256, StringComparison.Ordinal))
                throw new BridgeFailure(ExitCodes.Host, "Windows 运行库 SHA-256 不符");
            FileVersionInfo version;
            try { version = FileVersionInfo.GetVersionInfo(path); }
            catch (Exception error) { throw new BridgeFailure(ExitCodes.Host, "无法读取运行库版本：" + error.Message); }
            if (!String.Equals(version.FileVersion, VerifiedManifest.RuntimeProductVersion, StringComparison.Ordinal) ||
                !String.Equals(version.ProductVersion, VerifiedManifest.RuntimeProductVersion, StringComparison.Ordinal))
                throw new BridgeFailure(ExitCodes.Host, "Windows 运行库不是 " + VerifiedManifest.RuntimeProductVersion);
            PeResources.VerifyX64Gui(path, 2, "Windows 运行库");
            string manifest = PeResources.ReadManifest(path, "Windows 运行库");
            PeResources.RequireExecutionLevel(manifest, "asInvoker", "Windows 运行库");
        }

        private static void VerifyEntry(string installDirectory)
        {
            string path = PathGuard.CombineUnder(installDirectory, VerifiedManifest.EntryRelativePath, "Windows 入口");
            string hash = PathGuard.HashFile(path, VerifiedManifest.EntrySize, "Windows 入口");
            if (!String.Equals(hash, VerifiedManifest.EntrySha256, StringComparison.Ordinal))
                throw new BridgeFailure(ExitCodes.Host, "Windows 入口 SHA-256 不符");
            PeResources.VerifyX64Gui(path, 2, "Windows 入口");
            string manifest = PeResources.ReadManifest(path, "Windows 入口");
            string normalized = PeResources.NormalizeManifest(manifest);
            if (!String.Equals(normalized, VerifiedManifest.EntryManifestLf, StringComparison.Ordinal))
                throw new BridgeFailure(ExitCodes.Host, "Windows 入口内嵌执行清单与冻结清单不一致");
            PeResources.RequireExecutionLevel(manifest, "requireAdministrator", "Windows 入口");
        }

        private static byte[] VerifyHostBinary(
            string resources, string relativePath, bool captureOnlyForModels, Dictionary<string, string> modelHashes)
        {
            FileSpec spec = FindFileSpec(VerifiedManifest.BinaryHostFiles, relativePath);
            string path = PathGuard.CombineUnder(resources, relativePath, "固定宿主文件 " + relativePath);
            if (captureOnlyForModels)
            {
                string hash = PathGuard.HashFile(path, spec.Size, "固定宿主文件 " + relativePath);
                if (!String.Equals(hash, spec.Sha256, StringComparison.Ordinal))
                    throw new BridgeFailure(ExitCodes.Host, "固定宿主文件校验不符：" + relativePath);
                modelHashes[relativePath] = hash;
                return null;
            }
            byte[] bytes = PathGuard.ReadSmallFile(path, 1024 * 1024, "固定宿主文件 " + relativePath);
            if (bytes.Length != spec.Size || !String.Equals(PathGuard.HashBytes(bytes), spec.Sha256, StringComparison.Ordinal))
                throw new BridgeFailure(ExitCodes.Host, "固定宿主文件校验不符：" + relativePath);
            return bytes;
        }

        private static void VerifyWallpaperBinaries(string resources, Dictionary<string, string> modelHashes)
        {
            string folder = PathGuard.CombineUnder(resources, "wallpaper-models", "壁纸资源目录");
            PathGuard.VerifyDirectory(folder, "壁纸资源目录");
            Dictionary<string, bool> expected = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
            for (int index = 0; index < VerifiedManifest.WallpaperTopLevelEntries.Length; index++)
                expected[VerifiedManifest.WallpaperTopLevelEntries[index]] =
                    String.Equals(VerifiedManifest.WallpaperTopLevelEntries[index], "licenses", StringComparison.OrdinalIgnoreCase);
            string[] entries = Directory.GetFileSystemEntries(folder);
            if (entries.Length != expected.Count)
                throw new BridgeFailure(ExitCodes.Host, "壁纸资源目录有多余或缺失项");
            for (int index = 0; index < entries.Length; index++)
            {
                string name = Path.GetFileName(entries[index]);
                if (!expected.ContainsKey(name))
                    throw new BridgeFailure(ExitCodes.Host, "壁纸资源目录含未知项：" + name);
                bool isDirectory = (File.GetAttributes(entries[index]) & FileAttributes.Directory) != 0;
                if (isDirectory != expected[name])
                    throw new BridgeFailure(ExitCodes.Host, "壁纸资源类型不符：" + name);
            }

            for (int index = 0; index < VerifiedManifest.BinaryHostFiles.Length; index++)
            {
                FileSpec spec = VerifiedManifest.BinaryHostFiles[index];
                if (!spec.RelativePath.StartsWith("wallpaper-models/", StringComparison.OrdinalIgnoreCase)) continue;
                VerifyHostBinary(resources, spec.RelativePath, true, modelHashes);
            }

            string licenses = PathGuard.CombineUnder(folder, "licenses", "壁纸许可证目录");
            PathGuard.VerifyDirectory(licenses, "壁纸许可证目录");
            string[] licenseDirectories = Directory.GetDirectories(licenses);
            if (licenseDirectories.Length != 0)
                throw new BridgeFailure(ExitCodes.Host, "壁纸许可证目录包含未知子目录");
            string[] files = Directory.GetFiles(licenses);
            if (files.Length != VerifiedManifest.LicenseFileNames.Length)
                throw new BridgeFailure(ExitCodes.Host, "壁纸许可证目录有多余或缺失项");
            Dictionary<string, bool> licenseNames = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
            for (int index = 0; index < VerifiedManifest.LicenseFileNames.Length; index++)
                licenseNames[VerifiedManifest.LicenseFileNames[index]] = true;
            for (int index = 0; index < files.Length; index++)
            {
                string name = Path.GetFileName(files[index]);
                if (!licenseNames.ContainsKey(name))
                    throw new BridgeFailure(ExitCodes.Host, "壁纸许可证目录含未知项：" + name);
            }
        }

        private static Dictionary<string, byte[]> VerifyTextFiles(string resources, TextSpec[] specs)
        {
            Dictionary<string, byte[]> result = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
            for (int index = 0; index < specs.Length; index++)
            {
                TextSpec spec = specs[index];
                string path = PathGuard.CombineUnder(resources, spec.RelativePath, "文本 " + spec.RelativePath);
                byte[] bytes = PathGuard.ReadSmallFile(path, 1024 * 1024, "文本 " + spec.RelativePath);
                if (bytes.Length != spec.LocalSize ||
                    !StringEquals(PathGuard.HashBytes(bytes), spec.LocalSha256))
                    throw new BridgeFailure(ExitCodes.Host, "冻结本地文本校验不符：" + spec.RelativePath);
                EnsureLfOnly(bytes, spec.RelativePath);
                byte[] crlf = ToCrlf(bytes);
                if (crlf.Length != spec.PublicSize ||
                    !StringEquals(PathGuard.HashBytes(crlf), spec.PublicSha256))
                    throw new BridgeFailure(ExitCodes.Host, "CRLF 规范化文本不等价公开宿主：" + spec.RelativePath);
                result[spec.RelativePath] = bytes;
            }
            return result;
        }

        private static void EnsureLfOnly(byte[] bytes, string label)
        {
            for (int index = 0; index < bytes.Length; index++)
                if (bytes[index] == 13)
                    throw new BridgeFailure(ExitCodes.Host, label + "不是冻结本地 LF 文本");
        }

        private static byte[] ToCrlf(byte[] source)
        {
            using (MemoryStream stream = new MemoryStream(source.Length + 1024))
            {
                for (int index = 0; index < source.Length; index++)
                {
                    if (source[index] == 13 && index + 1 < source.Length && source[index + 1] == 10) continue;
                    if (source[index] == 10)
                    {
                        stream.WriteByte(13);
                        stream.WriteByte(10);
                    }
                    else stream.WriteByte(source[index]);
                }
                return stream.ToArray();
            }
        }

        private static string ComputeHostDigest(
            bool publicVariant, Dictionary<string, byte[]> shellBytes, Dictionary<string, byte[]> licenseBytes,
            Dictionary<string, string> modelHashes, byte[] hpatch, byte[] iconIco, byte[] iconPng)
        {
            using (SHA256 hash = SHA256.Create())
            {
                AddDigestPart(hash, publicVariant ? ToCrlf(shellBytes["app/package.json"]) : shellBytes["app/package.json"]);
                AddDigestPart(hash, publicVariant ? ToCrlf(shellBytes["app/loader.js"]) : shellBytes["app/loader.js"]);
                AddDigestPart(hash, publicVariant ? ToCrlf(shellBytes["app/out/main/index.js"]) : shellBytes["app/out/main/index.js"]);
                AddDigestPart(hash, hpatch);
                AddDigestPart(hash, iconIco);
                AddDigestPart(hash, iconPng);

                for (int index = 0; index < VerifiedManifest.SourceInputs.Length; index++)
                {
                    SourceInput input = VerifiedManifest.SourceInputs[index];
                    byte[] bytes;
                    try { bytes = Convert.FromBase64String(input.Base64); }
                    catch (FormatException) { throw new BridgeFailure(ExitCodes.Host, "内嵌冻结源损坏：" + input.RelativePath); }
                    if (bytes.Length != input.Size ||
                        !String.Equals(PathGuard.HashBytes(bytes), input.Sha256, StringComparison.Ordinal))
                        throw new BridgeFailure(ExitCodes.Host, "内嵌冻结源校验不符：" + input.RelativePath);
                    AddDigestPart(hash, publicVariant ? ToCrlf(bytes) : bytes);
                }

                string inventory = BuildWallpaperInventory(publicVariant, licenseBytes, modelHashes);
                // afterPack hashes the wallpaper marker and its JSON inventory
                // directly, without the length prefix used for regular files.
                byte[] wallpaperMarker = Encoding.ASCII.GetBytes("wallpaper-models\0");
                hash.TransformBlock(wallpaperMarker, 0, wallpaperMarker.Length, null, 0);
                byte[] wallpaperJson = Encoding.ASCII.GetBytes(inventory);
                hash.TransformBlock(wallpaperJson, 0, wallpaperJson.Length, null, 0);
                hash.TransformFinalBlock(new byte[0], 0, 0);
                return PathGuard.Hex(hash.Hash);
            }
        }

        private static string BuildWallpaperInventory(
            bool publicVariant, Dictionary<string, byte[]> licenseBytes, Dictionary<string, string> modelHashes)
        {
            StringBuilder json = new StringBuilder("[");
            bool first = true;
            for (int index = 0; index < VerifiedManifest.BinaryHostFiles.Length; index++)
            {
                FileSpec spec = VerifiedManifest.BinaryHostFiles[index];
                if (!spec.RelativePath.StartsWith("wallpaper-models/", StringComparison.OrdinalIgnoreCase)) continue;
                if (!first) json.Append(',');
                first = false;
                string name = spec.RelativePath.Substring("wallpaper-models/".Length);
                json.Append('[').Append(JsonString(name)).Append(',')
                    .Append(spec.Size.ToString(CultureInfo.InvariantCulture)).Append(',')
                    .Append(JsonString(modelHashes[spec.RelativePath])).Append(']');
            }
            for (int index = 0; index < VerifiedManifest.LicenseTextFiles.Length; index++)
            {
                TextSpec spec = VerifiedManifest.LicenseTextFiles[index];
                if (!first) json.Append(',');
                first = false;
                string name = spec.RelativePath.Substring("wallpaper-models/".Length);
                json.Append('[').Append(JsonString(name)).Append(',')
                    .Append((publicVariant ? spec.PublicSize : spec.LocalSize).ToString(CultureInfo.InvariantCulture)).Append(',')
                    .Append(JsonString(publicVariant ? spec.PublicSha256 : spec.LocalSha256)).Append(']');
            }
            json.Append(']');
            return json.ToString();
        }

        private static string JsonString(string value)
        {
            StringBuilder text = new StringBuilder(value.Length + 2);
            text.Append('"');
            for (int index = 0; index < value.Length; index++)
            {
                char character = value[index];
                if (character == '"' || character == '\\') text.Append('\\').Append(character);
                else if (character < 0x20) text.Append("\\u").Append(((int)character).ToString("x4", CultureInfo.InvariantCulture));
                else text.Append(character);
            }
            text.Append('"');
            return text.ToString();
        }

        private static void AddDigestPart(HashAlgorithm hash, byte[] bytes)
        {
            byte[] prefix = Encoding.ASCII.GetBytes(bytes.Length.ToString(CultureInfo.InvariantCulture) + ":");
            hash.TransformBlock(prefix, 0, prefix.Length, null, 0);
            hash.TransformBlock(bytes, 0, bytes.Length, null, 0);
        }

        private static void AtomicReplaceDescriptor(
            string descriptorPath, string resources, byte[] sourceDescriptor, byte[] publicDescriptor)
        {
            string temporary = descriptorPath + "." + Guid.NewGuid().ToString("N") + ".beta311.tmp";
            try
            {
                byte[] before = PathGuard.ReadSmallFile(descriptorPath, 4096, "兼容描述");
                if (BytesEqual(before, publicDescriptor)) return;
                if (!BytesEqual(before, sourceDescriptor))
                    throw new BridgeFailure(ExitCodes.Descriptor, "写入前兼容描述已变化，拒绝覆盖");

                using (FileStream stream = new FileStream(
                    temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                    4096, FileOptions.WriteThrough))
                {
                    stream.Write(publicDescriptor, 0, publicDescriptor.Length);
                    stream.Flush(true);
                }
                if (!PathGuard.IsUnder(temporary, resources) ||
                    !PathGuard.PathEquals(Path.GetDirectoryName(temporary), resources))
                    throw new BridgeFailure(ExitCodes.Write, "临时文件越出 resources 目录");

                byte[] current = PathGuard.ReadSmallFile(descriptorPath, 4096, "兼容描述");
                if (!BytesEqual(current, sourceDescriptor))
                    throw new BridgeFailure(ExitCodes.Descriptor, "写入前兼容描述再次变化，拒绝覆盖");

                File.Replace(temporary, descriptorPath, null);
                byte[] after = PathGuard.ReadSmallFile(descriptorPath, 4096, "兼容描述");
                if (!BytesEqual(after, publicDescriptor))
                    throw new BridgeFailure(ExitCodes.Write, "原子写入后内容校验失败");
            }
            catch (BridgeFailure) { throw; }
            catch (Exception error)
            {
                throw new BridgeFailure(ExitCodes.Write, "原子写入失败：" + error.Message);
            }
            finally
            {
                try
                {
                    if (File.Exists(temporary) && PathGuard.IsUnder(temporary, resources)) File.Delete(temporary);
                }
                catch { }
            }
        }

        private static FileSpec FindFileSpec(FileSpec[] specs, string relativePath)
        {
            for (int index = 0; index < specs.Length; index++)
                if (String.Equals(specs[index].RelativePath, relativePath, StringComparison.OrdinalIgnoreCase))
                    return specs[index];
            throw new BridgeFailure(ExitCodes.Host, "冻结清单缺少文件：" + relativePath);
        }

        private static bool BytesEqual(byte[] left, byte[] right)
        {
            if (left.Length != right.Length) return false;
            for (int index = 0; index < left.Length; index++)
                if (left[index] != right[index]) return false;
            return true;
        }

        private static bool StringEquals(string left, string right)
        {
            return String.Equals(left, right, StringComparison.Ordinal);
        }
    }

    internal static class NativeProcess
    {
        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern bool QueryFullProcessImageNameW(
            IntPtr process, uint flags, StringBuilder image, ref int capacity);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool CloseHandle(IntPtr handle);
    }
}

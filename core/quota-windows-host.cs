using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class QuotaWindowsHost
{
    private const uint CreateSuspended = 0x00000004;
    private const uint CreateNoWindow = 0x08000000;
    private const uint StartUseShowWindow = 0x00000001;
    private const uint StartUseStdHandles = 0x00000100;
    private const uint DesktopAccess = 0x00000083; // Read/write desktop objects and create windows.
    private const uint KillOnJobClose = 0x00002000;
    private const int ExtendedJobLimits = 9;

    private static int Main(string[] args)
    {
        uint timeoutMs;
        if (args.Length < 2 || !UInt32.TryParse(args[0], out timeoutMs)) return 2;
        try
        {
            return Run(args, timeoutMs);
        }
        catch (Win32Exception error)
        {
            Console.Error.WriteLine("Quota host: {0} (Win32 {1})", error.Message, error.NativeErrorCode);
            return 1;
        }
    }

    private static int Run(string[] args, uint timeoutMs)
    {
        string desktopName = "T3LocalUiQuota-" + GetCurrentProcessId();
        IntPtr desktop = CreateDesktop(desktopName, IntPtr.Zero, IntPtr.Zero, 0, DesktopAccess, IntPtr.Zero);
        Check(desktop != IntPtr.Zero, "CreateDesktop");
        IntPtr job = IntPtr.Zero;
        ProcessInfo child = new ProcessInfo();
        try
        {
            job = CreateJobObject(IntPtr.Zero, null);
            Check(job != IntPtr.Zero, "CreateJobObject");
            JobLimits limits = new JobLimits();
            limits.Basic.Flags = KillOnJobClose;
            Check(SetInformationJobObject(job, ExtendedJobLimits, ref limits, (uint)Marshal.SizeOf(typeof(JobLimits))),
                "SetInformationJobObject");

            StartupInfo startup = new StartupInfo();
            startup.Size = (uint)Marshal.SizeOf(typeof(StartupInfo));
            startup.Desktop = desktopName;
            startup.Flags = StartUseShowWindow | StartUseStdHandles;
            startup.Input = InheritableStdHandle(-10);
            startup.Output = InheritableStdHandle(-11);
            startup.Error = InheritableStdHandle(-12);

            // Start on a desktop the user does not see. Child processes inherit it.
            string application = Path.IsPathRooted(args[1]) ? args[1] : null;
            Check(CreateProcess(application, CommandLine(args), IntPtr.Zero, IntPtr.Zero, true,
                CreateSuspended | CreateNoWindow, IntPtr.Zero, null, ref startup, out child), "CreateProcess");
            if (!AssignProcessToJobObject(job, child.Process))
            {
                int error = Marshal.GetLastWin32Error();
                TerminateProcess(child.Process, 1);
                throw new Win32Exception(error, "AssignProcessToJobObject");
            }

            Check(ResumeThread(child.Thread) != UInt32.MaxValue, "ResumeThread");
            uint wait = WaitForSingleObject(child.Process, timeoutMs);
            if (wait == 0x102) return 124;
            Check(wait == 0, "WaitForSingleObject");
            uint exitCode;
            Check(GetExitCodeProcess(child.Process, out exitCode), "GetExitCodeProcess");
            return unchecked((int)exitCode);
        }
        finally
        {
            if (job != IntPtr.Zero) CloseHandle(job);
            if (child.Thread != IntPtr.Zero) CloseHandle(child.Thread);
            if (child.Process != IntPtr.Zero) CloseHandle(child.Process);
            CloseDesktop(desktop);
        }
    }

    private static IntPtr InheritableStdHandle(int stream)
    {
        IntPtr handle = GetStdHandle(stream);
        Check(SetHandleInformation(handle, 1, 1), "SetHandleInformation");
        return handle;
    }

    private static void Check(bool succeeded, string operation)
    {
        if (!succeeded) throw new Win32Exception(Marshal.GetLastWin32Error(), operation);
    }

    private static StringBuilder CommandLine(string[] args)
    {
        StringBuilder command = new StringBuilder();
        for (int i = 1; i < args.Length; i++)
        {
            if (i > 1) command.Append(' ');
            command.Append('"');
            int slashes = 0;
            foreach (char value in args[i])
            {
                if (value == '\\')
                {
                    slashes++;
                    continue;
                }
                command.Append('\\', value == '"' ? slashes * 2 + 1 : slashes).Append(value);
                slashes = 0;
            }
            command.Append('\\', slashes * 2).Append('"');
        }
        return command;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public uint Size;
        public string Reserved, Desktop, Title;
        public uint X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public ushort ShowWindow, ReservedByteCount;
        public IntPtr ReservedBytes, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public IntPtr Process, Thread;
        public uint ProcessId, ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicJobLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobLimits
    {
        public BasicJobLimits Basic;
        public ulong ReadOperations, WriteOperations, OtherOperations, BytesRead, BytesWritten, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr security);
    [DllImport("user32.dll")]
    private static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentProcessId();
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int stream);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(string application, StringBuilder command, IntPtr processAttributes,
        IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string cwd,
        ref StartupInfo startup, out ProcessInfo child);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
    [DllImport("kernel32.dll")]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
}

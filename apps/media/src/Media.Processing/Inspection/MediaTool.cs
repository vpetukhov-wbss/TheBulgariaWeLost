using System.Diagnostics;
using System.Text;

namespace Media.Processing.Inspection;

internal static class MediaTool
{
    public static async Task<string?> RunAsync(
        string executable, string directory, string[] arguments, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        using var process = new Process
        {
            StartInfo =
            {
                FileName = executable,
                WorkingDirectory = directory,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            }
        };
        foreach (var argument in arguments)
            process.StartInfo.ArgumentList.Add(argument);
        process.Start();

        try
        {
            var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, cancellationToken);
            var output = new StringBuilder();
            var buffer = new char[2048];
            int count;
            while ((count = await process.StandardOutput.ReadAsync(buffer, cancellationToken)) > 0)
            {
                if (output.Length + count > 64 * 1024) return null;
                output.Append(buffer, 0, count);
            }
            await process.WaitForExitAsync(cancellationToken);
            await errors;
            return process.ExitCode == 0 ? output.ToString() : null;
        }
        finally
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
                await process.WaitForExitAsync(CancellationToken.None);
            }
        }
    }
}

using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

// 启动器：显式带上 --no-sandbox 与环境变量启动主程序。
// 本机管理员会话 / 关闭 UAC 的环境下 Chromium 沙箱初始化会失败并静默退出，导致“双击没反应”。
static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string core = Path.Combine(dir, "H3导演工作台.exe");
        if (!File.Exists(core))
        {
            MessageBox.Show("找不到主程序：\n" + core, "H3 导演工作台", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }
        StringBuilder sb = new StringBuilder("--no-sandbox");
        foreach (string a in args)
        {
            sb.Append(' ');
            sb.Append(Quote(a));
        }
        ProcessStartInfo psi = new ProcessStartInfo(core, sb.ToString());
        psi.WorkingDirectory = dir;
        psi.UseShellExecute = false;
        psi.EnvironmentVariables["ELECTRON_DISABLE_SANDBOX"] = "1";
        try
        {
            Process.Start(psi);
        }
        catch (Exception ex)
        {
            MessageBox.Show("启动失败：\n" + ex.Message, "H3 导演工作台", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    static string Quote(string s)
    {
        if (s.Length > 0 && s.IndexOfAny(new char[] { ' ', '\t', '"' }) < 0) return s;
        return "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
    }
}

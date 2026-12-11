// PetPerformerMain.cs —— pet-performer.exe 的入口：读一个谱面 JSON，弹完就退出。
// 用法： pet-performer.exe "<json>"
//        echo <json> | pet-performer.exe --stdin
//        pet-performer.exe --status
// 退出码：0 = 弹完；1 = 参数/谱面错误；2 = 演奏器内部错误。
using System;
using System.IO;

public static class PetPerformerMain
{
    public static int Main(string[] args)
    {
        try
        {
            if (args.Length == 1 && args[0] == "--status")
            {
                Console.WriteLine(PetPerformer.Status());
                return 0;
            }
            string json;
            if (args.Length == 1 && args[0] == "--stdin")
            {
                json = Console.In.ReadToEnd();
            }
            else if (args.Length >= 1)
            {
                json = args[0];
            }
            else
            {
                Console.Error.WriteLine("usage: pet-performer <json> | --stdin | --status");
                return 1;
            }
            string start = PetPerformer.Start(json);
            Console.WriteLine(start);
            if (start.IndexOf("\"ok\":true", StringComparison.Ordinal) < 0) return 1;
            /* 等演奏线程自然结束（Start 内部最多 60s 的谱面也够） */
            for (int i = 0; i < 600; i++)
            {
                string st = PetPerformer.Status();
                if (st.IndexOf("\"running\":false", StringComparison.Ordinal) >= 0) return 0;
                System.Threading.Thread.Sleep(100);
            }
            PetPerformer.StopAndReport();
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("performer error: " + ex.Message);
            return 2;
        }
    }
}

using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Linq;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using System.Web.Script.Serialization;
using Forms=System.Windows.Forms;

public class Item {
    public string key, uuid, host, title;
    public string Title {get{return title;}}
    public string Detail {get{return host+"   ·   "+(uuid.Length==0?"工作台":uuid.Substring(0,8));}}
}
public class Reply {
    public string type, key, text, image, file;
    public bool online, challenge, decoded;
    public int step;
    public long verts, tris, bytes;
    public Item[] items;
}
public class TripoGui {
    Window win;
    Process worker;
    DispatcherTimer timer = new DispatcherTimer();
    string root=AppDomain.CurrentDomain.BaseDirectory;
    string project,folder,settings,signature=null,completed=null;
    bool busy,closing,pendingPreview;
    int retries;
    ListBox models;
    JavaScriptSerializer json = new JavaScriptSerializer {MaxJsonLength=8000000};
    T Get<T>(string id) where T:class {return (T)win.FindName(id);}
    Button Btn(string id){return Get<Button>(id);}
    TextBlock Txt(string id){return Get<TextBlock>(id);}
    Brush Color(string s){return (Brush)new BrushConverter().ConvertFromString(s);}
    Item Selected {get{return models.SelectedItem as Item;}}
    bool CanDownload {get{return Selected!=null && Selected.uuid.Length>0;}}
    [STAThread] public static void Main() {
        try {new TripoGui().Start();}
        catch(Exception e){MessageBox.Show(e.GetBaseException().Message,"Tripo 模型下载器",MessageBoxButton.OK,MessageBoxImage.Error);}
    }
    public void Start() {
        var app=new Application();
        project=root;
        settings=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"TripoStudioExport","folder.txt");
        folder=Path.Combine(project,"out");
        try {if(File.Exists(settings) && Directory.Exists(File.ReadAllText(settings)))folder=File.ReadAllText(settings);}catch{}
        using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("Main.xaml"))
            win=(Window)XamlReader.Load(stream);
        models=Get<ListBox>("Models");
        SetFolder();
        models.SelectionChanged+=(s,e)=>Select();
        Btn("Open").Click+=(s,e)=>OpenBrowser();
        Btn("Refresh").Click+=(s,e)=>{Scan();Preview();};
        Btn("Browse").Click+=(s,e)=>Browse();
        Btn("Reveal").Click+=(s,e)=>Reveal();
        Btn("Download").Click+=(s,e)=>Download();
        Btn("Cancel").Click+=(s,e)=>Cancel();
        timer.Interval=TimeSpan.FromSeconds(4);
        timer.Tick+=(s,e)=>{Scan();if(!busy && retries>0 && !pendingPreview){retries--;Preview();}};
        LaunchWorker();
        win.Loaded+=(s,e)=>{Scan();timer.Start();};
        win.Closing+=(s,e)=>{
            if(busy){e.Cancel=true;closing=true;Cancel();return;}
            timer.Stop();
            try{if(worker!=null&&!worker.HasExited)worker.StandardInput.Close();}catch{}
        };
        app.Run(win);
    }
    void LaunchWorker() {
        if(!File.Exists(Path.Combine(project,"gui","worker.js")))throw new FileNotFoundException("请从仓库根目录启动程序，并保留 gui 文件夹。");
        string node=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
        var start=new ProcessStartInfo(File.Exists(node)?node:"node.exe","gui/worker.js"){
            WorkingDirectory=project,UseShellExecute=false,CreateNoWindow=true,
            RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
            StandardOutputEncoding=new UTF8Encoding(false),StandardErrorEncoding=new UTF8Encoding(false)
        };
        worker=new Process{StartInfo=start,EnableRaisingEvents=true};
        worker.OutputDataReceived+=(s,e)=>{
            if(e.Data!=null)win.Dispatcher.BeginInvoke(new Action(()=>{
                try{Receive(json.Deserialize<Reply>(e.Data));}
                catch{Status("无法读取返回数据，请刷新后重试。",true);}
            }));
        };
        worker.Exited+=(s,e)=>win.Dispatcher.BeginInvoke(new Action(()=>{
            timer.Stop();SetBusy(false);Btn("Download").IsEnabled=false;Status("后台服务已停止，请重新打开下载器。",true);
        }));
        worker.Start();worker.BeginOutputReadLine();worker.BeginErrorReadLine();
    }
    void Send(object msg) {
        try {
            byte[] data=Encoding.UTF8.GetBytes(json.Serialize(msg)+"\n");
            var pipe=worker.StandardInput.BaseStream;
            pipe.Write(data,0,data.Length);pipe.Flush();
        }catch{SetBusy(false);Status("无法连接后台服务，请重新打开下载器。",true);}
    }
    void Scan(){if(!busy)Send(new{cmd="scan"});}
    void Preview(){
        if(Selected==null || busy)return;
        pendingPreview=true;
        Send(new{cmd="preview",key=Selected.key});
    }
    void Select(){
        if(busy)return;
        completed=null;retries=0;pendingPreview=false;
        Btn("Reveal").Content="打开文件夹";
        Get<Image>("Shot").Source=null;
        Get<StackPanel>("Placeholder").Visibility=Visibility.Visible;
        Txt("PreviewText").Text=Selected==null?"选择模型后查看预览":"正在读取模型预览…";
        Txt("Stats").Text="下载后自动解码，贴图保存在 GLB 文件内。";
        Btn("Download").IsEnabled=CanDownload;
        if(Selected==null){Status("等待选择模型",false);return;}
        Status(CanDownload?"下载时会刷新所选页面，请保持该标签页打开。":"请在工作台中打开带独立地址的模型详情页。",false);
        retries=3;Preview();
    }
    void Status(string text,bool error) {
        Txt("Status").Text=text;Txt("Status").ToolTip=text;
        Txt("Status").Foreground=Color(error?"#BB354A":"#465574");
    }
    void Receive(Reply m) {
        if(m.type=="tabs" && !busy){
            Txt("Connection").Text=m.online?"Edge 已连接":"Edge 未连接";
            Get<System.Windows.Shapes.Ellipse>("Dot").Fill=Color(m.online?"#21AA81":"#A0ACC1");
            var items=m.items??new Item[0];
            string sig=String.Join(";",items.Select(x=>x.key+":"+x.title).OrderBy(x=>x));
            Txt("Hint").Text=m.online?"在专用 Edge 中打开模型详情页，列表会自动更新。":"点击右上角「打开 Tripo」，在专用 Edge 窗口中打开模型详情页。";
            if(signature==sig)return;
            signature=sig;
            var current=Selected==null?"":Selected.key;
            var previousFile=completed;
            string previousStatus=Txt("Status").Text;
            models.ItemsSource=items;
            Txt("Count").Text=items.Length.ToString();
            Get<StackPanel>("Empty").Visibility=items.Length==0?Visibility.Visible:Visibility.Collapsed;
            models.SelectedItem=items.FirstOrDefault(x=>x.key==current && x.uuid.Length>0)??items.FirstOrDefault(x=>x.uuid.Length>0)??items.FirstOrDefault();
            if(previousFile!=null && (Selected==null || Selected.key==current)){
                completed=previousFile;Btn("Reveal").Content="定位文件";Status(previousStatus,false);
            }
        } else if(m.type=="preview" && Selected!=null && m.key==Selected.key) {
            pendingPreview=false;
            if(!String.IsNullOrEmpty(m.image)){
                var bmp=new BitmapImage();
                using(var mem=new MemoryStream(Convert.FromBase64String(m.image))){
                    bmp.BeginInit();bmp.CacheOption=BitmapCacheOption.OnLoad;bmp.StreamSource=mem;bmp.EndInit();bmp.Freeze();
                }
                Get<Image>("Shot").Source=bmp;Get<StackPanel>("Placeholder").Visibility=Visibility.Collapsed;
                if(m.tris>0)retries=0;
            } else Txt("PreviewText").Text=m.challenge?"请先在 Edge 完成验证":"请在 Edge 中查看模型";
            if(m.tris>0||m.verts>0)Txt("Stats").Text=Stats(m.tris,m.verts);
            if(m.challenge&&!busy)Status("请先在专用 Edge 中完成网站验证，再刷新列表。",true);
        } else if(m.type=="stage") {
            Status(m.text,false);Get<ProgressBar>("Bar").Value=m.step;
            Txt("Action").Text=new[]{"处理中…","正在连接…","正在下载…","正在解码…","正在保存…"}[m.step];
        } else if(m.type=="done" || m.type=="error") {
            SetBusy(false);
            if(m.type=="error") Status(m.text,m.text!="已取消下载。");
            else {
                completed=m.file;Btn("Reveal").Content="定位文件";
                Txt("Stats").Text=Stats(m.tris,m.verts)+"     ·     "+(m.bytes/1048576.0).ToString("F1")+" MiB";
                Status((m.decoded?"已下载并解码  ":"已保存标准 GLB  ")+Path.GetFileName(m.file),false);
                Txt("Status").Foreground=Color("#07815C");
            }
            if(closing)win.Close();else Scan();
        }
    }
    string Stats(long tris,long verts){return String.Format("{0:N0} 个三角面     ·     {1:N0} 个顶点",tris,verts);}
    void SetBusy(bool on){
        busy=on;models.IsEnabled=!on;
        foreach(string b in new[]{"Open","Refresh","Browse"})Btn(b).IsEnabled=!on;
        Btn("Download").IsEnabled=!on && CanDownload;
        Txt("Action").Text=on?"正在连接…":"下载并自动解码";
        Btn("Cancel").IsEnabled=true;Btn("Cancel").Visibility=on?Visibility.Visible:Visibility.Collapsed;
        Get<ProgressBar>("Bar").Visibility=on?Visibility.Visible:Visibility.Collapsed;
        Get<ProgressBar>("Bar").Value=0;
    }
    void Download(){
        if(!CanDownload||busy)return;
        completed=null;Btn("Reveal").Content="打开文件夹";SetBusy(true);
        Send(new{cmd="get",key=Selected.key,dir=folder});
    }
    void Cancel(){Btn("Cancel").IsEnabled=false;Send(new{cmd="cancel"});Status("正在取消…",false);}
    void OpenBrowser(){
        string edge=new[]{Environment.SpecialFolder.ProgramFilesX86,Environment.SpecialFolder.ProgramFiles,Environment.SpecialFolder.LocalApplicationData}
            .Select(f=>Path.Combine(Environment.GetFolderPath(f),"Microsoft","Edge","Application","msedge.exe")).FirstOrDefault(File.Exists);
        if(edge==null){Status("未找到 Microsoft Edge。",true);return;}
        string profile=Path.Combine(Path.GetDirectoryName(settings),"EdgeProfile");
        try {
            Process.Start(new ProcessStartInfo(edge,"--user-data-dir=\""+profile+"\" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --no-first-run --no-default-browser-check https://studio.tripo3d.ai/workspace/generate"){UseShellExecute=false});
            Status("请在专用 Edge 中打开模型详情页。",false);
        } catch {Status("Edge 启动失败，请重试。",true);}
    }
    void SetFolder(){
        Txt("Folder").Text=folder.Length<=54?folder:Path.GetPathRoot(folder)+"…\\"+String.Join("\\",folder.Split('\\').Reverse().Take(2).Reverse());
        Txt("Folder").ToolTip=folder;
    }
    void Browse(){
        using(var d=new Forms.FolderBrowserDialog{SelectedPath=folder,Description="选择 GLB 模型保存目录"}){
            if(d.ShowDialog()!=Forms.DialogResult.OK)return;
            folder=d.SelectedPath;SetFolder();completed=null;Btn("Reveal").Content="打开文件夹";
            Status("已更新保存位置。",false);
            try{Directory.CreateDirectory(Path.GetDirectoryName(settings));File.WriteAllText(settings,folder);}catch{Status("当前会话可用，无法记住保存位置。",true);}
        }
    }
    void Reveal(){
        try{
            Directory.CreateDirectory(folder);
            Process.Start("explorer.exe",File.Exists(completed)?"/select,\""+completed+"\"":"\""+folder+"\"");
        }catch{Status("无法打开保存目录。",true);}
    }
}

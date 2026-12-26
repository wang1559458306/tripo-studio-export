$ErrorActionPreference='Stop'
$fx=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319'
$refs=@('PresentationCore','PresentationFramework','WindowsBase') | ForEach-Object { "/reference:$fx\WPF\$_.dll" }
$dest=Join-Path $PSScriptRoot '..\Tripo 模型下载器.exe'
& "$fx\csc.exe" /nologo /target:winexe "/win32icon:$PSScriptRoot\Tripo.ico" /optimize+ /platform:x64 /utf8output /codepage:65001 /reference:System.Web.Extensions.dll /reference:System.Xaml.dll /reference:System.Windows.Forms.dll @refs "/resource:$PSScriptRoot\Main.xaml,Main.xaml" "/out:$dest" "$PSScriptRoot\App.cs"
if($LASTEXITCODE){throw 'Build failed'}

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { ApplicationError } from '../application/errors.ts';

const run=promisify(execFile);
// Pass the starting path through the environment, never interpolate it into PowerShell.
const script=`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
$owner = [System.Windows.Forms.Form]::new()
try {
  $dialog.Description = 'Knowgent - 选择教学工作区'
  $dialog.ShowNewFolderButton = $true
  $initial = $env:KNOWGENT_FOLDER_INITIAL
  if ($initial -and [System.IO.Directory]::Exists($initial)) { $dialog.SelectedPath = $initial }
  $owner.TopMost = $true
  $owner.ShowInTaskbar = $false
  $owner.Opacity = 0
  $owner.Show()
  $owner.Activate()
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Write($dialog.SelectedPath)
  }
} finally {
  $dialog.Dispose()
  $owner.Dispose()
}
`;

export async function selectWorkspaceFolder(initialPath=''):Promise<string|null> {
  if(process.platform!=='win32')throw new ApplicationError('NOT_SUPPORTED','原生文件夹选择目前仅支持 Windows，请手动输入路径。');
  try {
    const executable=join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout}=await run(executable,['-NoProfile','-STA','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
      windowsHide:true,timeout:300000,maxBuffer:64*1024,encoding:'utf8',env:{...process.env,KNOWGENT_FOLDER_INITIAL:initialPath},
    });
    return stdout.trim()||null;
  } catch {
    throw new ApplicationError('RUNTIME_ERROR','文件夹选择窗口未能完成（可能已超时），请重试或手动输入路径。');
  }
}

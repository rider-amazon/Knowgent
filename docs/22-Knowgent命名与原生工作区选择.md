# Knowgent 命名与原生工作区选择

日期：2026-12-03

## 项目名称与侧栏

网页品牌、页面标题、CLI 欢迎语、README 及 npm 包名已统一为 Knowgent（包名 knowgent）。移除教学列表上方的“工作台 / 教学”标题及其加号，列表直接占用该区域；保留最左竖栏的新建教学入口。原有数据目录和配置标识不改名，避免丢失已有记录与密钥配置。

## 新建教学选择工作区

点击“选择文件夹”后，本地后端启动 Windows 原生 FolderBrowserDialog，用户确认后将绝对路径填回网页，并显示该路径的子目录。取消不改变原路径；手动输入和“浏览路径”仍可使用。表单关闭后不再写入返回结果。

入口为 POST /api/workspace/select-folder，仅接受可选 initialPath。沿用本地服务器的令牌与同源校验；选中的目录仍通过 workspace.browse 的内部数据隔离校验。重复打开返回冲突提示，异常后恢复按钮；原生窗口最长等待五分钟。非 Windows 环境提示手动输入。

原生适配位于 src/web/folder-picker.ts，使用系统 PowerShell 的 STA 线程加载 Windows Forms；隐藏辅助控制台，选框正常显示。起始路径通过环境变量传入，不拼接为脚本。选择目录不会直接创建教学，用户仍需填写名称并确认创建。

## 验证

通过 TypeScript 检查、前端 JavaScript 语法检查、git diff --check，以及 test/web-ui.test.ts 接口集成测试（模拟选框结果，覆盖同源认证、参数、确认、取消、私有目录拒绝、异常和并发打开）。原生脚本另外在系统 PowerShell 中检查语法及 Windows Forms 类型可用性；未自动点击真实系统选框。

使用更新后的功能需要重启后端并刷新网页：npm run start:backend。

# PaperDesk

PaperDesk 是一个 Windows 桌面论文阅读工作台。它支持导入 PDF、按研究方向归档、双语对照、页码引用、高亮和 Markdown 笔记。AI 可用于全文翻译、摘要、跨论文查找和问答。

## 本地运行

需要 64 位 Windows 和 Node.js 24。

```powershell
npm ci
npm start
```

在首次启动成功后，可以运行 `安装桌面快捷方式.ps1` 创建桌面入口。

## AI 接入

- Codex 模式使用你自己安装的 Codex CLI。若选择 ChatGPT 套餐，请先通过 CLI 登录自己的账号。
- DeepSeek 或其他兼容 API 可在应用的「配置 API」中接入。第三方服务的用量由对应服务商计费。
- 笔记、原始 PDF 与历史记录保存在本地。启用云端处理时，所选服务会收到任务需要的相关内容。导入时可选「仅本地保存」。
- 本仓库只提供源码。论文库、登录状态、密钥和个人配置应保存在本机。

更多功能及备份步骤见 [使用说明](使用说明.md)。

## 测试

```powershell
node tests/library-ui.cjs
node tests/chat-save.cjs
```

测试使用临时论文库和模拟模型响应。

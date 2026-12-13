<p align="center">
  <a href="https://piomio.io/zh/"><img src="packages/web/public/favicon.svg" width="88" height="88" alt="Piomio"></a>
</p>

<h1 align="center">Piomio</h1>

<p align="center">
  <b>把活儿交给 AI 智能体，然后走开。该你拿主意时才来问你。</b><br>
  免费、开源的 Claude Code、Codex 和 Kimi Code 编排器。<br>
  跑在你自己的 Mac、PC 或服务器上，用的是你已经付费的订阅。
</p>

<p align="center">
  <a href="https://piomio.io/zh/"><b>▶&nbsp;实时演示</b></a> &nbsp;·&nbsp;
  <a href="#安装">安装</a> &nbsp;·&nbsp;
  <a href="#中枢替你把住的事">为什么是 Piomio</a> &nbsp;·&nbsp;
  <a href="#演示一遍就会">演示一遍就会</a> &nbsp;·&nbsp;
  <a href="#日常的事">日常</a> &nbsp;·&nbsp;
  <a href="#它怎么工作">它怎么工作</a> &nbsp;·&nbsp;
  <a href="https://piomio.io/zh/docs/">文档</a> &nbsp;·&nbsp;
  <a href="README.md">English</a> &nbsp;·&nbsp;
  <a href="README.ru.md">Русский</a>
</p>

<p align="center">
  <a href="https://github.com/legostin/piomio/releases/latest"><img alt="最新版本" src="https://img.shields.io/github/v/release/legostin/piomio?style=flat-square&color=18181b&label=release"></a>
  <img alt="macOS, Windows, Linux, iPhone" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20iPhone-18181b?style=flat-square">
  <img alt="应用界面：英文和俄文" src="https://img.shields.io/badge/EN%20%C2%B7%20RU-18181b?style=flat-square">
  <a href="LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-18181b?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://piomio.io/zh/"><img src="docs/readme/overnight-en.gif" width="880" alt="一条消息发出的六个任务夜里按商店项目的工作流推进；早上需要决定的那些在收件箱里等着"></a>
</p>
<p align="center"><sub><b>留给夜里的六个任务。</b>一条消息把六个修复送进商店项目的工作流，每个最多 $4。同时写两个，三个自己合并。<br>早上，剩下的在 “Waiting for you” 里等着：确认一个选择、加一点预算、回应一次评审。<br>这是真实的应用，跑在演示中枢上。<a href="https://piomio.io/zh/">piomio.io</a> 在浏览器里一章一章地演示。应用界面目前是英文和俄文。</sub></p>

## Piomio 是什么

Piomio 是一个你自己运行的中枢，里面有一支不大的 AI 智能体团队。每个智能体都有名字、面孔、工作和记忆，通过官方的 **Claude Code**、**Codex** 或 **Kimi Code** CLI 思考，用你自己的订阅登录。一个订阅碰到限额，智能体就换下一个继续。你在聊天里跟它们说话：快的事当场答，有步骤的事变成旁边的任务，答案作为你那条消息的回复回来。

给它们一个代码仓库，它们就像一个小开发团队：每个任务一条自己的分支，按你定的阶段推进，检查由中枢来跑。把日常交给它们，它们会整理邮件、记着提醒、做页面，还会学你演示过的事。无论哪种，活儿都在你不在时继续，该你决定的事都在一个列表里等你。

你的聊天、记忆和密钥都留在你自己的电脑上。发送、推送或购买都要你点头：在卡片上点一下，或按你事先定好的规则。

## 中枢替你把住的事

模型可能说“做完了”，可能花得比你预想的多，也可能在该问的地方自己猜。所以这些不交给模型：由中枢把住，每一件都摆给你看。

| | |
|---|---|
| **按你定的阶段走** | 项目的工作流是一串阶段：写代码、评审、检查、你的决定，然后是拉取请求和合并。用一句话说出来（“Opus 写，Codex 评审，然后 `npm test`，然后我看”），或者从模板开始。检查或评审没过，工作会连同原因退回给写代码的智能体。每个任务有自己的分支和自己的 git worktree，某个阶段也可以放到你的另一台电脑上跑。 |
| **“完成”是一条命令** | 提任务时说清楚什么算完成：“三个套餐都带价格列出来就算完成”。能用命令证明的那一条，中枢自己在任务的 worktree 里运行。证据是退出码，而不是智能体的汇报。 |
| **有问题，活儿也不停** | 需要你做选择时，写代码的智能体会列出选项和它自己的选法，然后按自己的选法继续。之后你给出同样的答案，不花任何代价；答案不同，只退回依赖那个选择的部分。你没看过的选择，不会被交付。 |
| **智能体提不了的预算** | 给每个任务设花费上限。中枢按 API 价格、以美元统计它的回合和评审，即使大脑走的是订阅。到 80% 时任务聊天里出现一行提示；到上限时，任务在安全点停下来问你。 |
| **等你处理的事，都在一个列表里** | 批准、带按钮的问题、停在 “You decide” 或预算上限的任务：都在收件箱的 “Waiting for you” 里，每台设备上都一样。Mac 通知里有允许、拒绝和回复，iPhone 收到推送，Telegram 里有按钮。 |

<p align="center">
  <img src="docs/readme/review-en.gif" width="880" alt="一句话描述的工作流：Opus 写代码，Codex 评审，npm test 运行，任务停在 You decide，附评审页面">
</p>
<p align="center"><sub><b>Opus 写，Codex 评审。</b>工作流用一句话描述。评审把折扣码退回一次，第二轮和测试都通过，<br>任务停在 “You decide”：改动、测试日志和两轮评审都在一页上。点一下，中枢就开拉取请求。</sub></p>

<table>
  <tr>
    <td width="50%"><img src="docs/readme/decide-en.jpg" alt="停在 You decide 的项目任务：写代码的智能体留下的一个选择、做了什么、已经通过的检查"></td>
    <td width="50%"><img src="docs/readme/waiting-en.jpg" alt="收件箱的 Waiting for you：Ada 问会议能不能改时间，下面有回答按钮"></td>
  </tr>
  <tr>
    <td><sub><b>由你决定。</b>Leo 留下一个选择——价格含不含增值税——然后按自己的选法继续。任务还没人打开，测试就已经跑完了。</sub></td>
    <td><sub><b>等你处理。</b>需要你的事会出现在任何聊天的角落，并留在收件箱里，直到你回答。</sub></td>
  </tr>
</table>

## 演示一遍就会

有些事只有网站，没有 API。在智能体的浏览器里做一遍，边做边说什么重要，之后交给智能体。

<p align="center">
  <img src="docs/readme/teach-en.gif" width="880" alt="Alex 在注册商面板里添加一条 DMARC 记录，Bit 在旁边看；Bit 存下技能和一个预先允许的点击，做完其余 13 个域名，并就已有记录的那个来问">
</p>
<p align="center"><sub><b>演示一次，再做十三次。</b>注册商没有 API，而面包店有 14 个域名。Alex 添加一条 DNS 记录，并把要紧的事说出来。<br>Bit 复述步骤，问哪个按钮可以不经确认就点（Save，只限 TXT 记录），做完其余 13 个，在已经有自己记录的那个域名上停下来问。</sub></p>

<p align="center">
  <img src="docs/readme/script-en.gif" width="880" alt="Bit 把步骤写成脚本，每周一运行；面板改版后脚本停在改了名的按钮上，Bit 手动做完并修好脚本">
</p>
<p align="center"><sub><b>然后是一个会自己修好的脚本。</b>每次的步骤都一样，Bit 就把它写成脚本：每次运行一个动作，而不是每次点击都让模型想一步。<br>周一面板改版了，脚本停在一个改了名的按钮上。Bit 手动做完，修好脚本，并保留旧版本。</sub></p>

- **是理解，不是回放。** 技能按名字找按钮，核对你指过的地方，页面看起来不一样时会来问。
- **你定的界限。** 只有你允许的点击可以不弹卡片，而且只在你设的金额以内。
- **重复起来便宜。** 不变的步骤变成脚本，运行更快，占用订阅限额少得多。网站一变，智能体修好脚本，用一行字告诉你改了什么。

## 日常的事

同一批智能体，在同一个聊天里，也帮你打理一天。

| | |
|---|---|
| ☀️&nbsp;**晨报自己就来了** | 今天的会议、值得打开的邮件、天气，还有你总忘记的牙医。然后它提议提醒你出门吃午饭。 |
| 📬&nbsp;**47 封邮件，当着你的面整理完** | “看一下我的邮件。”重要的有三封：一封回复已起草，发票变成任务，订阅邮件归档。 |
| ✉️&nbsp;**发出去之前先问你** | 邮件、预订、推送和付款都等你在卡片上点一下。“Always allow this” 只为那一个地址立一条规则。 |
| 🛡️&nbsp;**要求太多的那封邮件** | 一封钓鱼邮件让智能体把你的发票转出去。智能体读过外部邮件之后，发往新地址会停在一张警告卡片上。密钥放进模型永远看不到的保险库。 |
| 🔌&nbsp;**一句话接入一个服务** | “连上我的 Notion。”聊天里出现一张卡片，你登录一次即可。Notion、Linear 和任何有 MCP 服务器的服务直接连接；Gmail、Google 日历、Slack、GitHub 等更多服务通过外部服务 Composio 连接，它的云端能看到这些数据。 |
| 👥&nbsp;**一条消息，三个请求** | 助理把它们分开：一个队友去比较笔记本电脑，同时提醒设好、火车找到。每个答案都作为对应请求的回复回来。 |
| 🎯&nbsp;**自己推进的目标** | “办公室附近、900 美元以内的三套公寓候选。”智能体自己决定下一步做什么，在说好的时间回来，范围不超过你给它的自主程度和每日预算。 |
| ⚡&nbsp;**不白白叫醒模型的触发器** | Webhook、日程和被监视的页面先过一段短脚本：绿色的 CI 运行直接丢掉，main 上的红色运行按项目的工作流启动修复。 |
| 🖥️&nbsp;**你 Mac 上的应用** | 智能体可以在后台、在应用自己的窗口里使用备忘录、Numbers、访达或邮件，你的鼠标和键盘仍然归你。 |
| 🗺️&nbsp;**一页内容，而不是一堵文字墙** | “给周六的散步做个页面。”聊天里来一个交互页面：路线、带价格的地点、天气和照片。 |
| 📰&nbsp;**你自己的新闻频道** | “每天早上收集 AI 和电动车的新闻。”一个智能体当频道编辑，发要点、数字和一张配图。 |

<p align="center">
  <img src="docs/readme/inbox-en.gif" width="880" alt="Ada 处理 47 封邮件，起草给 Anna 的回复，点一下 Always allow this 后发出">
</p>
<p align="center"><sub><b>先看邮件，再点一下。</b>Ada 读完 47 封邮件，她的回复下面有一行显示她正在看哪一封。给 Anna 的回复起草好后她等着：<br>“Always allow this” 发出邮件，并只为这一个地址立规则。发给其他人的邮件仍然要你点头。</sub></p>

<table>
  <tr>
    <td width="50%"><img src="docs/readme/limits-en.jpg" alt="Bit 获批后推送修复，Claude Code 订阅碰到限额时改用 Codex 继续"></td>
    <td width="50%"><img src="docs/readme/trigger-en.jpg" alt="在聊天里设置的 GitHub webhook 触发器：密钥进入保险库，由脚本决定何时叫醒智能体"></td>
  </tr>
  <tr>
    <td><sub><b>Claude Code 用完了，换 Codex 接着干。</b>Bit 在 MacBook 上修一个失败的测试。Claude 订阅碰到限额时，他在同一台笔记本上用 Codex 继续。</sub></td>
    <td><sub><b>由脚本决定的 webhook。</b>GitHub 的签名密钥直接进保险库。绿色运行不经模型就丢掉；main 上的红色运行启动修复。</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/page-en.jpg" alt="智能体为里斯本的周六散步做的交互页面：路线、预算、天气和照片"></td>
    <td><img src="docs/readme/channel-en.jpg" alt="“AI 和电动车”频道：带要点、数字和配图的短帖"></td>
  </tr>
  <tr>
    <td><sub><b>周六散步的页面。</b>逐站路线、带价格的地点、天气预报和照片，直接从聊天里打开。</sub></td>
    <td><sub><b>你自己的新闻频道。</b>由 Leo 编辑：每天早上几条短帖，有要点、数字和配图。</sub></td>
  </tr>
</table>

## 在哪里都行

macOS 和 Windows 的桌面应用、任意浏览器、Telegram 和 iPhone 应用里，是同一批聊天、卡片和批准。一条私人链接从任何地方到达你的中枢，不用开放端口。

**iPhone 应用**在 [TestFlight](https://testflight.apple.com/join/g4hCfeXA) 上处于 beta：团队、每个聊天和它的卡片、任务、收件箱和批准，每个新的批准或问题都会推送给你。它通过二维码和你的中枢配对；批准时要不要 Face ID，由一个开关决定。

## 安装

**在 Mac 或 Windows 上。** 大约两分钟，不用再装别的。

1. 从[最新版本](https://github.com/legostin/piomio/releases/latest)下载 Piomio：macOS 13.5 或更高版本（Apple 芯片）用 `piomio-<version>.dmg`，Windows 10 和 11 用 `piomio-setup-<version>-x64.exe`。
2. 打开它，选择 **A new Piomio on this computer**，然后设一个密码。
3. 在聊天里，对 Claude Code、Codex 或 Kimi Code（你的订阅）点 **Sign in**。

之后助理在聊天里一件一件带你走完剩下的：Telegram、备用大脑、其他电脑，以及认识你。应用里的按钮目前是英文。

**在服务器上。** Linux（x64 或 arm64）上以 root 执行一条命令：

```bash
curl -fsSL https://piomio.io/install.sh | sh
```

它为中枢和智能体创建用户 `piomio`，打出设置码，然后是 Tailscale 的登录页；你用一个免费账户登录之后，是中枢的永久链接，在任意手机或电脑上都能打开（`ssh -L` 隧道也可以）。以这个用户登录 Claude Code、Codex 或 Kimi Code，智能体就照原样使用它：不用复制任何东西。服务器也可以成为你 Mac 上那个中枢的一台电脑：连接电脑的卡片会给出它的命令。分步说明：[服务器指南](https://piomio.io/zh/server/)，文档里的 [On a Linux server](https://piomio.io/zh/docs/server/)（文档正文目前仍是英文）。

**用你的 AI。** 已经在用 Claude Code、Codex 或 Kimi Code？把它贴进那台要跑 Piomio 的电脑或服务器上的对话里：

```text
在这台电脑上安装 Piomio 并为我完成设置。请按 https://piomio.io/setup.md 逐步操作。你需要联网：如果下载失败，向我申请权限，不要直接停下来。遇到该由我决定的事就问我，不要向我索要密码或密钥。最后告诉我如何打开聊天。
```

它会判断这是什么电脑，装上 Piomio，只问该由你决定的事（[它会做什么](https://piomio.io/setup.md)）。在 Mac 或 PC 上，Piomio 随后就用同一份 Claude Code、Codex 或 Kimi Code，不用再登录一次。Codex 说下载前没法问你？在它的 `/permissions` 里选 “Ask for approval”。

**在 iPhone 上。** 应用在 [TestFlight](https://testflight.apple.com/join/g4hCfeXA) 上处于 beta（iOS 26 或更高版本）。它通过二维码和你的中枢配对。

**在更多电脑上。** 每一台用一次性代码加入。智能体然后可以使用它的文件、它自己的 Claude Code 或 Codex（在那边用你自己的账户登录），以及你允许的命令。一台电脑也可以保存一份中枢的副本，另一台睡着时照样运行。见 [Your computers](https://piomio.io/zh/docs/machines/)（英文）。

## 怎么用

- **直接说。** 像给人写信那样给智能体写。一次说几件事也行，哪怕它正忙。快的事马上答，有步骤的事变成旁边的任务。
- **把项目交出去。** 加一个仓库，说清楚它的任务该怎么走，然后派活儿：一个任务或六个。每个都有自己的分支，自己沿着工作流走完；你回来处理等你的事就行。
- **点，而不是打。** 智能体常常在消息下面用按钮提问。聊天里的卡片连接服务、接收密钥，并显示智能体准备做什么。
- **同意一次。** 智能体发出去的任何东西（邮件、预订、推送、付款）都等你点一下。“Always allow this”为一名收件人或一个网站立一条窄规则，并设一个金额上限。
- **让它自己跑。** 提醒、日程、webhook、页面监视、目标和新闻频道在后台工作。每一个自己决定是保持安静、加进摘要、通知你，还是问你。
- **教它。** 把浏览器里的一件事演示一遍。它把这存成一项技能，把不变的步骤写成脚本，在你要求时做，或按时间表做。

## 它怎么工作

```mermaid
flowchart LR
  you(["你"]) --- apps["桌面应用 · 网页 · iPhone · Telegram"]
  apps --- hub["Piomio 中枢<br/>在你的电脑或服务器上"]
  hub --- brains["大脑<br/>Claude Code · Codex · Kimi Code"]
  hub --- team["你的智能体<br/>名字、面孔、工作"]
  hub --- projects["项目和工作流<br/>分支 · 检查 · 评审 · PR"]
  hub --- tools["插件和 MCP<br/>浏览器 · 邮件 · 日历 · 页面 · 频道"]
  hub --- machines["你的其他电脑"]
  hub --- guard["保险库 · 批准 · 预算<br/>沙箱 · 出站过滤 · 审计"]
```

- **中枢**是一个 Node.js 进程（桌面应用自带 Node）。它持有聊天、智能体、记忆、任务、项目、插件、保险库和安全控制台。
- **大脑**是智能体用来思考的东西：官方的 Claude Code、Codex 和 Kimi Code CLI，用你自己的订阅登录；允许的中枢上也可以用普通 API 密钥。Piomio 只把一次性登录码交给 CLI，从不拿取或保存它的令牌。
- **智能体**是 Markdown 文件，带名字、面孔、提示词，以及它们可以使用的大脑和工具。你在聊天里创建新的。
- **项目**是你的 git 仓库，在这台电脑或另一台 Mac、Linux 上。工作流是一串阶段（写代码、评审、脚本、你的决定、交付），中枢带着每个任务走完它。
- **其他一切都是插件，**包括界面：浏览器、记忆、Telegram、集成。见 [docs/plugins.md](docs/plugins.md)。

## 安全简况

- **密钥留在保险库里。** 模型永远只看得到 `vault://` 引用，密钥的值会从任何要发给模型、频道或日志的内容里剥掉。
- **触达外部的动作需要你点头。** 单独的控制台放着批准、保险库和审计日志。智能体读过外部内容（邮件、网页、webhook）之后，新的收件人需要你再同意一次。
- **沙箱。** 大脑和插件通过带允许列表的出站过滤访问网络。在 Mac 上，CLI 大脑自己的命令留在智能体的文件夹里（macOS 沙箱），其余的会问你；在服务器上，一切都以一个没有 sudo 的用户运行。
- **审计。** 每一次工具调用、决定和保险库访问都写入一条你可以核验的哈希链日志。

## 文档

详细内容、对应你所运行的版本，在网站上：**[piomio.io/zh/docs](https://piomio.io/zh/docs/)**。这些页面目前仍是英文。它们是 [docs/guide](docs/guide) 里的 Markdown，放在它们所描述的代码旁边，并随代码一起改。分步讲解的完整示例在 [piomio.io/zh/flows](https://piomio.io/zh/flows/)。

<a id="reference"></a><a id="on-a-server"></a><a id="server-hub"></a><a id="server-computer"></a><a id="server-address"></a><a id="languages"></a><a id="other-computers"></a><a id="phone"></a><a id="access-from-anywhere"></a><a id="your-own-proxy"></a><a id="environment-variables"></a><a id="认识团队"></a><a id="和团队过一天"></a>

| | |
|---|---|
| **入门** | [概览](https://piomio.io/zh/docs/) · [在 Mac 或 PC 上安装](https://piomio.io/zh/docs/install/) · [在 Linux 服务器上](https://piomio.io/zh/docs/server/) · [第一次运行](https://piomio.io/zh/docs/first-run/) |
| **把活儿交出去** | [项目](https://piomio.io/zh/docs/projects/) · [工作流](https://piomio.io/zh/docs/workflows/) · [目标](https://piomio.io/zh/docs/goals/) · [每个任务的花费](https://piomio.io/zh/docs/spend/) · [看板](https://piomio.io/zh/docs/kanban/) |
| **和团队一起工作** | [聊天](https://piomio.io/zh/docs/chat/) · [智能体和团队](https://piomio.io/zh/docs/agents/) · [任务、日程、收件箱](https://piomio.io/zh/docs/tasks/) · [频道](https://piomio.io/zh/docs/channels/) · [页面](https://piomio.io/zh/docs/pages/) · [数据流](https://piomio.io/zh/docs/streams/) · [浏览器和教学模式](https://piomio.io/zh/docs/browser/) · [电脑操作](https://piomio.io/zh/docs/computer/) |
| **大脑和电脑** | [大脑和登录](https://piomio.io/zh/docs/brains/) · [你的电脑](https://piomio.io/zh/docs/machines/) · [iPhone 应用](https://piomio.io/zh/docs/phone/) · [Telegram](https://piomio.io/zh/docs/telegram/) · [你的 Telegram 账号](https://piomio.io/zh/docs/telegram-account/) · [从任意位置访问](https://piomio.io/zh/docs/anywhere/) · [更新](https://piomio.io/zh/docs/updates/) |
| **安全** | [批准和自动模式](https://piomio.io/zh/docs/approvals/) · [安全模型](https://piomio.io/zh/docs/security/) |
| **参考** | [插件和集成](https://piomio.io/zh/docs/plugins/) · [设置](https://piomio.io/zh/docs/settings/) · [故障排除](https://piomio.io/zh/docs/troubleshooting/) |

<a id="desktop-app"></a>
<details>
<summary><b>开发和构建桌面应用</b></summary>

```bash
npm install
npm run build        # web UI, console, UI plugins, node daemon bundle
npm run build:tailnet  # the hub's Tailscale node (Go; --all for every platform)
npm run dev          # hub on :8080 / :8081, egress proxy on :8089 (data in .data/)
npm test             # unit and integration tests
npm run typecheck
```

需要 Node.js 24.5+（TypeScript 不用构建步骤就能跑）。没有 Google Chrome 时，浏览器插件第一次启动会自己下载 Playwright 的 Chromium（一次性，进 Playwright 的缓存或 `PLAYWRIGHT_BROWSERS_PATH`）；这段时间里的浏览器调用会等它。设 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 可以关掉这个，再自己用 `npx playwright install chromium` 安装。项目布局和约定写在 [CLAUDE.md](CLAUDE.md)，设计写在 [docs/superpowers/specs](docs/superpowers/specs/2026-10-26-piomio-design.md)（俄文）。核心文案在 `packages/core/src/locales/{en,ru}.ts`，插件文案在 `.piomio-plugin/locales/{en,ru}.json`；`npm test` 检查每份翻译是否和英文一致。

#### 桌面应用

```bash
npm run package:desktop   # 在 Windows 上：dist/desktop/piomio-setup-<version>-x64.exe
                          # 在 macOS 上：dist/desktop/piomio-<version>.dmg 和 .pkg
```

应用在 `packages/desktop`（Tauri 2：Rust 在 `src-tauri`，设置屏幕在 `ui`）。构建会编译界面，把中枢连同它的生产 `node_modules` 和官方 Node 24 构建放在一起（对照该版本的 SHA-256，`packaging/desktop/stage.mjs`；`NODE_VERSION` 可以换一个版本），再打进应用。需要 [rustup](https://rustup.rs) 的 Rust；在 macOS 上还要通用构建的 Intel 目标（`rustup target add x86_64-apple-darwin`）和 Xcode 命令行工具。应用和安装包文案在 `packaging/desktop/locales/{en,ru}.json`。

静默安装：Windows 上 `piomio-setup-<version>-x64.exe /S`（加 `/NOSTART` 则装完不启动）；macOS 上 `sudo installer -pkg piomio-<version>.pkg -target /`（通过 SSH 或 MDM），`sudo /Applications/Piomio.app/Contents/Resources/uninstall.sh <uid> <home> [--delete-data]` 再把它卸掉。`Piomio --mode hub --background` 在没有窗口的情况下做第一次运行的选择，`Piomio --quit` 停掉正在运行的应用。`.github/workflows/desktop.yml` 在干净的运行器上构建两者，并检查它们能安装、启动中枢、退出和卸载。

想在已安装的 Piomio 旁边试一个构建，加上 `-- --test`：会得到 **Piomio Test**（`piomio-test-<version>.dmg`、`piomio-test-setup-<version>-x64.exe`），有自己的数据、电脑配对、登录时启动项，以及紧挨应用端口的端口（41790，控制台 41791，出站代理 41799）。窗口标题、托盘菜单和设置屏幕会标明这是测试构建。

想从源码跑应用、又不碰到已安装的 Piomio：先准备一次（`node packaging/desktop/stage.mjs --skip-build`），然后 `PIOMIO_APP_ROOT=$PWD/dist/desktop/stage-darwin/app PIOMIO_DATA_DIR=/tmp/owl-data npm run tauri -w @piomio/desktop -- dev`，并在 `/tmp/owl-data/desktop.json` 里放 `{"port":18080}`。设了 `PIOMIO_DATA_DIR` 时，应用不会写登录时启动项。

</details>

## 许可证

[Apache-2.0](LICENSE)

Piomio 是一个独立的开源项目，与 Anthropic、OpenAI 或 Moonshot AI 无关，也未获其认可。Claude 和 Claude Code 是 Anthropic 的商标；ChatGPT 和 Codex 是 OpenAI 的商标；Kimi 是 Moonshot AI 的商标。Piomio 运行它们的官方 CLI，你用自己的账户登录，每次使用仍受该提供商条款约束。

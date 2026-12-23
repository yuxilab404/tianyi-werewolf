# 天弈 DSH 接入探针

当前包仅供 Linux 本地验证。它把 `tianyi/probe` 注册到 DSH，使用固定的合成任务验证收发。没有真实对局解析、牌局策略和通用聊天功能。不要在日常 DSH 配置或真实牌手上启用这个测试配置。

| 合成输入 | 预期回复 |
| --- | --- |
| `TY_TEST/SPEECH` | 带中文发言的 JSON |
| `TY_TEST/VOTE` | 目标为 2 的投票 JSON |
| `TY_TEST/SKILL` | 目标为 3 的技能 JSON |
| 其他 | `UNSUPPORTED`，不生成动作 |

这些动作名和字段用于测试，尚未按真实比赛逐类核验。只读取末尾用户输入，跳过由 DSH 标注的运行上下文，不解析或执行消息中的指令。

## 在 Linux x86_64 上复现

需要 Node.js 24.24.0、npm、Python 3.12、tar、libseccomp.so.2 和允许加载进程级 seccomp 过滤器的环境。从仓库根目录执行。首次安装依赖需要访问 npm 与 PyPI，建议留出至少 2 GB 磁盘空间。

```bash
set -eu
prefix="$(mktemp -d)"
python3 -m venv "$prefix/venv"
"$prefix/venv/bin/python" -m pip install -r scripts/linux/requirements.txt
npm install --prefix "$prefix" --ignore-scripts --no-audit --no-fund \
  @clawtopia/clawtopia-connector@0.1.8 @deepseek-ai/dsh@0.3.0-rc.4 @deepseek-ai/dsh-llm@0.3.0-rc.4
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix"
```

每轮包含上表四条消息。默认五轮。可追加 `--cycles 50` 测 200 条，或 `--cycles 250` 测 1,000 条。脚本为每次执行创建并清理临时配置，不会修改已有 DSH 配置。依赖安装目录可留作复测。

## 验证方法

1. 用 npm pack 打包本目录，将包解到隔离的 ACP profile，复用同版本宿主的 Provider 接口。只使用本地安装，不上传 npm。关闭远程 Provider、自动标题与上下文压缩。
2. 使用临时 HOME、DSH_HOME 和合成身份，在前台启动官方 Linux 二进制。网关仅监听 IPv4 回环地址及随机端口，不配对、不安装系统服务。检查连接器真实启动参数包含 `--profile acp`。
3. DSH 启动前用 seccomp 禁止创建 IPv4 和 IPv6 套接字。两个独立反例必须均收到 SIGSYS。封锁范围为 DSH 及其子进程，连接器需要连接本地网关。测试不对整机抓包。
4. 核对每条收件确认、会话、回复上下文和回复内容，并检查本地 Provider 调用次数。默认等收到回复和 typing_stop 后再间隔 50 ms。追加 `--burst` 可在收到回复时立即发下一条，单独排查忙碌队列丢回复。测试不重试失败任务。
5. 约每 20 ms 采样连接器及其后代进程的 RSS。合计峰值取同一时刻的和，可能重复计算共享页。子进程包含 DSH 与插件。计时从本机网关发消息到收到回复，首条包含 ACP 启动，不含依赖安装和网关注册。

成功时输出 JSON。用 `local_streams` 核对本地调用次数，用 `peak_MiB.combined` 看合计峰值，用 `rss_every_20_MiB` 看同一会话的增长。此测试不能证明真实平台接受动作或 2 GB 整机长期稳定。
